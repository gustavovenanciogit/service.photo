/**
 * GALERIA DE VENDAS — regras puras (servidor, página e testes usam as mesmas)
 * ------------------------------------------------------------------
 * - Orientação pela dimensão REAL do arquivo (não pelo nome).
 * - Filtros e ordenação da consulta pública.
 * - Oferta do pacote: só é "econômica" quando sai mais barato que as avulsas.
 * - Distribuição em colunas (masonry) pela proporção de cada foto.
 */
import { selectionPrice } from './events.ts';
import { nextTier, photosCents, type Priced } from './pricing.ts';

export type Orientation = 'vertical' | 'horizontal' | 'square';
export const ORIENTATIONS: Orientation[] = ['vertical', 'horizontal', 'square'];
export type GalleryOrder = 'asc' | 'desc' | 'new' | 'old';

/** Quadrada quando os lados diferem até 3%. Sem dimensões: null. */
export function orientationOf(w: number, h: number): Orientation | null {
  if (!(w > 0 && h > 0)) return null;
  if (Math.abs(w - h) * 100 <= 3 * Math.max(w, h)) return 'square';
  return h > w ? 'vertical' : 'horizontal';
}

/** Mesma regra em SQL (colunas width/height). */
export const ORIENTATION_SQL: Record<Orientation, string> = {
  square: '(width > 0 AND height > 0 AND abs(width - height) * 100 <= 3 * max(width, height))',
  vertical: '(width > 0 AND height > width AND abs(width - height) * 100 > 3 * max(width, height))',
  horizontal: '(height > 0 AND width > height AND abs(width - height) * 100 > 3 * max(width, height))',
};

export const ORDER_SQL: Record<GalleryOrder, string> = {
  asc: 'seq ASC',
  desc: 'seq DESC',
  new: 'created_at DESC, seq DESC',
  old: 'created_at ASC, seq ASC',
};

export interface GalleryQuery {
  orient: Orientation | 'all';
  order: GalleryOrder;
  offset: number;
  from: number; // a partir da foto nº (busca); 0 = desde o início
}

export function parseGalleryQuery(p: URLSearchParams): GalleryQuery {
  const orient = p.get('orient');
  const order = p.get('order');
  const int = (v: string | null, max: number) => Math.min(max, Math.max(0, Number.parseInt(v ?? '0', 10) || 0));
  return {
    orient: ORIENTATIONS.includes(orient as Orientation) ? (orient as Orientation) : 'all',
    order: order && order in ORDER_SQL ? (order as GalleryOrder) : 'asc',
    offset: int(p.get('offset'), 1_000_000),
    from: int(p.get('from'), 1_000_000),
  };
}

/**
 * O pacote ("todas as suas fotos") só ganha selo de economia se for mais barato
 * do que comprar avulsas — a partir de quantas fotos ele passa a valer a pena.
 */
export function packOffer(e: Priced, photoCount: number) {
  if (!(e.price_pack > 0) || !(e.price_single > 0)) return { show: false, worthFrom: 0, badge: false };
  const pack = Math.round(e.price_pack * 100);
  // nº mínimo de fotos em que o pacote sai mais barato (já considerando o desconto progressivo)
  let worthFrom = 0;
  for (let n = 1; n <= 2000 && !worthFrom; n++) if (pack < photosCents(n, e)) worthFrom = n;
  return { show: true, worthFrom, badge: !!worthFrom && worthFrom <= photoCount };
}

/** Resumo do carrinho: total, pacote ou faixa aplicada, economia e a próxima faixa. */
export function cartSummary(count: number, e: Priced) {
  const p = selectionPrice(count, e);
  const next = p.usePack ? null : nextTier(count, e);
  return {
    total: p.total, usePack: p.usePack, tiered: p.tiered, unit: p.unit,
    savings: Math.round((p.full - p.total) * 100) / 100,
    /** "Adicione mais N e pague R$ X cada" — só se a próxima faixa ainda sair mais barato que o pacote. */
    next: next && !(e.price_pack > 0 && Math.round(e.price_pack * 100) <= photosCents(next.min, e)) ? next : null,
  };
}

/** Número de colunas por largura de tela (celular 2, tablet 3, computador 4). */
export const columnsFor = (width: number) => (width >= 1200 ? 4 : width >= 768 ? 3 : 2);

/** Coluna mais baixa (onde a próxima foto entra). Empate: a mais à esquerda. */
export function shortestColumn(heights: number[]) {
  let best = 0;
  for (let i = 1; i < heights.length; i++) if (heights[i]! < heights[best]! - 1e-9) best = i;
  return best;
}

/** Altura relativa de uma foto numa coluna de largura 1 (proporção real; sem dimensões, 2:3 horizontal). */
export const relativeHeight = (w: number, h: number) => (w > 0 && h > 0 ? h / w : 2 / 3);

/** Distribui fotos em colunas (masonry): devolve a coluna de cada foto. */
export function distribute(items: { w: number; h: number }[], columns: number, gap = 0.03) {
  const heights = Array.from({ length: columns }, () => 0);
  return items.map((it) => {
    const c = shortestColumn(heights);
    heights[c]! += relativeHeight(it.w, it.h) + gap;
    return c;
  });
}

/**
 * Oferta "todas as minhas fotos" depois da busca por selfie.
 * `found` = fotos encontradas; `selectedOther` = fotos já no carrinho que NÃO estão entre as encontradas.
 * O preço é o mesmo do carrinho (avulsas, com o teto do pacote): o servidor recalcula na compra.
 */
export function allMineOffer(found: number, selectedOther: number, e: Priced) {
  if (found < 1) return null;
  const alone = cartSummary(found, e);
  const withCart = cartSummary(found + selectedOther, e);
  return {
    found,
    total: alone.total, // só as encontradas
    usePack: alone.usePack,
    tiered: alone.tiered,
    unit: alone.unit,
    savings: alone.savings,
    cartTotal: withCart.total, // carrinho inteiro depois de adicionar
    cartCount: found + selectedOther,
  };
}
