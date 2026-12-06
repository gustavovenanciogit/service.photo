/**
 * MOTOR DE RECONHECIMENTO FACIAL (navegador)
 * ------------------------------------------------------------------
 * Carrega YuNet + SFace (pasta /models/face, servida pelo próprio site) no ONNX Runtime Web
 * e transforma uma foto em uma lista de rostos com "assinatura" (128 números).
 * A imagem nunca sai do aparelho: só as assinaturas são usadas.
 */
import * as ort from 'onnxruntime-web/wasm';
import { alignCrop, DET_SIZE, decodeYunet, detectorTensor, faceSharpness, MIN_SHARPNESS, nms, normalize, recognizerTensor, REC_SIZE, scaleFace, usableFace, type Face } from './faces';

ort.env.wasm.wasmPaths = '/ort/';
ort.env.logLevel = 'error'; // o SFace gera muitos avisos inofensivos no console
// Várias threads só em página isolada (painel: cabeçalhos COOP/COEP); senão 1 (galeria pública, Safari).
ort.env.wasm.numThreads = globalThis.crossOriginIsolated ? Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 2) - 1)) : 1;

export interface FaceWithVec extends Face {
  vec: Float32Array;
  /** Nitidez no tamanho real do rosto (faceSharpness). */
  sharp: number;
}

type Engine = { det: ort.InferenceSession; rec: ort.InferenceSession };
/** full = modelo completo (painel, indexação); lite = modelo leve int8 (~10 MB, selfie no celular do comprador). */
export type EngineVariant = 'full' | 'lite';
const engines = new Map<EngineVariant, Promise<Engine>>();
/** Quem está acompanhando o carregamento (o envio de fotos e a tela de reconhecimento podem pedir ao mesmo tempo). */
const listeners = new Map<EngineVariant, Set<(pct: number) => void>>();
/** Último progresso conhecido (quem chega no meio do carregamento já recebe onde está). */
const lastPct = new Map<EngineVariant, number>();

/** Sem receber nada por este tempo, o download do modelo é considerado travado. */
const STALL_MS = 45_000;

async function fetchBytes(url: string, onProgress?: (loaded: number) => void) {
  // Vigia: se a conexão parar (nenhum dado por STALL_MS), cancela com uma mensagem clara em vez de ficar parado.
  const ctl = new AbortController();
  let timer = setTimeout(() => ctl.abort(), STALL_MS);
  const kick = () => {
    clearTimeout(timer);
    timer = setTimeout(() => ctl.abort(), STALL_MS);
  };
  const stalled = () => new Error('O download do reconhecimento facial parou (conexão lenta ou instável). Confira a internet e tente de novo.');
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  try {
    const res = await fetch(url, { cache: 'force-cache', signal: ctl.signal });
    if (!res.ok || !res.body) throw new Error(`Falha ao baixar o modelo do reconhecimento (${res.status}).`);
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      kick();
      chunks.push(value);
      loaded += value.length;
      onProgress?.(loaded);
    }
  } catch (e) {
    throw ctl.signal.aborted ? stalled() : e;
  } finally {
    clearTimeout(timer);
  }
  const out = new Uint8Array(loaded);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

const FILES: Record<EngineVariant, { urls: string[]; bytes: number }> = {
  full: { urls: ['/models/face/sface-2021dec.onnx.part0', '/models/face/sface-2021dec.onnx.part1'], bytes: 38_696_353 },
  lite: { urls: ['/models/face/sface-2021dec-int8.onnx'], bytes: 9_896_933 },
};
/** Canvas 2D (OffscreenCanvas quando existe; senão um canvas comum — iPhones mais antigos). */
function ctx2d(w: number, h: number) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true })!;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c.getContext('2d', { willReadFrequently: true })!;
}

const opts = { executionProviders: ['wasm'], logSeverityLevel: 3 } as const;

/** Carrega os modelos uma vez (depois vêm do cache do navegador). */
export function loadEngine(onProgress?: (pct: number) => void, variant: EngineVariant = 'full') {
  let set = listeners.get(variant);
  if (!set) listeners.set(variant, (set = new Set()));
  if (onProgress) {
    set.add(onProgress);
    if (lastPct.has(variant)) onProgress(lastPct.get(variant)!);
  }
  const emit = (pct: number) => {
    lastPct.set(variant, pct);
    for (const f of set) f(pct);
  };
  let p = engines.get(variant);
  if (!p) {
    p = (async () => {
      const total = 232_589 + FILES[variant].bytes;
      let done = 0;
      const track = (base: number) => (n: number) => emit(Math.min(99, Math.round(((base + n) / total) * 100)));
      // Se o motor não abrir em 60 s (ex.: navegador que trava as threads), desiste com aviso em vez de ficar parado.
      const limit = <T,>(p: Promise<T>) =>
        Promise.race([
          p,
          new Promise<never>((_, rej) =>
            setTimeout(() => rej(new Error('O reconhecimento facial não iniciou neste navegador. Atualize a página ou use o Chrome (no Edge, a "segurança aprimorada" pode bloquear).')), 60_000),
          ),
        ]);
      const det = await limit(ort.InferenceSession.create(await fetchBytes('/models/face/yunet-2023mar.onnx', track(0)), opts));
      done += 232_589;
      const parts: Uint8Array[] = [];
      for (const url of FILES[variant].urls) {
        const b = await fetchBytes(url, track(done));
        done += b.length;
        parts.push(b);
      }
      const model = new Uint8Array(parts.reduce((s, b) => s + b.length, 0));
      parts.reduce((o, b) => (model.set(b, o), o + b.length), 0);
      const rec = await limit(ort.InferenceSession.create(model, opts));
      emit(100);
      return { det, rec };
    })().catch((e) => {
      engines.delete(variant);
      lastPct.delete(variant);
      throw e;
    });
    p.finally(() => set.clear()).catch(() => undefined);
    engines.set(variant, p);
  }
  return p;
}

/** Detecta os rostos de uma imagem e gera a assinatura de cada um. */
export async function facesOf(
  img: ImageBitmap | HTMLImageElement | HTMLCanvasElement,
  o: { maxSide?: number; minScore?: number; variant?: EngineVariant; minSharpness?: number; tiles?: boolean } = {},
): Promise<FaceWithVec[]> {
  const { det, rec } = await loadEngine(undefined, o.variant);
  const W = 'naturalWidth' in img ? img.naturalWidth : img.width;
  const H = 'naturalHeight' in img ? img.naturalHeight : img.height;
  // Cópia em resolução boa para o recorte do rosto (até 2000 px no lado maior).
  const kFull = Math.min(1, (o.maxSide ?? 2000) / Math.max(W, H));
  const fw = Math.round(W * kFull);
  const fh = Math.round(H * kFull);
  const full = ctx2d(fw, fh);
  full.drawImage(img, 0, 0, fw, fh);
  const pixels = full.getImageData(0, 0, fw, fh).data;
  // Detector: 640×640 com a região reduzida no canto superior esquerdo. Devolve rostos em coordenadas da cópia.
  const dc = ctx2d(DET_SIZE, DET_SIZE);
  const detect = async (sx: number, sy: number, sw: number, sh: number) => {
    const k = DET_SIZE / Math.max(sw, sh);
    dc.fillStyle = '#000';
    dc.fillRect(0, 0, DET_SIZE, DET_SIZE);
    dc.drawImage(full.canvas, sx, sy, sw, sh, 0, 0, Math.round(sw * k), Math.round(sh * k));
    const out = await det.run({ input: new ort.Tensor('float32', detectorTensor(dc.getImageData(0, 0, DET_SIZE, DET_SIZE).data), [1, 3, DET_SIZE, DET_SIZE]) });
    return decodeYunet(out as never, DET_SIZE, o.minScore ?? 0.6).map((f): Face => {
      const s = scaleFace(f, k);
      return { ...s, x: s.x + sx, y: s.y + sy, landmarks: s.landmarks.map((v, i) => v + (i % 2 ? sy : sx)) };
    });
  };
  let found = await detect(0, 0, fw, fh);
  // Fotos do evento: também em 4 blocos sobrepostos (60% cada). Rostos pequenos em fotos de grupo
  // ficam maiores para o detector (+22% de rostos utilizáveis nas fotos de teste). Duplicados saem no NMS.
  if ((o.tiles ?? (o.variant ?? 'full') === 'full') && Math.max(fw, fh) >= 1200) {
    const tw = Math.round(fw * 0.6);
    const th = Math.round(fh * 0.6);
    for (const [x, y] of [[0, 0], [fw - tw, 0], [0, fh - th], [fw - tw, fh - th]] as const) found = found.concat(await detect(x, y, tw, th));
    found = nms(found, 0.3);
  }
  const faces = found.filter(usableFace);
  const result: FaceWithVec[] = [];
  for (const f of faces) {
    // Rosto desfocado (ex.: pessoa ao fundo fora de foco): não indexa. Medido no tamanho real do rosto.
    const sharp = faceSharpness(pixels, fw, fh, f);
    if (sharp < (o.minSharpness ?? MIN_SHARPNESS)) continue;
    const crop = alignCrop(pixels, fw, fh, f.landmarks);
    const r = await rec.run({ data: new ort.Tensor('float32', recognizerTensor(crop), [1, 3, REC_SIZE, REC_SIZE]) });
    // Coordenadas de volta ao tamanho original da imagem.
    result.push({ ...scaleFace(f, kFull), vec: normalize((r.fc1 as ort.Tensor).data as Float32Array), sharp: Math.round(sharp) });
  }
  return result;
}
