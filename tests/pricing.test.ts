import { test } from 'node:test';
import assert from 'node:assert/strict';
import { currentTier, loadTiers, nextTier, parseTiers, photosCents, tiersText, unitCents } from '../src/lib/pricing.ts';
import { parseEvent, selectionPrice, orderMessage } from '../src/lib/events.ts';
import { cartSummary, packOffer, allMineOffer } from '../src/lib/gallery.ts';
import { priceWithCoupon, type Coupon } from '../src/lib/coupons.ts';

const tiers = [{ min: 3, price: 9.9 }, { min: 5, price: 8.9 }];
const e = { price_single: 12.9, price_pack: 0, price_tiers: tiers };

test('preço por foto cai nas faixas e vale para todas as fotos do carrinho', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 9].map((n) => unitCents(n, e)), [1290, 1290, 990, 990, 890, 890]);
  assert.deepEqual([1, 2, 3, 5].map((n) => photosCents(n, e)), [1290, 2580, 2970, 4450]);
  // Total nunca cai ao adicionar uma foto.
  for (let n = 1; n < 40; n++) assert.ok(photosCents(n + 1, e) >= photosCents(n, e), `n=${n}`);
  assert.deepEqual(nextTier(2, e), { min: 3, price: 9.9, missing: 1 });
  assert.deepEqual(nextTier(4, e), { min: 5, price: 8.9, missing: 1 });
  assert.equal(nextTier(5, e), null);
  assert.equal(currentTier(4, e)?.min, 3);
  assert.equal(currentTier(2, e), null);
  assert.equal(tiersText(e), '3+ fotos: R$ 9,90 cada · 5+ fotos: R$ 8,90 cada');
  assert.equal(unitCents(10, { price_single: 12.9, price_pack: 0 }), 1290); // sem faixas
});

test('cadastro das faixas: ordem, preço menor a cada faixa e total que não cai', () => {
  const ok = parseTiers([{ min: '5', price: '8,90' }, { min: 3, price: '9.90' }, { min: '', price: '' }], 12.9);
  assert.deepEqual(ok, { ok: true, value: tiers });
  assert.deepEqual(parseTiers(undefined, 12.9), { ok: true, value: [] });
  const err = (v: unknown) => { const r = parseTiers(v, 12.9); return r.ok ? '' : r.error; };
  assert.match(err([{ min: 1, price: 5 }]), /2 a 500/);
  assert.match(err([{ min: 3, price: '' }]), /preço por foto/);
  assert.match(err([{ min: 3, price: 13 }]), /menor que R\$ 12,90/);
  assert.match(err([{ min: 3, price: 9.9 }, { min: 5, price: 9.9 }]), /menor que R\$ 9,90/);
  assert.match(err([{ min: 3, price: 9.9 }, { min: 3, price: 8 }]), /duas faixas/);
  // 3 × 5,00 = 15,00 < 2 × 12,90 = 25,80 → recusa e sugere o mínimo (8,60).
  assert.match(err([{ min: 3, price: 5 }]), /pelo menos R\$ 8,60/);
  assert.match(err([1, 2, 3, 4, 5].map((i) => ({ min: i + 1, price: 12 - i }))), /no máximo 4/);
  assert.deepEqual(loadTiers('[{"min":3,"price":9.9}]'), [{ min: 3, price: 9.9 }]);
  assert.deepEqual(loadTiers('quebrado'), []);
});

test('evento: faixas validadas junto com os outros dados', () => {
  const base = { name: 'Corrida', date: '2026-12-01', price_single: '12,90' };
  const r = parseEvent({ ...base, price_tiers: [{ min: 3, price: '9,90' }] });
  assert.ok(r.ok && r.value.price_tiers.length === 1);
  const bad = parseEvent({ ...base, price_tiers: [{ min: 3, price: '20' }] });
  assert.equal(bad.ok, false);
  const none = parseEvent(base);
  assert.ok(none.ok && none.value.price_tiers.length === 0);
});

test('com pacote: paga o menor; economia, faixa e próxima faixa no carrinho', () => {
  const ev = { price_single: 12.9, price_pack: 59.9, price_tiers: tiers };
  const s3 = selectionPrice(3, ev);
  assert.deepEqual([s3.total, s3.usePack, s3.tiered, s3.unit], [29.7, false, true, 9.9]);
  const s7 = selectionPrice(7, ev); // 7 × 8,90 = 62,30 > 59,90
  assert.deepEqual([s7.total, s7.usePack, s7.tiered], [59.9, true, false]);
  const c2 = cartSummary(2, ev);
  assert.deepEqual(c2.next, { min: 3, price: 9.9, missing: 1 });
  const c4 = cartSummary(4, ev);
  assert.equal(c4.savings, 12); // 4 × 12,90 − 4 × 9,90
  assert.deepEqual(c4.next, { min: 5, price: 8.9, missing: 1 });
  // Próxima faixa não aparece quando o pacote já cobre (pacote 40 ≤ 5 × 8,90).
  assert.equal(cartSummary(4, { ...ev, price_pack: 40 }).next, null);
  assert.equal(packOffer(ev, 20).worthFrom, 7);
  assert.equal(allMineOffer(4, 0, ev)!.tiered, true);
  assert.match(orderMessage({ name: 'X', date: '2026-12-01', ...ev }, [1, 2, 3], 'https://x'), /R\$\s?29,70 \(R\$\s?9,90 cada\)/);
});

test('cupom de fotos avulsas vale sobre o preço já com a faixa', () => {
  const c: Coupon = {
    id: 'cp', code: 'X', kind: 'percent', value: 1000, max_uses: 0, per_customer: 0, starts_at: '', ends_at: '', scope: 'all', event_ids: [],
    min_cents: 0, applies: 'single', stackable: false, active: true, created_at: '', updated_at: '',
  };
  const r = priceWithCoupon(3, 12.9, 0, c, tiers); // 29,70 − 10%
  assert.deepEqual([r.singlesCents, r.discountCents, r.totalCents], [2970, 297, 2673]);
  assert.equal(priceWithCoupon(3, 12.9, 0, c).totalCents, 3483); // sem faixas: 38,70 − 10%
});
