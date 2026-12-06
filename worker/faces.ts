/**
 * RECONHECIMENTO FACIAL — PILOTO (só no painel, exige login)
 * ------------------------------------------------------------------
 *   GET    /api/events/:id/faces                 → situação do índice (fotos indexadas, rostos)
 *   GET    /api/events/:id/faces/vectors         → assinaturas do evento (a comparação roda no navegador do fotógrafo)
 *   POST   /api/events/:id/photos/:pid/faces     → grava os rostos de uma foto (substitui)
 *   DELETE /api/events/:id/faces                 → apaga o índice do evento
 *   POST   /api/events/:id/faces/consent         → registra o consentimento do voluntário (versão do texto)
 *   POST   /api/faces/consent/:cid/revoke        → revoga um consentimento (e apaga as medições dele)
 *   GET/POST /api/events/:id/faces/pilot         → medições do piloto (acerto por limite)
 *   PUT    /api/events/:id/faces/pack            → pacote de busca (gerado no navegador do fotógrafo) → R2
 *   POST   /api/events/:id/faces/public          → liga/desliga a busca por selfie (exige aviso do evento confirmado)
 *   POST   /api/events/:id/faces/remove          → tira fotos da busca (pedido de exclusão de alguém)
 *   GET/PUT /api/faces/settings                  → nível de exigência da busca pública
 *   GET/POST /api/faces/sessions                 → histórico de sessões de validação (nunca sobrescreve)
 *   POST   /api/faces/threshold                  → aplica limiar (geral ou de um evento) e registra o anterior
 *   POST   /api/faces/threshold/restore          → volta ao limiar anterior (geral ou do evento)
 *   GET    /api/faces/threshold/history          → alterações registradas
 *   GET    /api/faces/labels                     → respostas do "Treinar IA" (todas, para a calibragem)
 *   POST   /api/events/:id/faces/labels          → grava/troca uma resposta (par de rostos)
 *   DELETE /api/faces/labels/:pair               → desfaz uma resposta
 * Público (sem login):
 *   POST   /api/public/events/:slug/faces        → busca por selfie, com o termo aceito (registrado)
 * Nenhuma imagem de rosto é enviada ou guardada — só assinaturas (128 números) e caixas.
 * Selfies NUNCA chegam ao servidor: viram assinatura no navegador; a assinatura é usada na busca e descartada.
 */
import { COSINE_MATCH, decodeVec, packCount, searchPack, validThreshold } from '../src/lib/faces.ts';
import { store } from '../src/config/store.ts';
import { autoTuneDecision, MODEL_VERSION, PIPELINE_VERSION } from '../src/lib/face-validation.ts';
import { signPhotoAccess } from './auth.ts';
import { newId } from '../src/lib/crm.ts';

type Json = (data: unknown, status?: number, headers?: Record<string, string>) => Response;
const now = () => new Date().toISOString();
const MAX_FACES_PER_PHOTO = 60;

type Env = { DB: D1Database; PHOTOS?: R2Bucket; ADMIN_PASSWORD?: string };
const packKey = (eventId: string) => `events/${eventId}/faces.bin`;
const MAX_PACK = 26_000_000;

/** Ajuste automático: ligado por padrão (só desliga se o fotógrafo desligar). */
export const autoTuneOn = async (db: D1Database) => (await db.prepare("SELECT value FROM settings WHERE key = 'face_auto'").first<{ value: string }>())?.value !== '0';
const setSetting = (db: D1Database, key: string, value: string) =>
  db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value = ?2, updated_at = ?3').bind(key, value, now()).run();

export async function faceThreshold(db: D1Database) {
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'face_threshold'").first<{ value: string }>();
  return validThreshold(Number(row?.value)) ?? COSINE_MATCH;
}

/** Apaga tudo do reconhecimento facial de um evento (usado ao excluir/limpar o evento). */
export const purgeFaces = (db: D1Database, eventId: string) => [
  db.prepare('DELETE FROM face_index WHERE event_id = ?').bind(eventId),
  db.prepare('DELETE FROM face_pilot_runs WHERE event_id = ?').bind(eventId),
];

export async function facesApi(req: Request, env: Env, path: string, json: Json, readJson: (r: Request, max?: number) => Promise<unknown>) {
  const db = env.DB;
  const method = req.method;

  const revoke = /^\/api\/faces\/consent\/(fc_[a-z0-9]{6,30})\/revoke$/.exec(path);
  if (revoke && method === 'POST') {
    await db.batch([
      db.prepare("UPDATE face_consents SET revoked_at = ? WHERE id = ? AND revoked_at = ''").bind(now(), revoke[1]!),
      db.prepare('DELETE FROM face_pilot_runs WHERE consent_id = ?').bind(revoke[1]!),
    ]);
    return json({ ok: true });
  }

  // ── Sessões de validação ──
  if (path === '/api/faces/sessions') {
    if (method === 'GET') return json((await db.prepare('SELECT * FROM face_sessions ORDER BY created_at ASC LIMIT 2000').all()).results);
    if (method === 'POST') {
      const b = (await readJson(req)) as Record<string, unknown>;
      const num = (v: unknown, min: number, max: number, dflt = -1) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : dflt);
      const int = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) < 1e7 ? (v as number) : 0);
      const ev = typeof b.event_id === 'string' && /^evt_[a-z0-9]{6,30}$/.test(b.event_id) ? b.event_id : '';
      const t = validThreshold(b.threshold);
      if (t === null) return json({ error: 'Limiar inválido.' }, 400);
      const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
      await db
        .prepare(
          `INSERT INTO face_sessions (id, event_id, kind, model, pipeline, threshold, recommended, same, diff, unsure, recall, precision, fpr, set_id, created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .bind(
          newId('fs'), ev, b.kind === 'config' || b.kind === 'auto' ? b.kind : 'treino', str(b.model, 80), str(b.pipeline, 80), t, num(b.recommended, 0, 1), int(b.same), int(b.diff), int(b.unsure),
          num(b.recall, 0, 1), num(b.precision, 0, 1), num(b.fpr, 0, 1), str(b.set_id, 16), now(),
        )
        .run();
      return json({ ok: true }, 201);
    }
  }

  // ── Limiar: geral ou de um evento, com histórico para restaurar ──
  if (path === '/api/faces/threshold/history' && method === 'GET') {
    return json((await db.prepare('SELECT * FROM face_threshold_log ORDER BY created_at DESC LIMIT 100').all()).results);
  }
  if ((path === '/api/faces/threshold' || path === '/api/faces/threshold/restore') && method === 'POST') {
    const b = (await readJson(req)) as { event_id?: unknown; threshold?: unknown; note?: unknown };
    const ev = typeof b.event_id === 'string' && /^evt_[a-z0-9]{6,30}$/.test(b.event_id) ? b.event_id : '';
    if (ev && !(await db.prepare('SELECT 1 FROM events WHERE id = ?').bind(ev).first())) return json({ error: 'Evento não encontrado.' }, 404);
    const current = ev
      ? ((await db.prepare('SELECT face_threshold AS t FROM events WHERE id = ?').bind(ev).first<{ t: number }>())?.t ?? -1)
      : await faceThreshold(db);
    let next: number;
    let note = typeof b.note === 'string' ? b.note.slice(0, 200) : '';
    if (path.endsWith('/restore')) {
      const last = await db.prepare('SELECT old_value FROM face_threshold_log WHERE event_id = ? ORDER BY created_at DESC LIMIT 1').bind(ev).first<{ old_value: number }>();
      if (!last) return json({ error: 'Não há alteração anterior para restaurar.' }, 404);
      next = last.old_value;
      note = 'Restaurado';
    } else {
      // Evento: -1 volta a usar o limiar geral.
      const t = ev && b.threshold === -1 ? -1 : validThreshold(b.threshold);
      if (t === null) return json({ error: 'Limiar inválido.' }, 400);
      next = t;
    }
    const stmts = [
      db.prepare('INSERT INTO face_threshold_log (id, event_id, old_value, new_value, note, created_at) VALUES (?,?,?,?,?,?)').bind(newId('ft'), ev, current, next, note, now()),
      ev
        ? db.prepare('UPDATE events SET face_threshold = ? WHERE id = ?').bind(next, ev)
        : db
            .prepare("INSERT INTO settings (key, value, updated_at) VALUES ('face_threshold', ?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?1, updated_at = ?2")
            .bind(String(next), now()),
    ];
    await db.batch(stmts);
    return json({ ok: true, event_id: ev, old: current, threshold: next });
  }

  if (path === '/api/faces/labels' && method === 'DELETE') {
    await db.prepare('DELETE FROM face_labels').run();
    return json({ ok: true });
  }
  if (path === '/api/faces/labels' && method === 'GET') {
    const rows = (await db.prepare('SELECT event_id AS e, pair, score AS s, answer AS ans, created_at AS at FROM face_labels ORDER BY created_at DESC LIMIT 20000').all()).results;
    return json(rows);
  }
  const unlabel = /^\/api\/faces\/labels\/(fx_[a-z0-9]{6,30}\|fx_[a-z0-9]{6,30})$/.exec(decodeURIComponent(path));
  if (unlabel && method === 'DELETE') {
    await db.prepare('DELETE FROM face_labels WHERE pair = ?').bind(unlabel[1]!).run();
    return json({ ok: true });
  }

  if (path === '/api/faces/settings') {
    if (method === 'GET') return json({ threshold: await faceThreshold(db), default: COSINE_MATCH, auto: await autoTuneOn(db) });
    if (method === 'PUT') {
      const b = (await readJson(req)) as { threshold?: unknown; auto?: unknown };
      if (typeof b.auto === 'boolean') await setSetting(db, 'face_auto', b.auto ? '1' : '0');
      if (b.threshold !== undefined) {
        const t = validThreshold(b.threshold);
        if (t === null) return json({ error: 'Nível inválido.' }, 400);
        await setSetting(db, 'face_threshold', String(t));
      }
      return json({ threshold: await faceThreshold(db), default: COSINE_MATCH, auto: await autoTuneOn(db) });
    }
  }

  // ── Ajuste automático do limiar GERAL com todas as avaliações (chamado ao fim de cada lote) ──
  if (path === '/api/faces/auto-tune' && method === 'POST') {
    if (!(await autoTuneOn(db))) return json({ applied: false, reason: 'Ajuste automático desligado.' });
    const labels = (await db.prepare('SELECT score AS s, answer AS ans FROM face_labels LIMIT 20000').all<{ s: number; ans: 'same' | 'diff' | 'unsure' }>()).results;
    const current = await faceThreshold(db);
    const d = autoTuneDecision(labels, current);
    if (!d.apply) return json({ applied: false, threshold: current, reason: d.reason });
    const m = d.metrics;
    await db.batch([
      db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('face_threshold', ?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?1, updated_at = ?2").bind(String(d.to), now()),
      db.prepare('INSERT INTO face_threshold_log (id, event_id, old_value, new_value, note, created_at) VALUES (?,?,?,?,?,?)').bind(newId('ft'), '', d.from, d.to, `Ajuste automático · ${d.reason}`.slice(0, 200), now()),
      db
        .prepare(
          `INSERT INTO face_sessions (id, event_id, kind, model, pipeline, threshold, recommended, same, diff, unsure, recall, precision, fpr, set_id, created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .bind(newId('fs'), '', 'auto', MODEL_VERSION, PIPELINE_VERSION, d.to, d.target, m.same, m.diff, m.unsure, m.recall ?? -1, m.precision ?? -1, m.fpr ?? -1, '', now()),
    ]);
    return json({ applied: true, from: d.from, threshold: d.to, target: d.target, reason: d.reason });
  }

  const m = /^\/api\/events\/(evt_[a-z0-9]{6,30})\/(?:faces(?:\/(vectors|consent|pilot|pack|public|remove|labels))?|photos\/(ph_[a-z0-9]{6,30})\/faces)$/.exec(path);
  if (!m) return null;
  const [, eventId, sub, photoId] = m as unknown as [string, string, string | undefined, string | undefined];
  const ev = await db.prepare('SELECT face_search, face_pack_at FROM events WHERE id = ?').bind(eventId).first<{ face_search: number; face_pack_at: string }>();
  if (!ev) return json({ error: 'Evento não encontrado.' }, 404);

  if (photoId && method === 'POST') {
    const photo = await db.prepare('SELECT id FROM event_photos WHERE id = ? AND event_id = ?').bind(photoId, eventId).first();
    if (!photo) return json({ error: 'Foto não encontrada.' }, 404);
    const body = (await readJson(req, 200_000)) as { faces?: unknown; pipeline?: unknown };
    const pipeline = Number.isInteger(body.pipeline) && (body.pipeline as number) >= 1 && (body.pipeline as number) <= 100 ? (body.pipeline as number) : 1;
    const list = Array.isArray(body.faces) ? body.faces.slice(0, MAX_FACES_PER_PHOTO) : null;
    if (!list) return json({ error: 'Lista de rostos inválida.' }, 400);
    const rows: { vec: string; score: number; box: string; sharp: number }[] = [];
    for (const f of list as { vec?: unknown; score?: unknown; box?: unknown; sharp?: unknown }[]) {
      if (typeof f.vec !== 'string' || !decodeVec(f.vec)) return json({ error: 'Assinatura inválida.' }, 400);
      const score = typeof f.score === 'number' && f.score >= 0 && f.score <= 1 ? f.score : 0;
      const box = Array.isArray(f.box) && f.box.length === 4 && f.box.every((v) => typeof v === 'number' && Number.isFinite(v)) ? f.box.map((v: number) => Math.round(v)).join(',') : '';
      const sharp = typeof f.sharp === 'number' && Number.isFinite(f.sharp) && f.sharp >= 0 ? Math.round(Math.min(f.sharp, 1e6)) : -1;
      rows.push({ vec: f.vec, score, box, sharp });
    }
    const t = now();
    await db.batch([
      db.prepare('DELETE FROM face_index WHERE photo_id = ?').bind(photoId),
      ...rows.map((r) =>
        db.prepare('INSERT INTO face_index (id, event_id, photo_id, vec, score, box, sharp, created_at) VALUES (?,?,?,?,?,?,?,?)').bind(newId('fx'), eventId, photoId, r.vec, r.score, r.box, r.sharp, t),
      ),
      db.prepare('UPDATE event_photos SET faces = ?, face_ver = ? WHERE id = ?').bind(rows.length, pipeline, photoId),
    ]);
    return json({ ok: true, faces: rows.length });
  }

  if (!sub && method === 'GET') {
    const s = await db
      .prepare('SELECT COUNT(*) AS total, SUM(CASE WHEN faces >= 0 THEN 1 ELSE 0 END) AS indexed, SUM(CASE WHEN faces > 0 THEN faces ELSE 0 END) AS faces FROM event_photos WHERE event_id = ? AND ready = 1')
      .bind(eventId)
      .first<{ total: number; indexed: number | null; faces: number | null }>();
    const pending = (await db.prepare('SELECT id, seq FROM event_photos WHERE event_id = ? AND ready = 1 AND faces < 0 ORDER BY seq').bind(eventId).all<{ id: string; seq: number }>()).results;
    // ?v=N: fotos lidas com versão anterior do reconhecimento (relidas sem tirar a busca do ar).
    const v = Number(new URL(req.url).searchParams.get('v'));
    const outdated = Number.isInteger(v) && v > 1 && v < 1000
      ? (await db.prepare('SELECT id, seq FROM event_photos WHERE event_id = ? AND ready = 1 AND faces >= 0 AND face_ver < ? ORDER BY seq').bind(eventId, v).all<{ id: string; seq: number }>()).results
      : [];
    return json({ total: s?.total ?? 0, indexed: s?.indexed ?? 0, faces: s?.faces ?? 0, pending, outdated, face_search: ev.face_search === 1, face_pack_at: ev.face_pack_at });
  }

  if (!sub && method === 'DELETE') {
    if (env.PHOTOS) await env.PHOTOS.delete(packKey(eventId));
    await db.batch([
      ...purgeFaces(db, eventId),
      db.prepare('UPDATE event_photos SET faces = -1 WHERE event_id = ?').bind(eventId),
      db.prepare("UPDATE events SET face_search = 0, face_pack_at = '' WHERE id = ?").bind(eventId),
    ]);
    return json({ ok: true });
  }

  if (sub === 'vectors' && method === 'GET') {
    const rows = (
      await db
        .prepare('SELECT f.id, f.photo_id AS p, e.seq AS n, f.vec AS v, f.box AS b, e.width AS w, e.height AS h, f.sharp AS sh FROM face_index f JOIN event_photos e ON e.id = f.photo_id WHERE f.event_id = ?')
        .bind(eventId)
        .all<{ id: string; p: string; n: number; v: string; b: string; w: number; h: number; sh: number }>()
    ).results;
    return json(rows);
  }

  if (sub === 'pack' && method === 'PUT') {
    if (!env.PHOTOS) return json({ error: 'Armazenamento de fotos não configurado.' }, 503);
    if (Number(req.headers.get('Content-Length') ?? 0) > MAX_PACK) return json({ error: 'Pacote grande demais.' }, 413);
    const buf = await req.arrayBuffer();
    if (buf.byteLength > MAX_PACK || packCount(buf) === null) return json({ error: 'Pacote inválido.' }, 400);
    await env.PHOTOS.put(packKey(eventId), buf, { httpMetadata: { contentType: 'application/octet-stream' } });
    const t = now();
    await db.prepare('UPDATE events SET face_pack_at = ? WHERE id = ?').bind(t, eventId).run();
    return json({ ok: true, faces: packCount(buf), face_pack_at: t });
  }

  if (sub === 'public' && method === 'POST') {
    const body = (await readJson(req)) as { enabled?: unknown; notice?: unknown };
    const on = body.enabled === true;
    if (on && body.notice !== true) return json({ error: 'Confirme que o público do evento foi avisado sobre o reconhecimento facial.' }, 400);
    await db.prepare('UPDATE events SET face_search = ? WHERE id = ?').bind(on ? 1 : 0, eventId).run();
    return json({ ok: true, face_search: on });
  }

  if (sub === 'remove' && method === 'POST') {
    const nums = (((await readJson(req)) as { numbers?: unknown }).numbers as unknown[]) ?? [];
    const list = Array.isArray(nums) ? [...new Set(nums.filter((n): n is number => Number.isInteger(n) && (n as number) > 0))].slice(0, 500) : [];
    if (!list.length) return json({ error: 'Informe os números das fotos.' }, 400);
    const ids = (
      await db
        .prepare('SELECT id FROM event_photos WHERE event_id = ? AND seq IN (SELECT value FROM json_each(?))')
        .bind(eventId, JSON.stringify(list))
        .all<{ id: string }>()
    ).results.map((r) => r.id);
    if (!ids.length) return json({ error: 'Nenhuma foto com esses números.' }, 404);
    await db.batch([
      db.prepare('DELETE FROM face_index WHERE event_id = ? AND photo_id IN (SELECT value FROM json_each(?))').bind(eventId, JSON.stringify(ids)),
      // 0 rostos e versão 1000: não volta para a fila de leitura nem é relida nas atualizações.
      db.prepare('UPDATE event_photos SET faces = 0, face_ver = 1000 WHERE event_id = ? AND id IN (SELECT value FROM json_each(?))').bind(eventId, JSON.stringify(ids)),
    ]);
    return json({ ok: true, removed: ids.length });
  }

  if (sub === 'labels' && method === 'POST') {
    const b = (await readJson(req)) as { a?: unknown; b?: unknown; score?: unknown; answer?: unknown };
    const ok = (x: unknown): x is string => typeof x === 'string' && /^fx_[a-z0-9]{6,30}$/.test(x);
    if (!ok(b.a) || !ok(b.b) || b.a === b.b) return json({ error: 'Par inválido.' }, 400);
    if (typeof b.score !== 'number' || !Number.isFinite(b.score) || Math.abs(b.score) > 1.0001) return json({ error: 'Pontuação inválida.' }, 400);
    if (b.answer !== 'same' && b.answer !== 'diff' && b.answer !== 'unsure') return json({ error: 'Resposta inválida.' }, 400);
    const pair = b.a < b.b ? `${b.a}|${b.b}` : `${b.b}|${b.a}`;
    await db
      .prepare('INSERT INTO face_labels (id, event_id, pair, score, answer, created_at) VALUES (?,?,?,?,?,?) ON CONFLICT(pair) DO UPDATE SET answer = excluded.answer, created_at = excluded.created_at')
      .bind(newId('fl'), eventId, pair, Math.round(b.score * 10000) / 10000, b.answer, now())
      .run();
    return json({ ok: true, pair });
  }

  if (sub === 'consent' && method === 'POST') {
    const body = (await readJson(req)) as { version?: unknown; label?: unknown; accept?: unknown };
    if (body.accept !== true || typeof body.version !== 'string' || !/^[\w.-]{3,40}$/.test(body.version)) return json({ error: 'É preciso marcar o consentimento.' }, 400);
    const id = newId('fc');
    const label = typeof body.label === 'string' ? body.label.trim().slice(0, 60) : '';
    await db.prepare('INSERT INTO face_consents (id, event_id, version, label, created_at) VALUES (?,?,?,?,?)').bind(id, eventId, body.version, label, now()).run();
    return json({ id });
  }

  if (sub === 'pilot') {
    if (method === 'GET') {
      const rows = (
        await db
          .prepare('SELECT r.id, r.consent_id, r.data, r.created_at, c.label, c.version FROM face_pilot_runs r LEFT JOIN face_consents c ON c.id = r.consent_id WHERE r.event_id = ? ORDER BY r.created_at DESC LIMIT 200')
          .bind(eventId)
          .all<{ id: string; consent_id: string; data: string; created_at: string; label: string | null; version: string | null }>()
      ).results;
      return json(rows.map((r) => ({ ...r, data: JSON.parse(r.data) as unknown })));
    }
    if (method === 'POST') {
      const body = (await readJson(req, 50_000)) as { consent_id?: unknown; data?: unknown };
      const consentId = typeof body.consent_id === 'string' ? body.consent_id : '';
      const ok = consentId && (await db.prepare("SELECT 1 FROM face_consents WHERE id = ? AND event_id = ? AND revoked_at = ''").bind(consentId, eventId).first());
      if (!ok) return json({ error: 'Consentimento não encontrado.' }, 400);
      const data = JSON.stringify(body.data ?? {});
      if (data.length > 40_000) return json({ error: 'Medição grande demais.' }, 413);
      await db.prepare('INSERT INTO face_pilot_runs (id, event_id, consent_id, data, created_at) VALUES (?,?,?,?,?)').bind(newId('fr'), eventId, consentId, data, now()).run();
      return json({ ok: true });
    }
  }
  return json({ error: 'Não encontrado.' }, 404);
}

/**
 * Busca pública por selfie. Recebe só a assinatura da selfie (gerada no aparelho do comprador)
 * e o aceite do termo. Registra o aceite (sem dados pessoais), compara com o pacote do evento e
 * devolve as fotos parecidas. A assinatura não é guardada.
 */
export async function publicFaceSearch(env: Env, event: { id: string; face_search: boolean; face_only?: boolean; face_threshold?: number }, body: unknown, json: Json) {
  const b = (body ?? {}) as { vec?: unknown; accept?: unknown; version?: unknown };
  if (!event.face_search) return json({ error: 'A busca por selfie não está disponível neste evento.' }, 404);
  if (b.accept !== true || b.version !== store.faceSearch.termsVersion) return json({ error: 'É preciso aceitar o termo para buscar por selfie.' }, 400);
  const vec = typeof b.vec === 'string' ? decodeVec(b.vec) : null;
  if (!vec) return json({ error: 'Não foi possível ler o rosto da selfie. Tente outra foto.' }, 400);
  const obj = env.PHOTOS ? await env.PHOTOS.get(packKey(event.id)) : null;
  if (!obj) return json({ error: 'A busca por selfie não está disponível neste evento.' }, 404);
  const db = env.DB;
  const consentId = newId('fc');
  const [threshold, buf] = await Promise.all([
    // Limiar do evento (se definido) ou o geral.
    event.face_threshold !== undefined && event.face_threshold >= 0 ? event.face_threshold : faceThreshold(db),
    obj.arrayBuffer(),
    db.prepare("INSERT INTO face_consents (id, event_id, version, label, created_at) VALUES (?,?,?,'comprador',?)").bind(consentId, event.id, store.faceSearch.termsVersion, now()).run(),
  ]);
  const found = searchPack(buf as ArrayBuffer, vec, threshold as number);
  vec.fill(0);
  if (!found.length) return json({ consent: consentId, photos: [] });
  const rows = (
    await db
      .prepare('SELECT id, seq, width, height FROM event_photos WHERE event_id = ? AND ready = 1 AND seq IN (SELECT value FROM json_each(?))')
      .bind(event.id, JSON.stringify(found.map((f) => f.n)))
      .all<{ id: string; seq: number; width: number; height: number }>()
  ).results;
  const byN = new Map(rows.map((r) => [r.seq, r]));
  // Mais parecidas primeiro; a pontuação não é enviada.
  const photos = found.flatMap((f) => {
    const r = byN.get(f.n);
    return r ? [{ id: r.id, n: r.seq, w: r.width, h: r.height }] : [];
  });
  // Galeria privada: cada foto encontrada vem com uma chave de acesso temporária (só quem fez a busca recebe).
  if (event.face_only) {
    if (!env.ADMIN_PASSWORD) return json({ error: 'Busca indisponível no momento.' }, 503);
    const keys = await Promise.all(photos.map((p) => signPhotoAccess(env.ADMIN_PASSWORD!, p.id)));
    return json({ consent: consentId, photos: photos.map((p, i) => ({ ...p, q: keys[i] })) });
  }
  return json({ consent: consentId, photos });
}
