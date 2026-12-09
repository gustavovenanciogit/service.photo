import { test } from 'node:test';
import assert from 'node:assert/strict';
import { externalState, isExternalId, parseExternal, platformLabel, safeHttps } from '../src/lib/external-events.ts';
import { parseCartao, defaultCartao } from '../src/lib/cartao.ts';

test('cadastro: valida nome, data, link https e horário de Manaus', () => {
  const r = parseExternal({ name: ' Corrida Manaus Run ', date: '2026-12-13', platform: 'fotto', url: 'https://www.fotto.com.br/evento/123', publish_at: '2026-12-14T18:00', listed: true });
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.value.slug, 'corrida-manaus-run-13-12');
    assert.equal(r.value.publish_at, '2026-12-14T22:00:00.000Z');
    assert.equal(r.value.platform, 'fotto');
    assert.equal(r.value.listed, true);
  }
  const err = (o: object) => { const x = parseExternal({ name: 'X', date: '2026-12-13', ...o }); return x.ok ? '' : x.error; };
  assert.match(err({ url: 'http://inseguro.com' }), /https/);
  assert.match(err({ url: 'javascript:alert(1)' }), /https/);
  assert.match(err({ publish_at: '14/12/2026' }), /Horário/);
  assert.equal(parseExternal({ name: '', date: '2026-12-13' }).ok, false);
  assert.equal(parseExternal({ name: 'X', date: '13/12/2026' }).ok, false);
  const other = parseExternal({ name: 'X', date: '2026-12-13', platform: 'outra', platform_name: 'Foco Radical' });
  assert.ok(other.ok && platformLabel(other.value) === 'Foco Radical');
  assert.ok(parseExternal({ name: 'X', date: '2026-12-13', platform: 'xyz' }).ok); // vira "outra"
  assert.equal(safeHttps(''), '');
});

test('link só liberado com link cadastrado e no horário', () => {
  const now = Date.parse('2026-12-14T21:59:00Z');
  assert.equal(externalState({ url: '', publish_at: '' }, now), 'preparando');
  assert.equal(externalState({ url: 'https://x.com/a', publish_at: '' }, now), 'disponivel');
  assert.equal(externalState({ url: 'https://x.com/a', publish_at: '2026-12-14T22:00:00.000Z' }, now), 'preparando');
  assert.equal(externalState({ url: 'https://x.com/a', publish_at: '2026-12-14T22:00:00.000Z' }, now + 60_000), 'disponivel');
  assert.equal(platformLabel({ platform: 'banlek', platform_name: '' }), 'Banlek');
});

test('cartão aceita evento de outra plataforma como destaque', () => {
  assert.ok(isExternalId('ext_abc123'));
  assert.ok(!isExternalId('evt_abc123'));
  assert.ok(parseCartao({ featured: { active: true, event_id: 'ext_abc123' } }, defaultCartao()).ok);
  assert.equal(parseCartao({ featured: { active: true, event_id: 'foo_abc123' } }, defaultCartao()).ok, false);
});

test('nome não pode ser um link; endereço da página pode ser escolhido', async () => {
  const { looksLikeUrl } = await import('../src/lib/external-events.ts');
  for (const u of ['https://www.fotto.com.br/inauguracao-arena-jungle/e/504639', 'www.fotto.com.br/x', 'fotto.com.br/evento/1']) assert.ok(looksLikeUrl(u), u);
  for (const n of ['Inauguração Arena Jungle', 'Corrida 10 km', 'Arena 3.0']) assert.ok(!looksLikeUrl(n), n);
  const bad = parseExternal({ name: 'https://www.fotto.com.br/inauguracao-arena-jungle/e/504639', date: '2026-12-05' });
  assert.ok(!bad.ok && /nome do evento/.test(bad.error));
  const ok = parseExternal({ name: 'Inauguração Arena Jungle', date: '2026-12-05', slug: 'Arena Jungle' });
  assert.ok(ok.ok && ok.value.slug === 'arena-jungle');
  const auto = parseExternal({ name: 'Inauguração Arena Jungle', date: '2026-12-05' });
  assert.ok(auto.ok && auto.value.slug === 'inauguracao-arena-jungle-05-12');
});
