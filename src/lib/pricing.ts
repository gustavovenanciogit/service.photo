/**
 * DESCONTO PROGRESSIVO — preço por foto que cai conforme a quantidade
 * ------------------------------------------------------------------
 * Ex.: avulsa R$ 12,90 · a partir de 3 fotos R$ 9,90 cada · a partir de 5 R$ 8,90 cada.
 * O preço da faixa vale para TODAS as fotos do carrinho (5 fotos = 5 × 8,90).
 * O pacote ("todas as suas") continua sendo o teto: o cliente paga o menor valor.
 *
 * Regras de cadastro (para o cliente nunca pagar MENOS ao tirar uma foto, nem achar estranho):
 *  - até MAX_TIERS faixas, "a partir de" crescente (2 a 500 fotos), preço por foto menor a cada faixa;
 *  - ao entrar numa faixa o TOTAL não pode cair: min × preço ≥ (min − 1) × preço anterior.
 * Contas sempre em centavos (sem erro de arredondamento).
 */

export interface PriceTier {
  /** A partir de quantas fotos. */
  min: number;
  /** Preço de cada foto (R$). */
  price: number;
}

export interface Priced {
  price_single: number;
  price_pack: number;
  price_tiers?: PriceTier[];
}

export const MAX_TIERS = 4;
const cents = (reais: number) => Math.round(reais * 100);
const sorted = (t: PriceTier[] | undefined) => [...(t ?? [])].sort((a, b) => a.min - b.min);

/** Preço de cada foto (centavos) para esta quantidade. */
export function unitCents(count: number, e: Priced) {
  let u = cents(e.price_single);
  for (const t of sorted(e.price_tiers)) if (count >= t.min) u = cents(t.price);
  return u;
}

/** Fotos sem pacote: quantidade × preço da faixa (centavos). */
export const photosCents = (count: number, e: Priced) => count * unitCents(count, e);

/** Próxima faixa ainda não alcançada (para o "falta 1 foto para pagar R$ X cada"). */
export function nextTier(count: number, e: Priced) {
  const t = sorted(e.price_tiers).find((x) => x.min > count);
  return t ? { min: t.min, price: t.price, missing: t.min - count } : null;
}

/** Faixa aplicada agora (null = preço avulso). */
export function currentTier(count: number, e: Priced) {
  let cur: PriceTier | null = null;
  for (const t of sorted(e.price_tiers)) if (count >= t.min) cur = t;
  return cur;
}

const brl = (reais: number) => `R$ ${reais.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** "3+ fotos: R$ 9,90 cada · 5+ fotos: R$ 8,90 cada" ('' sem faixas). */
export const tiersText = (e: Priced) => sorted(e.price_tiers).map((t) => `${t.min}+ fotos: ${brl(t.price)} cada`).join(' · ');

type Result<T> = { ok: true; value: T } | { ok: false; error: string };
/** "9,90", "9.90", 9.9 ou "1.234,50" → número. */
const toNum = (v: unknown) => {
  if (typeof v === 'number') return v;
  const s = String(v ?? '').trim();
  return Number(s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s);
};

/** Valida as faixas vindas do painel. Linhas totalmente vazias são ignoradas. */
export function parseTiers(input: unknown, priceSingle: number): Result<PriceTier[]> {
  if (input === undefined || input === null || input === '') return { ok: true, value: [] };
  if (!Array.isArray(input)) return { ok: false, error: 'Faixas de desconto inválidas.' };
  const rows = input
    .map((r) => (r && typeof r === 'object' ? (r as Record<string, unknown>) : {}))
    .filter((r) => String(r.min ?? '').trim() !== '' || String(r.price ?? '').trim() !== '');
  if (rows.length > MAX_TIERS) return { ok: false, error: `Use no máximo ${MAX_TIERS} faixas de desconto.` };
  const tiers: PriceTier[] = [];
  for (const r of rows) {
    const min = toNum(r.min);
    const price = Math.round(toNum(r.price) * 100) / 100;
    if (!Number.isInteger(min) || min < 2 || min > 500) return { ok: false, error: 'Na faixa de desconto, "a partir de" precisa ser um número de 2 a 500 fotos.' };
    if (!Number.isFinite(price) || price < 0.5) return { ok: false, error: `Informe o preço por foto da faixa a partir de ${min} fotos.` };
    tiers.push({ min, price });
  }
  tiers.sort((a, b) => a.min - b.min);
  let prev = { min: 1, price: priceSingle };
  for (const t of tiers) {
    if (t.min === prev.min) return { ok: false, error: `Há duas faixas a partir de ${t.min} fotos.` };
    if (cents(t.price) >= cents(prev.price))
      return { ok: false, error: `A partir de ${t.min} fotos o preço precisa ser menor que ${brl(prev.price)} (${prev.min === 1 ? 'foto avulsa' : `faixa de ${prev.min}+`}).` };
    // O total não pode cair ao entrar na faixa (ex.: 3 × 5,00 < 2 × 12,90).
    const before = (t.min - 1) * cents(prev.price);
    if (t.min * cents(t.price) < before) {
      const minOk = Math.ceil(before / t.min) / 100;
      return {
        ok: false,
        error: `Com ${t.min} fotos a ${brl(t.price)} o total (${brl((t.min * cents(t.price)) / 100)}) fica menor que com ${t.min - 1} (${brl(before / 100)}). Use pelo menos ${brl(minOk)} por foto nessa faixa.`,
      };
    }
    prev = t;
  }
  return { ok: true, value: tiers };
}

/** Lê o que está guardado no banco (JSON), tolerando valor vazio ou quebrado. */
export function loadTiers(raw: unknown): PriceTier[] {
  if (Array.isArray(raw)) return raw as PriceTier[];
  try {
    const v = JSON.parse(String(raw ?? '[]')) as unknown;
    return Array.isArray(v) ? v.filter((t): t is PriceTier => !!t && Number.isInteger(t.min) && typeof t.price === 'number') : [];
  } catch {
    return [];
  }
}
