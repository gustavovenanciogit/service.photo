/**
 * EVENTOS EM OUTRAS PLATAFORMAS (Fotto, Banlek…) — servidor
 * ------------------------------------------------------------------
 * Painel (exige login):
 *   GET    /api/cartao/external        → lista
 *   POST   /api/cartao/external        → cadastra
 *   PUT    /api/cartao/external/:id    → edita
 *   DELETE /api/cartao/external/:id    → exclui (e apaga pedidos de aviso por e-mail dele)
 * O link da outra plataforma só sai para o público a partir de "liberar o link em" (publicView).
 */
import { externalState, isExternalId, parseExternal, platformLabel, type ExternalEvent, type ExternalInput } from '../src/lib/external-events.ts';
import { newId } from '../src/lib/crm.ts';

type Json = (data: unknown, status?: number, headers?: Record<string, string>) => Response;
type Row = Omit<ExternalEvent, 'listed'> & { listed: number };
const toExt = (r: Row | null): ExternalEvent | null => (r ? { ...r, listed: !!r.listed, platform: r.platform as ExternalEvent['platform'] } : null);

export const getExternal = async (db: D1Database, id: string) =>
  isExternalId(id) ? toExt(await db.prepare('SELECT * FROM external_events WHERE id = ?').bind(id).first<Row>()) : null;
export const getExternalBySlug = async (db: D1Database, slug: string) =>
  toExt(await db.prepare('SELECT * FROM external_events WHERE slug = ?').bind(slug).first<Row>());
export const listExternal = async (db: D1Database) =>
  (await db.prepare('SELECT * FROM external_events ORDER BY date DESC, created_at DESC LIMIT 200').all<Row>()).results.map((r) => toExt(r)!);

/** O endereço /eventos/<endereço> é um só para os dois tipos: não pode repetir o de um evento da Venart. */
async function slugTaken(db: D1Database, slug: string, exceptId = '') {
  const a = await db.prepare('SELECT 1 FROM events WHERE slug = ?').bind(slug).first();
  const b = await db.prepare('SELECT 1 FROM external_events WHERE slug = ? AND id != ?').bind(slug, exceptId).first();
  return !!(a || b);
}

/** O que o público pode ver (o link só depois de liberado). */
export function publicView(e: ExternalEvent, now = Date.now()) {
  const state = externalState(e, now);
  return {
    slug: e.slug, name: e.name, date: e.date, location: e.location, state,
    forecast: state === 'preparando' ? e.publish_at : '',
    platform: platformLabel(e),
    url: state === 'disponivel' ? e.url : '',
  };
}

export async function externalAdminApi(req: Request, db: D1Database, path: string, json: Json, readJson: (r: Request) => Promise<unknown>) {
  if (path === '/api/cartao/external') {
    if (req.method === 'GET') return json(await listExternal(db));
    if (req.method === 'POST') {
      const r = parseExternal(await readJson(req));
      if (!r.ok) return json({ error: r.error }, 400);
      if (await slugTaken(db, r.value.slug)) return json({ error: 'Este endereço já é usado por outro evento. Mude o nome ou o endereço.' }, 409);
      const id = newId('ext');
      await save(db, id, r.value, true);
      return json(await getExternal(db, id), 201);
    }
  }
  const m = /^\/api\/cartao\/external\/(ext_[a-z0-9]{6,30})$/.exec(path);
  if (m) {
    const id = m[1]!;
    if (!(await getExternal(db, id))) return json({ error: 'Evento não encontrado.' }, 404);
    if (req.method === 'PUT') {
      const r = parseExternal(await readJson(req));
      if (!r.ok) return json({ error: r.error }, 400);
      if (await slugTaken(db, r.value.slug, id)) return json({ error: 'Este endereço já é usado por outro evento.' }, 409);
      await save(db, id, r.value, false);
      return json(await getExternal(db, id));
    }
    if (req.method === 'DELETE') {
      await db.batch([db.prepare('DELETE FROM notify_requests WHERE event_id = ?').bind(id), db.prepare('DELETE FROM external_events WHERE id = ?').bind(id)]);
      return json({ ok: true });
    }
  }
  return null;
}

async function save(db: D1Database, id: string, e: ExternalInput, create: boolean) {
  const t = new Date().toISOString();
  const v = [e.slug, e.name, e.date, e.location, e.platform, e.platform_name, e.url, e.publish_at, e.listed ? 1 : 0, t];
  if (create)
    await db
      .prepare('INSERT INTO external_events (slug, name, date, location, platform, platform_name, url, publish_at, listed, updated_at, id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
      .bind(...v, id, t)
      .run();
  else
    await db
      .prepare('UPDATE external_events SET slug=?, name=?, date=?, location=?, platform=?, platform_name=?, url=?, publish_at=?, listed=?, updated_at=? WHERE id=?')
      .bind(...v, id)
      .run();
}
