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
import { externalCoverUrl, externalState, isExternalId, parseExternal, platformLabel, type ExternalEvent, type ExternalInput } from '../src/lib/external-events.ts';
import { imageKind } from '../src/lib/site-content.ts';
import { jpegSize } from '../src/lib/jpeg.ts';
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
    cover: externalCoverUrl(e),
  };
}

const coverKey = (id: string) => `external/${id}/cover.jpg`;

/** /f/x/:id/cover.jpg — capa pública (o evento externo é sempre público). */
export async function serveExternalCover(db: D1Database, bucket: R2Bucket | undefined, path: string) {
  const m = /^\/f\/x\/(ext_[a-z0-9]{6,30})\/cover\.jpg$/.exec(path);
  if (!m || !bucket) return null;
  const e = await getExternal(db, m[1]!);
  const obj = e?.cover ? await bucket.get(coverKey(e.id)) : null;
  if (!obj) return new Response('Não encontrado', { status: 404 });
  return new Response(obj.body, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' } });
}

export async function externalAdminApi(req: Request, db: D1Database, path: string, json: Json, readJson: (r: Request) => Promise<unknown>, bucket?: R2Bucket) {
  // Capa: PUT (JPG até 3 MB / 2400 px) e DELETE.
  const cov = /^\/api\/cartao\/external\/(ext_[a-z0-9]{6,30})\/cover$/.exec(path);
  if (cov) {
    const e = await getExternal(db, cov[1]!);
    if (!e) return json({ error: 'Evento não encontrado.' }, 404);
    if (!bucket) return json({ error: 'Armazenamento (R2) não configurado.' }, 503);
    const t = new Date().toISOString();
    if (req.method === 'PUT') {
      const bytes = new Uint8Array(await req.arrayBuffer());
      if (!bytes.length || bytes.length > 3_000_000) return json({ error: 'Capa vazia ou grande demais (máx. 3 MB).' }, 413);
      const dims = imageKind(bytes) === 'jpg' ? jpegSize(bytes) : null;
      if (!dims) return json({ error: 'Envie a capa em JPG.' }, 415);
      if (Math.max(dims.width, dims.height) > 2400) return json({ error: 'Capa grande demais (máx. 2400 px).' }, 422);
      await bucket.put(coverKey(e.id), bytes, { httpMetadata: { contentType: 'image/jpeg' } });
      await db.prepare('UPDATE external_events SET cover = ?, updated_at = ? WHERE id = ?').bind(t, t, e.id).run();
      return json(await getExternal(db, e.id));
    }
    if (req.method === 'DELETE') {
      await bucket.delete(coverKey(e.id));
      await db.prepare("UPDATE external_events SET cover = '', updated_at = ? WHERE id = ?").bind(t, e.id).run();
      return json(await getExternal(db, e.id));
    }
    return json({ error: 'Não encontrado.' }, 404);
  }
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
      await bucket?.delete(coverKey(id));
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
