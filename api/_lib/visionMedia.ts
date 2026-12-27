import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import {
  checkSharedUserRateLimit,
  ImportHttpError,
  verifyImportRequestAuth,
  verifyOptionalAppCheck,
  type AppCheckVerifier,
  type HttpResponseResult,
  type RateLimitDecision,
  type TokenVerifier,
} from './importAuth';

export const MAX_VISION_PREVIEW_REQUEST_BYTES = 8 * 1024;
const MAX_HTML_BYTES = 512 * 1024;
const FETCH_TIMEOUT_MS = 4500;
const MAX_REDIRECTS = 3;
const MAX_SEARCH_QUERY_CHARS = 100;
const MAX_SEARCH_RESULTS = 12;
const USER_AGENT = 'InPursuitVisionPreview/1.0 (+https://inpursuit.app)';

const PREVIEW_RATE_LIMIT = {
  maxRequests: 30,
  windowMs: 10 * 60 * 1000,
  scope: 'vision-preview',
};

const SEARCH_RATE_LIMIT = {
  maxRequests: 40,
  windowMs: 10 * 60 * 1000,
  scope: 'vision-search',
};

export interface VisionPreviewResult {
  imageUrl: string;
  sourceUrl: string;
  sourceType: 'pinterest' | 'url';
  title?: string;
}

export interface VisionStockPhoto {
  id: string;
  imageUrl: string;
  thumbUrl: string;
  alt: string;
  attribution: string;
  sourceUrl: string;
  sourceType: 'unsplash' | 'pexels';
}

export interface VisionSearchResponse {
  configured: boolean;
  providerUsed: 'unsplash' | 'pexels' | null;
  providers: {
    unsplash: boolean;
    pexels: boolean;
  };
  results: VisionStockPhoto[];
}

type FetchLike = typeof globalThis.fetch;
type LookupLike = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

const defaultLookup: LookupLike = (hostname: string) =>
  dnsLookup(hostname, { all: true, verbatim: true });

function baseHeaders(): Record<string, string> {
  return {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
}

function isPinterestHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === 'pinterest.com'
    || host.endsWith('.pinterest.com')
    || host === 'pin.it'
    || host === 'i.pinimg.com'
    || host.endsWith('.pinimg.com')
  );
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 192 && b === 0 && parts[2] === 0) return true;
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a >= 224) return true; // multicast & reserved
  return false;
}

export function isPrivateOrReservedIp(rawAddress: string): boolean {
  const addr = rawAddress.trim().toLowerCase().split('%')[0];
  const family = isIP(addr);
  if (family === 4) {
    return isPrivateOrReservedIpv4(addr);
  }
  if (family === 6) {
    if (addr === '::' || addr === '::1') return true;
    // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
    if (addr.startsWith('::ffff:')) {
      const tail = addr.slice('::ffff:'.length);
      if (isIP(tail) === 4) return isPrivateOrReservedIpv4(tail);
      const hexParts = tail.split(':');
      if (hexParts.length === 2) {
        const hi = parseInt(hexParts[0], 16);
        const lo = parseInt(hexParts[1], 16);
        if (Number.isFinite(hi) && Number.isFinite(lo)) {
          const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
          return isPrivateOrReservedIpv4(ipv4);
        }
      }
      return true;
    }
    if (addr.startsWith('fc') || addr.startsWith('fd')) return true; // ULA fc00::/7
    if (/^fe[89ab]/.test(addr)) return true; // link-local fe80::/10
    if (addr.startsWith('ff')) return true; // multicast
    return false;
  }
  return true;
}

export function parseSafePublicHttpsUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2000) {
    throw new ImportHttpError(400, 'Please enter a valid HTTPS image or Pinterest link.');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ImportHttpError(400, 'That link does not look like a valid URL.');
  }
  if (parsed.protocol !== 'https:') {
    throw new ImportHttpError(400, 'Only HTTPS links are supported.');
  }
  if (parsed.username || parsed.password) {
    throw new ImportHttpError(400, 'Links containing credentials are not allowed.');
  }
  if (parsed.port && parsed.port !== '443') {
    throw new ImportHttpError(400, 'Only standard HTTPS links are supported.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    !host
    || host === 'localhost'
    || host.endsWith('.localhost')
    || host.endsWith('.local')
    || host.endsWith('.internal')
  ) {
    throw new ImportHttpError(400, 'Private or local network links are not allowed.');
  }
  if (isIP(host) !== 0 && isPrivateOrReservedIp(host)) {
    throw new ImportHttpError(400, 'Private or local network addresses are not allowed.');
  }
  return parsed;
}

async function assertPublicDnsResolution(url: URL, lookup: LookupLike): Promise<void> {
  const host = url.hostname.toLowerCase();
  if (isIP(host) !== 0) {
    if (isPrivateOrReservedIp(host)) {
      throw new ImportHttpError(400, 'Private or local network addresses are not allowed.');
    }
    return;
  }
  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookup(host);
  } catch {
    throw new ImportHttpError(400, 'Could not reach that link hostname.');
  }
  if (!records.length || records.some(rec => isPrivateOrReservedIp(rec.address))) {
    throw new ImportHttpError(400, 'That link resolves to a restricted network address.');
  }
}

function decodeBasicHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_m, num) => {
      const code = parseInt(num, 10);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : '';
    });
}

function extractMetaContent(html: string, key: string): string | undefined {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tagRegex = /<meta\b[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(html)) !== null) {
    const tag = match[0];
    const hasKey = new RegExp(`(?:property|name)\\s*=\\s*["']${escaped}["']`, 'i').test(tag);
    if (!hasKey) continue;
    const contentMatch = tag.match(/content\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const raw = contentMatch?.[1] ?? contentMatch?.[2];
    if (raw && raw.trim()) {
      return decodeBasicHtmlEntities(raw.trim());
    }
  }
  return undefined;
}

function upgradePinterestImageUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname.toLowerCase() === 'i.pinimg.com') {
      parsed.pathname = parsed.pathname.replace(/^\/(236x|474x)\//, '/736x/');
      return parsed.toString();
    }
  } catch {
    return rawUrl;
  }
  return rawUrl;
}

function isLikelyImagePath(pathname: string): boolean {
  return /\.(?:jpe?g|png|webp|gif)$/i.test(pathname);
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) {
    const txt = await response.text();
    return txt.slice(0, maxBytes);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { value, done } = await reader.read();
      if (done || !value) break;
      const remaining = maxBytes - total;
      const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      chunks.push(slice);
      total += slice.byteLength;
      if (value.byteLength >= remaining) break;
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Ignore stream cancel errors
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(merged);
}

export async function resolveVisionPreview(
  rawUrl: string,
  options: { fetchImpl?: FetchLike; lookup?: LookupLike } = {},
): Promise<VisionPreviewResult> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const lookup = options.lookup ?? defaultLookup;

  let currentUrl = parseSafePublicHttpsUrl(rawUrl);
  const originalUrl = currentUrl.toString();
  const initialPinterest = isPinterestHostname(currentUrl.hostname);

  // Fast path: direct HTTPS image URL
  if (isLikelyImagePath(currentUrl.pathname)) {
    await assertPublicDnsResolution(currentUrl, lookup);
    return {
      imageUrl: upgradePinterestImageUrl(currentUrl.toString()),
      sourceUrl: originalUrl,
      sourceType: initialPinterest ? 'pinterest' : 'url',
    };
  }

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublicDnsResolution(currentUrl, lookup);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetchImpl(currentUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,image/avif,image/webp,image/*;q=0.8',
        },
      });
    } catch {
      throw new ImportHttpError(502, 'Could not load that link preview. Try pasting the direct image link or uploading the image.');
    } finally {
      clearTimeout(timer);
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location || hop === MAX_REDIRECTS) {
        throw new ImportHttpError(502, 'That link redirected too many times. Try pasting the direct image URL.');
      }
      let nextUrlStr: string;
      try {
        nextUrlStr = new URL(location, currentUrl.toString()).toString();
      } catch {
        throw new ImportHttpError(400, 'Redirect target was not a valid link.');
      }
      currentUrl = parseSafePublicHttpsUrl(nextUrlStr);
      continue;
    }

    if (!response.ok) {
      throw new ImportHttpError(502, 'Could not read that link. Try saving the image and uploading it directly.');
    }

    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    const isPinterest = initialPinterest || isPinterestHostname(currentUrl.hostname);

    if (contentType.startsWith('image/')) {
      return {
        imageUrl: upgradePinterestImageUrl(currentUrl.toString()),
        sourceUrl: originalUrl,
        sourceType: isPinterest ? 'pinterest' : 'url',
      };
    }

    if (!contentType.includes('text/html') && !contentType.includes('application/xhtml+xml')) {
      throw new ImportHttpError(400, 'That link does not appear to be an image or Pinterest pin page.');
    }

    const html = await readBoundedText(response, MAX_HTML_BYTES);
    const rawCandidate =
      extractMetaContent(html, 'og:image:secure_url')
      ?? extractMetaContent(html, 'og:image')
      ?? extractMetaContent(html, 'twitter:image')
      ?? extractMetaContent(html, 'twitter:image:src');

    if (!rawCandidate) {
      throw new ImportHttpError(422, 'No preview image found on that page. Right-click the image to copy its image URL or upload it.');
    }

    let resolvedCandidate: URL;
    try {
      resolvedCandidate = parseSafePublicHttpsUrl(new URL(rawCandidate, currentUrl.toString()).toString());
    } catch {
      throw new ImportHttpError(422, 'The preview image on that page could not be validated.');
    }

    const rawTitle = extractMetaContent(html, 'og:title') ?? extractMetaContent(html, 'twitter:title');
    const title = rawTitle ? rawTitle.replace(/\s*\|\s*Pinterest\s*$/i, '').slice(0, 120).trim() : undefined;

    return {
      imageUrl: upgradePinterestImageUrl(resolvedCandidate.toString()),
      sourceUrl: originalUrl,
      sourceType: isPinterest ? 'pinterest' : 'url',
      ...(title ? { title } : {}),
    };
  }

  throw new ImportHttpError(502, 'Could not resolve a preview image from that link.');
}

interface UnsplashPhotoRaw {
  id?: string;
  alt_description?: string | null;
  description?: string | null;
  urls?: { regular?: string; small?: string };
  links?: { html?: string };
  user?: { name?: string };
}

interface PexelsPhotoRaw {
  id?: number | string;
  alt?: string;
  photographer?: string;
  url?: string;
  src?: { large?: string; medium?: string };
}

export async function searchStockPhotos(
  queryText: string,
  requestedProvider: 'auto' | 'unsplash' | 'pexels' = 'auto',
  fetchImpl: FetchLike = globalThis.fetch,
): Promise<VisionSearchResponse> {
  const unsplashKey = process.env.UNSPLASH_ACCESS_KEY?.trim() ?? '';
  const pexelsKey = process.env.PEXELS_API_KEY?.trim() ?? '';
  const providers = {
    unsplash: unsplashKey.length > 0,
    pexels: pexelsKey.length > 0,
  };

  let chosen: 'unsplash' | 'pexels' | null = null;
  if (requestedProvider === 'unsplash' && providers.unsplash) chosen = 'unsplash';
  else if (requestedProvider === 'pexels' && providers.pexels) chosen = 'pexels';
  else if (requestedProvider === 'auto') {
    if (providers.unsplash) chosen = 'unsplash';
    else if (providers.pexels) chosen = 'pexels';
  }

  if (!chosen) {
    return {
      configured: providers.unsplash || providers.pexels,
      providerUsed: null,
      providers,
      results: [],
    };
  }

  const cleanQuery = queryText.trim().slice(0, MAX_SEARCH_QUERY_CHARS);
  if (!cleanQuery) {
    return { configured: true, providerUsed: chosen, providers, results: [] };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    if (chosen === 'unsplash') {
      const apiUrl = new URL('https://api.unsplash.com/search/photos');
      apiUrl.searchParams.set('query', cleanQuery);
      apiUrl.searchParams.set('per_page', String(MAX_SEARCH_RESULTS));
      apiUrl.searchParams.set('content_filter', 'high');
      const res = await fetchImpl(apiUrl.toString(), {
        headers: {
          Authorization: `Client-ID ${unsplashKey}`,
          'Accept-Version': 'v1',
        },
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new ImportHttpError(502, 'Unsplash search is temporarily unavailable. Please try again.');
      }
      const data = (await res.json()) as { results?: UnsplashPhotoRaw[] };
      const results: VisionStockPhoto[] = (Array.isArray(data.results) ? data.results : [])
        .map((item): VisionStockPhoto | null => {
          const imageUrl = item.urls?.regular?.trim() ?? '';
          const thumbUrl = item.urls?.small?.trim() ?? imageUrl;
          if (!imageUrl.startsWith('https://') || !item.id) return null;
          const author = item.user?.name?.trim();
          return {
            id: `unsplash-${item.id}`,
            imageUrl,
            thumbUrl: thumbUrl.startsWith('https://') ? thumbUrl : imageUrl,
            alt: (item.alt_description || item.description || cleanQuery).slice(0, 120),
            attribution: author ? `Photo by ${author} on Unsplash` : 'Unsplash',
            sourceUrl: item.links?.html?.startsWith('https://') ? item.links.html : 'https://unsplash.com',
            sourceType: 'unsplash',
          };
        })
        .filter((item): item is VisionStockPhoto => item !== null);
      return { configured: true, providerUsed: 'unsplash', providers, results };
    }

    const apiUrl = new URL('https://api.pexels.com/v1/search');
    apiUrl.searchParams.set('query', cleanQuery);
    apiUrl.searchParams.set('per_page', String(MAX_SEARCH_RESULTS));
    const res = await fetchImpl(apiUrl.toString(), {
      headers: { Authorization: pexelsKey },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new ImportHttpError(502, 'Pexels search is temporarily unavailable. Please try again.');
    }
    const data = (await res.json()) as { photos?: PexelsPhotoRaw[] };
    const results: VisionStockPhoto[] = (Array.isArray(data.photos) ? data.photos : [])
      .map((item): VisionStockPhoto | null => {
        const imageUrl = item.src?.large?.trim() ?? '';
        const thumbUrl = item.src?.medium?.trim() ?? imageUrl;
        if (!imageUrl.startsWith('https://') || item.id === undefined) return null;
        const author = item.photographer?.trim();
        return {
          id: `pexels-${item.id}`,
          imageUrl,
          thumbUrl: thumbUrl.startsWith('https://') ? thumbUrl : imageUrl,
          alt: (item.alt || cleanQuery).slice(0, 120),
          attribution: author ? `Photo by ${author} on Pexels` : 'Pexels',
          sourceUrl: item.url?.startsWith('https://') ? item.url : 'https://www.pexels.com',
          sourceType: 'pexels',
        };
      })
      .filter((item): item is VisionStockPhoto => item !== null);
    return { configured: true, providerUsed: 'pexels', providers, results };
  } catch (err) {
    if (err instanceof ImportHttpError) throw err;
    throw new ImportHttpError(502, 'Stock photo search timed out. Please try again.');
  } finally {
    clearTimeout(timer);
  }
}

interface AuthDeps {
  method?: string;
  authorizationHeader?: string;
  appCheckHeader?: string;
  verifyToken?: TokenVerifier;
  verifyAppCheck?: AppCheckVerifier;
  rateLimiter?: (uid: string, nowMs: number) => RateLimitDecision | Promise<RateLimitDecision>;
  nowMs?: number;
}

async function authorizeVisionRequest(
  deps: AuthDeps,
  defaultLimit: typeof PREVIEW_RATE_LIMIT,
): Promise<{ uid: string } | HttpResponseResult> {
  const headers = baseHeaders();
  try {
    await verifyOptionalAppCheck(deps.appCheckHeader, deps.verifyAppCheck);
  } catch (err) {
    return {
      status: err instanceof ImportHttpError ? err.status : 401,
      headers,
      body: { error: err instanceof Error ? err.message : 'App verification failed.' },
    };
  }

  let uid: string;
  try {
    const authUser = await verifyImportRequestAuth(deps.authorizationHeader, deps.verifyToken);
    uid = authUser.uid;
  } catch (err) {
    return {
      status: err instanceof ImportHttpError ? err.status : 401,
      headers,
      body: { error: err instanceof Error ? err.message : 'Sign in required.' },
    };
  }

  const decision = await (
    deps.rateLimiter ?? ((u, ts) => checkSharedUserRateLimit(u, ts, defaultLimit))
  )(uid, deps.nowMs ?? Date.now());
  if (!decision.allowed) {
    return {
      status: decision.reason === 'unavailable' ? 503 : 429,
      headers: { ...headers, 'Retry-After': String(decision.retryAfterSeconds) },
      body: {
        error:
          decision.reason === 'unavailable'
            ? 'Rate limit service is temporarily unavailable.'
            : `Too many requests. Please wait ${decision.retryAfterSeconds} seconds.`,
      },
    };
  }

  return { uid };
}

export async function handleVisionPreviewHttp(
  params: AuthDeps & {
    body: unknown;
    fetchImpl?: FetchLike;
    lookup?: LookupLike;
  },
): Promise<HttpResponseResult> {
  const headers = baseHeaders();
  if (params.method !== 'POST') {
    return {
      status: 405,
      headers: { ...headers, Allow: 'POST' },
      body: { error: 'Method not allowed.' },
    };
  }

  const authCheck = await authorizeVisionRequest(params, PREVIEW_RATE_LIMIT);
  if ('status' in authCheck) return authCheck;

  const rawUrl =
    params.body && typeof params.body === 'object' && !Array.isArray(params.body)
      ? (params.body as Record<string, unknown>).url
      : undefined;

  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return {
      status: 400,
      headers,
      body: { error: 'Please paste an HTTPS image URL or Pinterest pin link.' },
    };
  }

  try {
    const result = await resolveVisionPreview(rawUrl, {
      fetchImpl: params.fetchImpl,
      lookup: params.lookup,
    });
    return { status: 200, headers, body: result };
  } catch (err) {
    if (err instanceof ImportHttpError) {
      return { status: err.status, headers, body: { error: err.message } };
    }
    return {
      status: 502,
      headers,
      body: { error: 'Could not fetch a preview image from that link.' },
    };
  }
}

export async function handleVisionSearchHttp(
  params: AuthDeps & {
    query: Record<string, string | string[] | undefined>;
    fetchImpl?: FetchLike;
  },
): Promise<HttpResponseResult> {
  const headers = baseHeaders();
  if (params.method !== 'GET') {
    return {
      status: 405,
      headers: { ...headers, Allow: 'GET' },
      body: { error: 'Method not allowed.' },
    };
  }

  const authCheck = await authorizeVisionRequest(params, SEARCH_RATE_LIMIT);
  if ('status' in authCheck) return authCheck;

  const qRaw = Array.isArray(params.query.q) ? params.query.q[0] : params.query.q;
  const providerRaw = Array.isArray(params.query.provider) ? params.query.provider[0] : params.query.provider;
  const provider: 'auto' | 'unsplash' | 'pexels' =
    providerRaw === 'unsplash' || providerRaw === 'pexels' ? providerRaw : 'auto';

  try {
    const result = await searchStockPhotos(typeof qRaw === 'string' ? qRaw : '', provider, params.fetchImpl);
    return { status: 200, headers, body: result };
  } catch (err) {
    if (err instanceof ImportHttpError) {
      return { status: err.status, headers, body: { error: err.message } };
    }
    return {
      status: 502,
      headers,
      body: { error: 'Stock photo search failed. Please try again.' },
    };
  }
}
