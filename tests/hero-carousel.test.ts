import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultCarousel, effectiveCarousel, fillColumn, itemLabel, itemRatio, parseCarousel } from '../src/lib/hero-carousel.ts';

const files = ['esportes/a.jpg', 'ensaios/b.jpg', 'eventos-sociais/c.jpg', 'esportes/d.jpg', 'artes-marciais/e.jpg'];

test('padrão: fotos em rodízio nas 3 colunas, sentidos e velocidades sugeridos', () => {
  const c = defaultCarousel(files);
  assert.deepEqual(c.columns.map((x) => x.items.map((i) => i.file)), [['esportes/a.jpg', 'esportes/d.jpg'], ['ensaios/b.jpg', 'artes-marciais/e.jpg'], ['eventos-sociais/c.jpg']]);
  assert.deepEqual(c.columns.map((x) => x.direction), ['up', 'down', 'up']);
  assert.deepEqual(c.columns.map((x) => x.duration), [35, 45, 40]);
  assert.ok(c.enabled && c.showLabels);
});

test('configuração salva: foto removida do portfólio some; coluna vazia recebe fotos', () => {
  const saved = { columns: [{ items: [{ file: 'esportes/sumiu.jpg' }] }, { direction: 'down', items: [{ file: 'ensaios/b.jpg', label: '  Ensaio  feminino ' }] }, {}] };
  const c = effectiveCarousel(saved, files);
  assert.ok(c.columns[0].items.length > 0 && !c.columns[0].items.some((i) => i.file === 'esportes/sumiu.jpg'));
  assert.equal(c.columns[1].items[0]!.label, 'Ensaio feminino');
  assert.equal(itemLabel(c.columns[1].items[0]!), 'Ensaio feminino');
  assert.equal(itemLabel({ file: 'artes-marciais/e.jpg', label: '' }), 'Artes marciais');
  assert.equal(parseCarousel('lixo', new Set(files)), null);
  assert.deepEqual(effectiveCarousel(undefined, files), defaultCarousel(files));
});

test('formatos e proporções (masonry com alturas variadas)', () => {
  assert.equal(itemRatio('auto', 1152, 1728), 1.5);
  assert.equal(itemRatio('auto', 2000, 1000), 0.7); // limitado
  assert.equal(itemRatio('quadrada', 1152, 1728), 1);
  assert.equal(itemRatio('larga', 1, 1), 0.75);
  assert.equal(itemRatio('auto', 0, 0), 1.25);
});

test('loop sem vazio: repete ciclos completos até cobrir a altura', () => {
  const list = fillColumn(['a', 'b'], () => 1.25, 7);
  assert.ok(list.length * 1.25 >= 7);
  assert.equal(list.length % 2, 0); // ciclos completos: a ordem não quebra
  assert.deepEqual(list.slice(0, 4), ['a', 'b', 'a', 'b']);
  assert.deepEqual(fillColumn([], () => 1), []);
  assert.equal(fillColumn(['x', 'y', 'z', 'w', 'v', 'u'], () => 1.5, 7).length, 6); // já cobre: não repete
});
