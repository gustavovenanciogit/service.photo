/**
 * EVENTOS EM OUTRAS PLATAFORMAS (Fotto, Banlek…) — regras puras
 * ------------------------------------------------------------------
 * O fotógrafo cadastra no Cartão Digital um evento cujas fotos são vendidas em outra plataforma.
 * Ele ganha a mesma página permanente /eventos/<endereço> dos eventos da Venart:
 *  - antes de "liberar o link em" (horário de Manaus): página de espera, contagem regressiva e
 *    "Avise-me por e-mail" — o link da outra plataforma NÃO é enviado ao navegador;
 *  - a partir desse horário: "Fotografias disponíveis" + botão para as fotos na plataforma.
 * Sem horário: o link já vale assim que for cadastrado.
 */
import { slugify } from './site-content.ts';
import { manausToISO } from './coupons.ts';

export const PLATFORMS = [
  { id: 'fotto', label: 'Fotto' },
  { id: 'banlek', label: 'Banlek' },
  { id: 'outra', label: 'Outra plataforma' },
] as const;
export type PlatformId = (typeof PLATFORMS)[number]['id'];

export interface ExternalEvent {
  id: string; // ext_…
  slug: string;
  name: string;
  date: string; // AAAA-MM-DD
  location: string;
  platform: PlatformId;
  /** Nome mostrado quando a plataforma é "outra" (ex.: "Foco Radical"). */
  platform_name: string;
  url: string; // link da galeria do evento na plataforma ('' = ainda não tem)
  publish_at: string; // quando o link é liberado (ISO UTC; '' = já liberado)
  listed: boolean; // aparece em "Outros eventos"
  cover: string; // capa enviada (versão = data do envio; '' = sem capa)
  created_at: string;
  updated_at: string;
}

export type ExternalInput = Pick<ExternalEvent, 'slug' | 'name' | 'date' | 'location' | 'platform' | 'platform_name' | 'url' | 'publish_at' | 'listed'>;

type Result<T> = { ok: true; value: T } | { ok: false; error: string };
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');

/** Nome da plataforma para mostrar ao cliente. */
export const platformLabel = (e: Pick<ExternalEvent, 'platform' | 'platform_name'>) =>
  e.platform === 'outra' ? e.platform_name || 'outra plataforma' : (PLATFORMS.find((p) => p.id === e.platform)?.label ?? 'outra plataforma');

/** Link aceito: só https:// (nunca javascript:, http:// sem segurança etc.). */
export function safeHttps(v: unknown) {
  const s = String(v ?? '').trim();
  if (!s) return '';
  if (s.length > 500) return null;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' && u.hostname.includes('.') ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Parece um endereço de site ("https://…", "www.…", "fotto.com.br/…")? */
export const looksLikeUrl = (s: string) => /^(https?:\/\/|www\.)/i.test(s.trim()) || /^[\w-]+(\.[\w-]+)+\/\S*$/.test(s.trim());

/** Valida o formulário do painel. publish_at vem no horário de Manaus ("2026-12-10T18:00") ou vazio. */
export function parseExternal(input: unknown): Result<ExternalInput> {
  const o = (input ?? {}) as Record<string, unknown>;
  const name = str(o.name, 120);
  if (!name) return { ok: false, error: 'Informe o nome do evento.' };
  // O nome aparece no cartão e na página: não pode ser um endereço (o link vai em "Link da galeria").
  if (looksLikeUrl(name)) return { ok: false, error: 'No nome, escreva o nome do evento (ex.: Inauguração Arena Jungle). O link vai no campo "Link da galeria".' };
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(o.date ?? '')) ? String(o.date) : '';
  if (!date) return { ok: false, error: 'Informe a data do evento.' };
  const platform = (PLATFORMS.some((p) => p.id === o.platform) ? o.platform : 'outra') as PlatformId;
  const platform_name = platform === 'outra' ? str(o.platform_name, 40) : '';
  const url = safeHttps(o.url);
  if (url === null) return { ok: false, error: 'Link inválido. Cole o endereço completo da galeria, começando com https://' };
  const rawWhen = String(o.publish_at ?? '').trim();
  const publish_at = rawWhen ? manausToISO(rawWhen) : '';
  if (rawWhen && !publish_at) return { ok: false, error: 'Horário de liberação do link inválido.' };
  const rawSlug = str(o.slug, 60);
  const slug = slugify(rawSlug || `${name}-${date.slice(8, 10)}-${date.slice(5, 7)}`).slice(0, 60);
  if (!slug) return { ok: false, error: 'Endereço inválido.' };
  return { ok: true, value: { slug, name, date, location: str(o.location, 160), platform, platform_name, url, publish_at, listed: o.listed === true } };
}

/**
 * Situação para o público: o link só é liberado com link cadastrado E horário alcançado.
 * (Sem horário = liberado assim que tiver o link.)
 */
export function externalState(e: Pick<ExternalEvent, 'url' | 'publish_at'>, now = Date.now()): 'preparando' | 'disponivel' {
  if (!e.url) return 'preparando';
  if (!e.publish_at) return 'disponivel';
  const t = Date.parse(e.publish_at);
  return Number.isFinite(t) && t > now ? 'preparando' : 'disponivel';
}

export const isExternalId = (id: string) => /^ext_[a-z0-9]{6,30}$/.test(id);

/** Endereço público da capa (muda a cada envio, por isso pode ficar em cache). */
export const externalCoverUrl = (e: Pick<ExternalEvent, 'id' | 'cover'>) => (e.cover ? `/f/x/${e.id}/cover.jpg?v=${encodeURIComponent(e.cover)}` : '');
