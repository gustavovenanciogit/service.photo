/**
 * SERVIDOR (Cloudflare Worker)
 * ------------------------------------------------------------------
 * - Site público: servido direto da pasta dist/ (não passa por aqui).
 * - /painel/*  → área do profissional, exige login (exceto a tela de login).
 * - /api/*     → dados do painel (clientes e propostas), exige login.
 * - /proposta/nova → antigo endereço do gerador, redireciona para o painel.
 *
 * Senha: segredo ADMIN_PASSWORD (Cloudflare → Workers & Pages → venart → Settings → Variables and Secrets).
 */
import { LEAD_STATUSES, parseClient, parseJob, parseLead, parseProposal, PROPOSAL_STATUSES, newId } from '../src/lib/crm.ts';
import { applyOutreach, type OutreachAction } from '../src/lib/outreach.ts';
import {
  clearCookie, clearFailures, createSession, isLoggedIn, passwordMatches,
  registerFailure, sessionCookie, tooManyAttempts, type AuthEnv,
} from './auth.ts';
import * as db from './db.ts';
import { commitChanges, deployStatus, GitHubError, listFiles, readFile, type FileChange, type GitHubEnv } from './github.ts';
import { settingsApi } from './settings.ts';
import { facesApi, publicFaceSearch } from './faces.ts';
import { store } from '../src/config/store.ts';
import { couponCheckApi, couponsAdminApi } from './coupons.ts';
import { publicState } from '../src/lib/events.ts';
import { externalAdminApi, serveExternalCover } from './external.ts';
import { cleanupNotices, noticesAdminApi, notifyCancel, notifySignup, processNotices } from './notify.ts';
import { cartaoAdminApi, cartaoPublicApi, eventoPublicApi, eventosListApi, serveEventoPage } from './cartao.ts';
import { eventsApi, faceSearchEvent, getBySlug, publicEventApi, purgeExpired, serveEventPage, servePhoto } from './events.ts';
import { createOrder, MpError, orderStatus, payOrder, ordersAdminApi, serveDownload, serveOrderPage, webhook, type OrdersEnv } from './orders.ts';
import { applyPricingEdits, imageKind, MAX_PHOTO_BYTES, PHOTO_PATH, validatePortfolio } from '../src/lib/site-content.ts';

interface Env extends AuthEnv, GitHubEnv, OrdersEnv {
  ASSETS: Fetcher;
}

const MAX_BODY = 200_000;
/** Tarefa dos avisos por e-mail (wrangler.jsonc → triggers.crons). */
const NOTICE_CRON = '*/10 * * * *';

const sha256Hex = async (s: string) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');

const securityHeaders = {
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
};

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...securityHeaders, ...headers } });

const withHeaders = (res: Response) => {
  const r = new Response(res.body, res);
  Object.entries(securityHeaders).forEach(([k, v]) => r.headers.set(k, v));
  return r;
};

async function readJson(req: Request, max = MAX_BODY): Promise<unknown> {
  const len = Number(req.headers.get('Content-Length') ?? 0);
  if (len > max) throw new HttpError(413, 'Conteúdo grande demais.');
  const text = await req.text();
  if (text.length > max) throw new HttpError(413, 'Conteúdo grande demais.');
  try {
    return JSON.parse(text || '{}');
  } catch {
    throw new HttpError(400, 'JSON inválido.');
  }
}

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

// ───────── API ─────────

async function api(req: Request, env: Env, url: URL): Promise<Response> {
  const method = req.method;
  const path = url.pathname.replace(/\/+$/, '');

  // Aviso de pagamento do Mercado Pago (vem do servidor deles, sem Origin; conferido por assinatura + consulta).
  if (path === '/api/webhooks/mercadopago' && method === 'POST') {
    await db.ensureSchema(env.DB);
    return webhook(req, env, url, json);
  }

  // Proteção contra requisições de outros sites (além do cookie SameSite=Strict).
  if (method !== 'GET' && method !== 'HEAD') {
    const origin = req.headers.get('Origin');
    if (origin !== url.origin) return json({ error: 'Origem não permitida.' }, 403);
  }

  // ── Público: a data está ocupada? (só sim/não, sem detalhes) ──
  if (path === '/api/availability' && method === 'GET') {
    const date = url.searchParams.get('date') ?? '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({ error: 'Data inválida.' }, 400);
    await db.ensureSchema(env.DB);
    return new Response(JSON.stringify({ busy: await db.isDateBusy(env.DB, date) }), {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=60' },
    });
  }

  // ── Público: pedido enviado pelo site (formulário/simulador) ──
  if (path === '/api/leads' && method === 'POST') {
    await db.ensureSchema(env.DB);
    const body = (await readJson(req)) as Record<string, unknown>;
    // Campo-armadilha: invisível para pessoas, robôs costumam preencher.
    if (typeof body.website === 'string' && body.website.trim()) return json({ ok: true });
    const ip = req.headers.get('CF-Connecting-IP') ?? 'local';
    const ipHash = await sha256Hex(`venart-leads:${ip}`);
    if (!(await db.allowLead(env.DB, ipHash))) return json({ error: 'Muitos pedidos seguidos. Tente mais tarde.' }, 429);
    const parsed = parseLead(body);
    if (!parsed.ok) return json({ error: parsed.error }, 400);
    await db.insertLead(env.DB, newId('ped'), parsed.value);
    return json({ ok: true }, 201);
  }

  // ── Público: Cartão Digital e página permanente dos eventos ──
  if (path === '/api/public/cartao' && method === 'GET') {
    await db.ensureSchema(env.DB);
    return cartaoPublicApi(env, json);
  }
  if (path === '/api/public/eventos' && method === 'GET') {
    await db.ensureSchema(env.DB);
    return eventosListApi(env, json);
  }
  const avise = /^\/api\/public\/eventos\/([a-z0-9-]{1,60})\/avise$/.exec(path);
  if (avise && method === 'POST') {
    await db.ensureSchema(env.DB);
    const ip = req.headers.get('CF-Connecting-IP') ?? 'local';
    const ipHash = await sha256Hex(`venart-avise:${ip}`);
    return notifySignup(env, avise[1]!, (await readJson(req)) as Record<string, unknown> | null, () => db.allowLead(env.DB, ipHash, 10), json);
  }
  if (path === '/api/public/avise/cancelar' && method === 'POST') {
    await db.ensureSchema(env.DB);
    return notifyCancel(env, (await readJson(req)) as Record<string, unknown> | null, json);
  }
  const pubEvento = /^\/api\/public\/eventos\/([a-z0-9-]{1,60})$/.exec(path);
  if (pubEvento && method === 'GET') {
    await db.ensureSchema(env.DB);
    return eventoPublicApi(env, pubEvento[1]!, await isLoggedIn(req, env), json);
  }

  // ── Público: galeria de um evento ──
  const pubEvent = /^\/api\/public\/events\/([a-z0-9-]{1,60})$/.exec(path);
  if (pubEvent && method === 'GET') {
    await db.ensureSchema(env.DB);
    return publicEventApi(env, pubEvent[1]!, url, await isLoggedIn(req, env), json);
  }

  // ── Público: busca por selfie (termo aceito antes; selfie não sai do aparelho) ──
  const faceSearch = /^\/api\/public\/events\/([a-z0-9-]{1,60})\/faces$/.exec(path);
  if (faceSearch && method === 'POST') {
    await db.ensureSchema(env.DB);
    const ip = req.headers.get('CF-Connecting-IP') ?? 'local';
    if (!(await db.allowLead(env.DB, await sha256Hex(`venart-faces:${ip}`), 20))) return json({ error: 'Muitas buscas seguidas. Aguarde alguns minutos.' }, 429);
    const ev = await faceSearchEvent(env, faceSearch[1]!, await isLoggedIn(req, env));
    if (!ev) return json({ error: 'Evento não encontrado.' }, 404);
    return publicFaceSearch(env, ev, await readJson(req, 10_000), json);
  }

  // ── Público: prévia do cupom na galeria (limite de tentativas por IP contra adivinhação de códigos) ──
  const couponCheck = /^\/api\/public\/events\/([a-z0-9-]{1,60})\/coupon$/.exec(path);
  if (couponCheck && method === 'POST') {
    await db.ensureSchema(env.DB);
    const ip = req.headers.get('CF-Connecting-IP') ?? 'local';
    if (!(await db.allowLead(env.DB, await sha256Hex(`venart-coupon:${ip}`), 30))) return json({ error: 'Muitas tentativas de cupom. Aguarde alguns minutos.' }, 429);
    const ev = await getBySlug(env.DB, couponCheck[1]!);
    if (!ev || publicState(ev) !== 'aberto') return json({ error: 'A venda deste evento não está aberta.' }, 409);
    return couponCheckApi(env.DB, ev, await readJson(req, 5_000), json);
  }

  // ── Público: compra de fotos ──
  if (path === '/api/public/orders' && method === 'POST') {
    await db.ensureSchema(env.DB);
    const ip = req.headers.get('CF-Connecting-IP') ?? 'local';
    if (!(await db.allowLead(env.DB, await sha256Hex(`venart-orders:${ip}`), 10))) return json({ error: 'Muitos pedidos seguidos. Tente mais tarde.' }, 429);
    return createOrder(req, env, url, await readJson(req), json);
  }
  const payMatch = /^\/api\/public\/orders\/([A-Za-z0-9_-]{1,64})\/(pix|card|checkout)$/.exec(path);
  if (payMatch && method === 'POST') {
    await db.ensureSchema(env.DB);
    const ip = req.headers.get('CF-Connecting-IP') ?? 'local';
    if (!(await db.allowLead(env.DB, await sha256Hex(`venart-pay:${ip}`), 30))) return json({ error: 'Muitas tentativas seguidas. Aguarde alguns minutos.' }, 429);
    return payOrder(req, env, url, payMatch[1]!, payMatch[2]!, await readJson(req), json);
  }
  const pubOrder = /^\/api\/public\/orders\/([A-Za-z0-9_-]{1,64})$/.exec(path);
  if (pubOrder && method === 'GET') {
    await db.ensureSchema(env.DB);
    return orderStatus(env, pubOrder[1]!, url, json);
  }

  if (!env.ADMIN_PASSWORD) return json({ error: 'Painel ainda não configurado: defina o segredo ADMIN_PASSWORD na Cloudflare.' }, 503);
  await db.ensureSchema(env.DB);

  if (path === '/api/login' && method === 'POST') {
    const ip = req.headers.get('CF-Connecting-IP') ?? 'local';
    if (await tooManyAttempts(env.DB, ip)) return json({ error: 'Muitas tentativas. Aguarde 15 minutos.' }, 429);
    const body = (await readJson(req)) as { password?: unknown };
    const password = typeof body.password === 'string' ? body.password : '';
    if (!password || !(await passwordMatches(password, env.ADMIN_PASSWORD))) {
      await registerFailure(env.DB, ip);
      await new Promise((r) => setTimeout(r, 600)); // desacelera tentativas
      return json({ error: 'Senha incorreta.' }, 401);
    }
    await clearFailures(env.DB, ip);
    const { token, maxAge } = await createSession(env.ADMIN_PASSWORD);
    return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(token, maxAge) });
  }

  if (path === '/api/logout' && method === 'POST') return json({ ok: true }, 200, { 'Set-Cookie': clearCookie() });

  if (!(await isLoggedIn(req, env))) return json({ error: 'Faça login novamente.' }, 401);

  if (path === '/api/session') return json({ ok: true });

  // Clientes
  if (path === '/api/clients') {
    if (method === 'GET') return json(await db.listClients(env.DB));
    if (method === 'POST') {
      const parsed = parseClient(await readJson(req));
      if (!parsed.ok) return json({ error: parsed.error }, 400);
      return json(await db.insertClient(env.DB, newId('cli'), parsed.value), 201);
    }
  }
  // Importar vários de uma vez (lista sugerida), sem duplicar por @ ou nome.
  if (path === '/api/clients/import' && method === 'POST') {
    const body = (await readJson(req)) as { clients?: unknown };
    if (!Array.isArray(body.clients) || body.clients.length > 200) return json({ error: 'Lista inválida.' }, 400);
    const existing = await db.listClients(env.DB);
    const key = (name: string, ig: string) => (ig ? `ig:${ig.toLowerCase()}` : `nm:${name.toLowerCase().trim()}`);
    const seen = new Set(existing.flatMap((c) => [key(c.name, ''), c.instagram ? key('', c.instagram) : '']).filter(Boolean));
    let created = 0;
    for (const raw of body.clients) {
      const parsed = parseClient({ ...(raw as object), stage: 'prospect' });
      if (!parsed.ok) continue;
      const c = parsed.value;
      if (seen.has(key(c.name, '')) || (c.instagram && seen.has(key('', c.instagram)))) continue;
      await db.insertClient(env.DB, newId('cli'), c);
      seen.add(key(c.name, ''));
      if (c.instagram) seen.add(key('', c.instagram));
      created++;
    }
    return json({ created, skipped: body.clients.length - created });
  }

  // Ação da Fila de abordagem: enviado / respondeu / pular hoje / sem interesse.
  const outreachMatch = /^\/api\/clients\/([\w-]{1,40})\/outreach$/.exec(path);
  if (outreachMatch && method === 'POST') {
    const body = (await readJson(req)) as { action?: unknown; today?: unknown };
    const action = body.action as OutreachAction;
    if (!['sent', 'replied', 'skip', 'lost'].includes(action)) return json({ error: 'Ação inválida.' }, 400);
    const c = await db.getClient(env.DB, outreachMatch[1]!);
    if (!c) return json({ error: 'Cliente não encontrado.' }, 404);
    // Usa a data do aparelho do fotógrafo (a mesma que o painel mostra), aceitando até 1 dia de diferença.
    const serverDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Manaus' }).format(new Date());
    const sent = typeof body.today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.today) ? body.today : '';
    const today = sent && Math.abs(Date.parse(sent) - Date.parse(serverDay)) <= 86_400_000 ? sent : serverDay;
    return json(await db.setOutreach(env.DB, c.id, applyOutreach(c, action, today)));
  }

  const clientMatch = /^\/api\/clients\/([\w-]{1,40})$/.exec(path);
  if (clientMatch) {
    const id = clientMatch[1]!;
    if (method === 'PUT') {
      const parsed = parseClient(await readJson(req));
      if (!parsed.ok) return json({ error: parsed.error }, 400);
      const c = await db.updateClient(env.DB, id, parsed.value);
      return c ? json(c) : json({ error: 'Cliente não encontrado.' }, 404);
    }
    if (method === 'DELETE') return (await db.deleteClient(env.DB, id)) ? json({ ok: true }) : json({ error: 'Cliente não encontrado.' }, 404);
  }

  // Pedidos do site (painel)
  // Agenda de trabalhos
  if (path === '/api/jobs') {
    if (method === 'GET') return json(await db.listJobs(env.DB));
    if (method === 'POST') {
      const parsed = parseJob(await readJson(req));
      if (!parsed.ok) return json({ error: parsed.error }, 400);
      return json(await db.insertJob(env.DB, newId('job'), parsed.value), 201);
    }
  }
  const jobMatch = /^\/api\/jobs\/(job_[a-z0-9]{1,30})$/.exec(path);
  if (jobMatch) {
    const id = jobMatch[1]!;
    if (method === 'PUT') {
      const parsed = parseJob(await readJson(req));
      if (!parsed.ok) return json({ error: parsed.error }, 400);
      const j = await db.updateJob(env.DB, id, parsed.value);
      return j ? json(j) : json({ error: 'Trabalho não encontrado.' }, 404);
    }
    if (method === 'DELETE') return (await db.deleteJob(env.DB, id)) ? json({ ok: true }) : json({ error: 'Trabalho não encontrado.' }, 404);
  }

  if (path === '/api/leads' && method === 'GET') return json(await db.listLeads(env.DB));
  if (path === '/api/leads/count' && method === 'GET') return json({ novo: await db.countNewLeads(env.DB) });
  const leadMatch = /^\/api\/leads\/(ped_[a-z0-9]{1,30})$/.exec(path);
  if (leadMatch) {
    const id = leadMatch[1]!;
    if (method === 'PATCH') {
      const body = (await readJson(req)) as { status?: unknown };
      if (!LEAD_STATUSES.some((s) => s.id === body.status)) return json({ error: 'Status inválido.' }, 400);
      const l = await db.setLeadStatus(env.DB, id, body.status as string);
      return l ? json(l) : json({ error: 'Pedido não encontrado.' }, 404);
    }
    if (method === 'DELETE') return (await db.deleteLead(env.DB, id)) ? json({ ok: true }) : json({ error: 'Pedido não encontrado.' }, 404);
  }

  // Propostas
  if (path === '/api/proposals' && method === 'GET') return json(await db.listProposals(env.DB));
  const propMatch = /^\/api\/proposals\/(VEN-\d{6}-[A-Z0-9]{4})$/.exec(path);
  if (propMatch) {
    const id = propMatch[1]!;
    if (method === 'GET') {
      const p = await db.getProposal(env.DB, id);
      return p ? json(p) : json({ error: 'Proposta não encontrada.' }, 404);
    }
    if (method === 'PUT') {
      const parsed = parseProposal({ ...(await readJson(req) as object), id });
      if (!parsed.ok) return json({ error: parsed.error }, 400);
      return json(await db.upsertProposal(env.DB, parsed.value));
    }
    if (method === 'PATCH') {
      const body = (await readJson(req)) as Record<string, unknown>;
      const fields: { status?: string; notes?: string; client_id?: string } = {};
      if (body.status !== undefined) {
        if (!PROPOSAL_STATUSES.some((s) => s.id === body.status)) return json({ error: 'Status inválido.' }, 400);
        fields.status = body.status as string;
      }
      if (typeof body.notes === 'string') fields.notes = body.notes.slice(0, 4000);
      if (typeof body.client_id === 'string') fields.client_id = body.client_id.slice(0, 40);
      const p = await db.patchProposal(env.DB, id, fields);
      return p ? json(p) : json({ error: 'Proposta não encontrada.' }, 404);
    }
    if (method === 'DELETE') return (await db.deleteProposal(env.DB, id)) ? json({ ok: true }) : json({ error: 'Proposta não encontrada.' }, 404);
  }

  if (path.startsWith('/api/site/')) return siteApi(req, env, path, method);
  // Faturamento lançado à mão (limite do MEI)
  if (path === '/api/revenue') {
    if (method === 'GET') return json((await env.DB.prepare('SELECT * FROM revenue_entries ORDER BY month DESC, created_at DESC LIMIT 2000').all()).results);
    if (method === 'POST') {
      const b = (await readJson(req)) as { month?: unknown; amount?: unknown; description?: unknown };
      const month = typeof b.month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(b.month) ? b.month : '';
      const amount = typeof b.amount === 'number' ? Math.round(b.amount * 100) / 100 : NaN;
      if (!month) return json({ error: 'Informe o mês.' }, 400);
      if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000) return json({ error: 'Informe um valor válido.' }, 400);
      const row = { id: newId('fat'), month, amount, description: typeof b.description === 'string' ? b.description.trim().slice(0, 200) : '', created_at: new Date().toISOString() };
      await env.DB.prepare('INSERT INTO revenue_entries (id, month, amount, description, created_at) VALUES (?,?,?,?,?)').bind(row.id, row.month, row.amount, row.description, row.created_at).run();
      return json(row, 201);
    }
  }
  const revMatch = /^\/api\/revenue\/(fat_[a-z0-9]{6,30})$/.exec(path);
  if (revMatch && method === 'DELETE') {
    const r = await env.DB.prepare('DELETE FROM revenue_entries WHERE id = ?').bind(revMatch[1]!).run();
    return r.meta.changes ? json({ ok: true }) : json({ error: 'Lançamento não encontrado.' }, 404);
  }

  // Armazenamento usado no R2 (somado a partir da lista de arquivos; guardado por 30 min).
  if (path === '/api/storage' && method === 'GET') {
    const quota = store.storageQuotaGB * 1e9;
    const cached = await env.DB.prepare("SELECT value FROM settings WHERE key = 'storage_usage'").first<{ value: string }>();
    const c = cached ? (JSON.parse(cached.value) as { bytes: number; objects: number; partial: boolean; at: number }) : null;
    if (c && Date.now() - c.at < 30 * 60_000 && url.searchParams.get('refresh') !== '1') return json({ ...c, quota });
    let bytes = 0;
    let objects = 0;
    let cursor: string | undefined;
    let calls = 0;
    do {
      const page = env.PHOTOS ? await env.PHOTOS.list({ cursor, limit: 1000 }) : null;
      if (!page) break;
      for (const o of page.objects) bytes += o.size;
      objects += page.objects.length;
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor && ++calls < 40);
    const v = { bytes, objects, partial: !!cursor, at: Date.now() };
    await env.DB
      .prepare("INSERT INTO settings (key, value, updated_at) VALUES ('storage_usage', ?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?1, updated_at = ?2")
      .bind(JSON.stringify(v), new Date().toISOString())
      .run();
    return json({ ...v, quota });
  }
  // Teste de velocidade de envio (painel): recebe e descarta até 4 MB.
  if (path === '/api/upload-test' && method === 'POST') {
    if (Number(req.headers.get('Content-Length') ?? 0) > 4_000_000) return json({ error: 'Grande demais.' }, 413);
    const n = (await req.arrayBuffer()).byteLength;
    return json({ bytes: n });
  }
  if (path === '/api/coupons' || path.startsWith('/api/coupons/')) return couponsAdminApi(req, env, path, url, json, (r) => readJson(r));
  if (path === '/api/cartao/notices' || path === '/api/cartao/notify') {
    const r = await noticesAdminApi(req, env, path, json, (rq) => readJson(rq));
    if (r) return r;
  }
  if (path === '/api/cartao/external' || path.startsWith('/api/cartao/external/')) {
    const r = await externalAdminApi(req, env.DB, path, json, (rq) => readJson(rq), env.PHOTOS);
    if (r) return r;
  }
  if (path === '/api/cartao' || path.startsWith('/api/cartao/')) return cartaoAdminApi(req, env, path, json, (r) => readJson(r));
  if (path.startsWith('/api/settings/')) return settingsApi(req, env, path, json, (r) => readJson(r));
  if (path === '/api/orders' || path.startsWith('/api/orders/')) return ordersAdminApi(req, env, path, json, (r) => readJson(r));
  // Reconhecimento facial (piloto do painel)
  if (/^\/api\/(events\/evt_[a-z0-9]+\/(faces|photos\/ph_[a-z0-9]+\/faces)|faces\/)/.test(path)) {
    const r = await facesApi(req, env, path, json, (rq, max) => readJson(rq, max));
    if (r) return r;
  }
  if (path === '/api/events' || path.startsWith('/api/events/')) return eventsApi(req, env, path, json, (r) => readJson(r));

  return json({ error: 'Não encontrado.' }, 404);
}

// ───────── Edição do site (grava no GitHub) ─────────

const PRICING_PATH = 'src/data/pricing.json';
const PORTFOLIO_PATH = 'src/data/portfolio.json';
const PHOTOS_DIR = 'src/assets/portfolio/';
const MAX_UPLOADS = 10;

async function siteApi(req: Request, env: Env, path: string, method: string): Promise<Response> {
  if (path === '/api/site/status' && method === 'GET') {
    if (!env.GITHUB_TOKEN) return json({ configured: false });
    return json({ configured: true, ...(await deployStatus(env)) });
  }

  if (path === '/api/site/pricing') {
    if (method === 'GET') {
      const f = await readFile(env, PRICING_PATH);
      return json({ data: JSON.parse(f.text), sha: f.sha });
    }
    if (method === 'PUT') {
      const body = (await readJson(req)) as { sha?: unknown; edits?: unknown };
      if (typeof body.sha !== 'string') return json({ error: 'Recarregue a página e tente de novo.' }, 400);
      const current = await readFile(env, PRICING_PATH);
      if (current.sha !== body.sha) return json({ error: 'Os preços foram alterados por outro lugar. Recarregue a página.' }, 409);
      const result = applyPricingEdits(JSON.parse(current.text), body.edits);
      if (!result.ok) return json({ error: result.error }, 400);
      if (!result.value.changed.length) return json({ ok: true, changed: [] });
      const names = result.value.changed;
      const message = `Painel: atualiza preços (${names.slice(0, 4).join(', ')}${names.length > 4 ? ` e mais ${names.length - 4}` : ''})`;
      const commit = await commitChanges(env, message, [{ path: PRICING_PATH, text: `${JSON.stringify({ packages: result.value.packages }, null, 2)}\n` }], {
        path: PRICING_PATH,
        sha: body.sha,
      });
      return json({ ok: true, changed: names, commit });
    }
  }

  if (path === '/api/site/portfolio') {
    if (method === 'GET') {
      const [f, files] = await Promise.all([readFile(env, PORTFOLIO_PATH), listFiles(env, PHOTOS_DIR)]);
      return json({ data: JSON.parse(f.text), sha: f.sha, files: files.map((x) => x.slice(PHOTOS_DIR.length)).filter((x) => PHOTO_PATH.test(x)) });
    }
    if (method === 'PUT') {
      const body = (await readJson(req, 30_000_000)) as { sha?: unknown; data?: unknown; uploads?: unknown; deletes?: unknown };
      if (typeof body.sha !== 'string') return json({ error: 'Recarregue a página e tente de novo.' }, 400);
      const uploads = Array.isArray(body.uploads) ? (body.uploads as { file?: unknown; base64?: unknown }[]) : [];
      const deletes = Array.isArray(body.deletes) ? (body.deletes as unknown[]).filter((d): d is string => typeof d === 'string') : [];
      if (uploads.length > MAX_UPLOADS) return json({ error: `Envie no máximo ${MAX_UPLOADS} fotos por vez.` }, 400);

      const existing = new Set((await listFiles(env, PHOTOS_DIR)).map((x) => x.slice(PHOTOS_DIR.length)));
      const changes: FileChange[] = [];
      for (const u of uploads) {
        const file = typeof u.file === 'string' ? u.file : '';
        const base64 = typeof u.base64 === 'string' ? u.base64 : '';
        if (!PHOTO_PATH.test(file) || existing.has(file)) return json({ error: 'Nome de arquivo inválido. Tente de novo.' }, 400);
        let bytes: Uint8Array;
        try {
          bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        } catch {
          return json({ error: 'Arquivo de foto corrompido.' }, 400);
        }
        if (bytes.length > MAX_PHOTO_BYTES) return json({ error: 'Foto grande demais (máx. 8 MB).' }, 400);
        const kind = imageKind(bytes);
        const ext = file.split('.').pop()!.replace('jpeg', 'jpg');
        if (!kind || kind !== ext) return json({ error: 'Envie fotos em JPG, PNG ou WebP.' }, 400);
        changes.push({ path: PHOTOS_DIR + file, base64 });
      }
      for (const d of deletes) {
        if (!PHOTO_PATH.test(d) || !existing.has(d)) return json({ error: 'Foto para excluir não encontrada. Recarregue a página.' }, 400);
        changes.push({ path: PHOTOS_DIR + d, delete: true });
      }
      const available = new Set([...existing].filter((f) => !deletes.includes(f)));
      uploads.forEach((u) => available.add(u.file as string));
      const valid = validatePortfolio(body.data, available);
      if (!valid.ok) return json({ error: valid.error }, 400);
      changes.push({ path: PORTFOLIO_PATH, text: `${JSON.stringify(valid.value, null, 2)}\n` });

      const parts = [uploads.length && `+${uploads.length} foto(s)`, deletes.length && `−${deletes.length} foto(s)`].filter(Boolean);
      const commit = await commitChanges(env, `Painel: atualiza portfólio${parts.length ? ` (${parts.join(', ')})` : ''}`, changes, { path: PORTFOLIO_PATH, sha: body.sha });
      return json({ ok: true, commit });
    }
  }
  return json({ error: 'Não encontrado.' }, 404);
}

// ───────── Roteamento ─────────

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;

    try {
      if (path.startsWith('/api/')) return await api(req, env, url);

      // Loja de fotos: imagens com marca d'água e página do evento.
      if (path.startsWith('/f/') && (req.method === 'GET' || req.method === 'HEAD')) {
        await db.ensureSchema(env.DB);
        // Capa de evento em outra plataforma (Cartão Digital).
        const xc = path.startsWith('/f/x/') ? await serveExternalCover(env.DB, env.PHOTOS, path) : null;
        if (xc) return xc;
        return await servePhoto(env, path, await isLoggedIn(req, env), url);
      }
      if (path.startsWith('/d/') && (req.method === 'GET' || req.method === 'HEAD')) {
        await db.ensureSchema(env.DB);
        return await serveDownload(env, path);
      }
      if (/^\/pedido\/[A-Za-z0-9_-]{43}\/?$/.test(path)) return await serveOrderPage(req, env, url);
      const eventPage = /^\/e\/([^/]+)\/?$/.exec(path);
      if (eventPage) {
        await db.ensureSchema(env.DB);
        return await serveEventPage(req, env, url, eventPage[1]!.toLowerCase(), await isLoggedIn(req, env));
      }

      // Página permanente do evento (Cartão Digital). /eventos/ (lista) é a página estática.
      if (path === '/eventos/' || path === '/eventos/index.html') return await env.ASSETS.fetch(req);
      const eventoPage = /^\/eventos\/([^/]+)\/?$/.exec(path);
      if (eventoPage) {
        await db.ensureSchema(env.DB);
        return await serveEventoPage(req, env, url, eventoPage[1]!.toLowerCase(), await isLoggedIn(req, env));
      }

      // Endereço antigo do gerador.
      if (path === '/proposta/nova' || path === '/proposta/nova/') {
        return Response.redirect(`${url.origin}/painel/propostas/nova/`, 301);
      }

      if (path === '/painel' || path.startsWith('/painel/')) {
        const isLogin = /^\/painel\/login\/?$/.test(path);
        if (!isLogin && !(await isLoggedIn(req, env))) {
          const next = encodeURIComponent(path + url.search);
          return Response.redirect(`${url.origin}/painel/login/?next=${next}`, 302);
        }
        const page = withHeaders(await env.ASSETS.fetch(req));
        // Telas que processam fotos (envio e reconhecimento facial): página isolada para o
        // reconhecimento usar vários núcleos do processador (WebAssembly com threads).
        if (/^\/painel\/eventos\/editar\/?$/.test(path)) {
          page.headers.set('Cross-Origin-Opener-Policy', 'same-origin');
          page.headers.set('Cross-Origin-Embedder-Policy', 'credentialless');
        }
        return page;
      }

      return env.ASSETS.fetch(req);
    } catch (e) {
      if (e instanceof HttpError || e instanceof GitHubError || e instanceof MpError) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: 'Erro interno. Tente novamente.' }, 500);
    }
  },

  // Tarefa diária: limpeza automática dos arquivos de eventos com prazo encerrado.
  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext) {
    // A cada 10 min: avisos por e-mail que ficaram pendentes (eventos já publicados).
    if (event.cron === NOTICE_CRON) {
      ctx.waitUntil(
        (async () => {
          await db.ensureSchema(env.DB);
          await processNotices(env);
        })().catch((e) => console.error('Avisos por e-mail falharam', e)),
      );
      return;
    }
    ctx.waitUntil(
      (async () => {
        await db.ensureSchema(env.DB);
        await purgeExpired(env);
        await cleanupNotices(env.DB);
      })().catch((e) => console.error('Limpeza falhou', e)),
    );
  },
} satisfies ExportedHandler<Env>;
