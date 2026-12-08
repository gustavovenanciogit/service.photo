/**
 * CARROSSEL DA PÁGINA INICIAL (Infinite Vertical Marquee) — regras puras
 * ------------------------------------------------------------------
 * Guardado em src/data/portfolio.json (chave "carousel"), editado em Painel → Site → Fotos
 * e publicado junto com o portfólio (commit no GitHub → o site atualiza em 1–2 min).
 * Usado no build (Hero.astro), no painel (prévia) e no servidor (validação ao publicar).
 *
 * Só fotografias reais do portfólio (arquivos em src/assets/portfolio/). Sem "carousel" no arquivo,
 * vale o padrão: fotos visíveis do portfólio distribuídas nas 3 colunas.
 */

export const CATEGORY_LABELS: Record<string, string> = {
  esportes: 'Esportes',
  'artes-marciais': 'Artes marciais',
  ensaios: 'Ensaios',
  'eventos-sociais': 'Eventos sociais',
  'eventos-corporativos': 'Eventos corporativos',
};

export type Direction = 'up' | 'down';
/** auto = proporção real da foto (limitada); alta = 4:5; quadrada = 1:1; larga = 4:3. */
export type Shape = 'auto' | 'alta' | 'quadrada' | 'larga';
export const SHAPES: { id: Shape; label: string; ratio: number }[] = [
  { id: 'auto', label: 'Proporção da foto', ratio: 0 },
  { id: 'alta', label: 'Alta (4:5)', ratio: 1.25 },
  { id: 'quadrada', label: 'Quadrada', ratio: 1 },
  { id: 'larga', label: 'Larga (4:3)', ratio: 0.75 },
];

export interface CarouselItem {
  file: string; // "pasta/arquivo.jpg"
  position: string; // enquadramento, ex.: "50% 40%"
  label: string; // '' = nome da categoria
  shape: Shape;
}
export interface CarouselColumn {
  direction: Direction;
  duration: number; // segundos por ciclo completo
  items: CarouselItem[];
}
export interface CarouselConfig {
  enabled: boolean; // animação ligada (desligada = fotos paradas)
  showLabels: boolean;
  columns: [CarouselColumn, CarouselColumn, CarouselColumn];
}

export const DURATION = { min: 15, max: 120 } as const;
export const MAX_PER_COLUMN = 12;
export const DEFAULT_DIRECTIONS: Direction[] = ['up', 'down', 'up'];
export const DEFAULT_DURATIONS = [35, 45, 40];

const POS = /^\d{1,3}% \d{1,3}%$/;
const folderOf = (file: string) => file.split('/')[0] ?? '';
export const categoryLabel = (file: string) => CATEGORY_LABELS[folderOf(file)] ?? '';
/** Etiqueta mostrada: a personalizada ou o nome da categoria. */
export const itemLabel = (it: Pick<CarouselItem, 'file' | 'label'>) => it.label.trim() || categoryLabel(it.file);

/** Padrão: fotos (na ordem do portfólio) distribuídas em rodízio nas 3 colunas. */
export function defaultCarousel(files: string[]): CarouselConfig {
  const cols = [0, 1, 2].map((c) => ({
    direction: DEFAULT_DIRECTIONS[c]!,
    duration: DEFAULT_DURATIONS[c]!,
    items: files.filter((_, i) => i % 3 === c).slice(0, MAX_PER_COLUMN).map((file) => ({ file, position: '50% 50%', label: '', shape: 'auto' as Shape })),
  }));
  return { enabled: true, showLabels: true, columns: cols as CarouselConfig['columns'] };
}

/**
 * Valida o que vem do painel (ou do arquivo). `available` = fotos que podem entrar
 * (existem e não estão ocultas). Fotos que não existem mais são ignoradas.
 */
export function parseCarousel(input: unknown, available: Set<string>): CarouselConfig | null {
  if (!input || typeof input !== 'object') return null;
  const o = input as Record<string, unknown>;
  const rawCols = Array.isArray(o.columns) ? o.columns : [];
  const cols = [0, 1, 2].map((c) => {
    const r = (rawCols[c] && typeof rawCols[c] === 'object' ? rawCols[c] : {}) as Record<string, unknown>;
    const d = Math.round(Number(r.duration));
    const items = (Array.isArray(r.items) ? r.items : [])
      .map((x) => (x && typeof x === 'object' ? (x as Record<string, unknown>) : {}))
      .filter((x) => typeof x.file === 'string' && available.has(x.file))
      .slice(0, MAX_PER_COLUMN)
      .map((x) => ({
        file: x.file as string,
        position: typeof x.position === 'string' && POS.test(x.position) ? x.position : '50% 50%',
        label: typeof x.label === 'string' ? x.label.replace(/\s+/g, ' ').trim().slice(0, 30) : '',
        shape: (SHAPES.some((s) => s.id === x.shape) ? x.shape : 'auto') as Shape,
      }));
    return {
      direction: (r.direction === 'down' ? 'down' : r.direction === 'up' ? 'up' : DEFAULT_DIRECTIONS[c]) as Direction,
      duration: Number.isFinite(d) ? Math.min(DURATION.max, Math.max(DURATION.min, d)) : DEFAULT_DURATIONS[c]!,
      items,
    };
  });
  return { enabled: o.enabled !== false, showLabels: o.showLabels !== false, columns: cols as CarouselConfig['columns'] };
}

/** Configuração efetiva: a salva (válida) ou o padrão; coluna vazia recebe fotos do padrão. */
export function effectiveCarousel(saved: unknown, files: string[]): CarouselConfig {
  const available = new Set(files);
  const cfg = parseCarousel(saved, available) ?? defaultCarousel(files);
  const def = defaultCarousel(files);
  cfg.columns.forEach((col, i) => {
    if (!col.items.length) col.items = def.columns[i]!.items.length ? def.columns[i]!.items : def.columns.flatMap((c) => c.items).slice(0, 4);
  });
  return cfg;
}

/** Altura relativa (altura ÷ largura) do quadro da foto. Proporção real limitada para o mosaico ficar equilibrado. */
export function itemRatio(shape: Shape, w: number, h: number) {
  const fixed = SHAPES.find((s) => s.id === shape)?.ratio;
  if (fixed) return fixed;
  const r = w > 0 && h > 0 ? h / w : 1.25;
  return Math.min(1.5, Math.max(0.7, Math.round(r * 100) / 100));
}

/**
 * Para o loop não mostrar espaço vazio: repete a lista da coluna até a soma das alturas
 * relativas passar de `minRatio` (altura da área ÷ largura da coluna, com folga).
 * A página duplica esse resultado e anima de 0 a −50% — o fim encaixa no começo.
 */
export function fillColumn<T>(items: T[], ratioOf: (it: T) => number, minRatio = 6) {
  if (!items.length) return [];
  const out: T[] = [];
  let sum = 0;
  // Sempre ciclos completos da lista (a ordem se mantém igual em toda a coluna).
  for (let i = 0; sum < minRatio || i % items.length !== 0; i++) {
    const it = items[i % items.length]!;
    out.push(it);
    sum += ratioOf(it);
    if (out.length >= 60 && i % items.length === items.length - 1) break;
  }
  return out;
}
