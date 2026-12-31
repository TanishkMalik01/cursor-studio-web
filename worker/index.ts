/**
 * Cloudflare Worker entrypoint serving static assets from ./dist plus
 * SSRF-guarded /api/resolve and /api/asset endpoints for universal cursor URL fetching.
 */

import {
  extractCursorCandidates,
  extractSweezyNetSvgs,
  looksLikeHtml,
  normalizeCursorUrl,
  parsePlingContentId,
  pickAssetFilename,
  validatePublicUrl,
} from './resolver';

interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
}

const MAX_HTML_BYTES = 2 * 1024 * 1024;
const MAX_ASSET_BYTES = 25 * 1024 * 1024;
const MAX_REDIRECTS = 6;
const MAX_ASSETS = 24;
const FETCH_TIMEOUT_MS = 15_000;
const USER_AGENT = 'CursorStudioWeb/1.0 (+https://github.com/TanishkMalik01/cursor-studio-web)';

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
    },
  });
}

function checkSameOrigin(request: Request, reqUrl: URL): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  return origin === reqUrl.origin;
}

async function fetchWithValidatedRedirects(
  rawUrl: string,
  referer?: string,
  accept?: string,
): Promise<{ response: Response; finalUrl: string }> {
  let current = validatePublicUrl(rawUrl).toString();
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const headers: Record<string, string> = {
      'user-agent': USER_AGENT,
      accept: accept ?? '*/*',
    };
    if (referer) headers.referer = referer;

    const resp = await fetch(current, {
      method: 'GET',
      redirect: 'manual',
      headers,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get('location');
      if (!loc) throw new Error(`Redirect (${resp.status}) missing Location header.`);
      const next = new URL(loc, current).toString();
      current = validatePublicUrl(next).toString();
      continue;
    }

    if (!resp.ok) {
      throw new Error(`Remote server returned HTTP ${resp.status}.`);
    }
    return { response: resp, finalUrl: current };
  }
  throw new Error('Too many redirects while fetching URL.');
}

async function readUpTo(stream: ReadableStream<Uint8Array> | null, limitBytes: number): Promise<Uint8Array> {
  if (!stream) return new Uint8Array();
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > limitBytes) {
      await reader.cancel();
      throw new Error(`Remote response exceeded the ${Math.round(limitBytes / (1024 * 1024))} MB limit.`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.byteLength;
  }
  return out;
}

async function resolvePlingUrls(contentId: string): Promise<{ urls: string[]; note: string }> {
  const apiUrl = `https://api.pling.com/ocs/v1/content/data/${contentId}?format=json`;
  const { response } = await fetchWithValidatedRedirects(apiUrl, 'https://www.pling.com/', 'application/json');
  const text = new TextDecoder('utf-8').decode(await readUpTo(response.body, MAX_HTML_BYTES));
  const payload = JSON.parse(text) as {
    data?: Array<Record<string, unknown>>;
  };
  const item = Array.isArray(payload.data) ? payload.data[0] : undefined;
  if (!item) return { urls: [], note: 'Pling/OCS API returned no files for this item.' };

  const urls: string[] = [];
  for (let i = 1; i <= 20; i += 1) {
    const raw = item[`downloadlink${i}`];
    if (typeof raw === 'string' && raw.trim()) {
      try {
        urls.push(validatePublicUrl(raw.trim()).toString());
      } catch {
        // skip invalid
      }
    }
  }
  const score = (u: string) => {
    const l = u.toLowerCase();
    if (/\.zip(\?|#|$)/.test(l)) return 0;
    if (/\.(tar\.gz|tgz)(\?|#|$)/.test(l)) return 1;
    if (/\.tar(\?|#|$)/.test(l)) return 2;
    return 3;
  };
  urls.sort((a, b) => score(a) - score(b));
  const name = typeof item.name === 'string' ? item.name.trim() : `item ${contentId}`;
  return {
    urls: urls.slice(0, 3),
    note: urls.length > 0 ? `Resolved ${name} via Pling/OCS API (${urls.length} download link${urls.length === 1 ? '' : 's'}).` : `No download links found on Pling for ${name}.`,
  };
}

function proxyAssetUrl(origin: string, targetUrl: string, referer?: string): string {
  const u = new URL('/api/asset', origin);
  u.searchParams.set('url', targetUrl);
  if (referer) u.searchParams.set('ref', referer);
  return u.pathname + u.search;
}

async function handleResolve(request: Request, reqUrl: URL): Promise<Response> {
  if (!checkSameOrigin(request, reqUrl)) {
    return json({ error: 'Cross-origin requests to /api/resolve are not allowed.' }, 403);
  }
  const rawUrl = reqUrl.searchParams.get('url') ?? '';
  let initial: URL;
  try {
    initial = validatePublicUrl(rawUrl);
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Invalid URL.' }, 400);
  }

  try {
    // Pling / GNOME-Look / KDE Store / XFCE-Look / OpenDesktop OCS API fast path
    const plingId = parsePlingContentId(initial.toString());
    if (plingId) {
      const pling = await resolvePlingUrls(plingId);
      if (pling.urls.length > 0) {
        return json({
          sourceNote: pling.note,
          assets: pling.urls.map((u) => ({
            url: u,
            referer: initial.toString(),
            proxyUrl: proxyAssetUrl(reqUrl.origin, u, initial.toString()),
          })),
        });
      }
    }

    const norm = normalizeCursorUrl(initial.toString());
    const targetUrl = validatePublicUrl(norm.url).toString();
    const { response, finalUrl } = await fetchWithValidatedRedirects(targetUrl, initial.toString());

    const contentType = response.headers.get('content-type') ?? '';
    const contentDisp = response.headers.get('content-disposition');
    const reader = response.body?.getReader();
    if (!reader) {
      return json({ error: 'Remote server returned an empty response.' }, 502);
    }

    const first = await reader.read();
    const head = first.value ?? new Uint8Array();

    if (!looksLikeHtml(head, contentType)) {
      const name = pickAssetFilename(finalUrl, contentDisp, head, contentType);
      await reader.cancel();
      return json({
        sourceNote: norm.note ?? `Resolved direct file: ${name}`,
        assets: [
          {
            name,
            url: finalUrl,
            referer: initial.toString(),
            proxyUrl: proxyAssetUrl(reqUrl.origin, finalUrl, initial.toString()),
          },
        ],
      });
    }

    // Read remaining HTML bytes (up to 2 MB) to scan for cursor files/archives
    const chunks: Uint8Array[] = [head];
    let total = head.byteLength;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_HTML_BYTES) {
        await reader.cancel();
        break;
      }
      chunks.push(value);
    }
    const htmlBytes = new Uint8Array(total);
    let pos = 0;
    for (const c of chunks) {
      htmlBytes.set(c, pos);
      pos += c.byteLength;
    }
    const html = new TextDecoder('utf-8', { fatal: false }).decode(htmlBytes);
    const sweezy = extractSweezyNetSvgs(html, initial.toString());
    if (sweezy) {
      return json({
        sourceNote: sweezy.sourceNote,
        suggestedName: sweezy.suggestedName,
        category: 'sweezy-net-svg',
        inlineAssets: sweezy.inlineAssets,
      });
    }
    const extracted = extractCursorCandidates(html, finalUrl, MAX_ASSETS);
    if (extracted.urls.length === 0) {
      return json({ error: extracted.note }, 404);
    }

    return json({
      sourceNote: extracted.note,
      category: extracted.category,
      assets: extracted.urls.map((u) => ({
        url: u,
        referer: finalUrl,
        proxyUrl: proxyAssetUrl(reqUrl.origin, u, finalUrl),
      })),
    });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Failed to fetch URL.' }, 502);
  }
}

async function handleAsset(request: Request, reqUrl: URL): Promise<Response> {
  if (!checkSameOrigin(request, reqUrl)) {
    return json({ error: 'Cross-origin requests to /api/asset are not allowed.' }, 403);
  }
  const targetRaw = reqUrl.searchParams.get('url') ?? '';
  const refRaw = reqUrl.searchParams.get('ref') ?? '';
  let target: URL;
  let referer: string | undefined;
  try {
    target = validatePublicUrl(targetRaw);
    if (refRaw) referer = validatePublicUrl(refRaw).toString();
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Invalid asset URL.' }, 400);
  }

  try {
    const { response, finalUrl } = await fetchWithValidatedRedirects(target.toString(), referer);
    const contentLength = Number(response.headers.get('content-length') ?? 0);
    if (contentLength > MAX_ASSET_BYTES) {
      return json({ error: `Asset exceeds the ${Math.round(MAX_ASSET_BYTES / (1024 * 1024))} MB limit.` }, 413);
    }

    const bytes = await readUpTo(response.body, MAX_ASSET_BYTES);
    const contentType = response.headers.get('content-type') ?? 'application/octet-stream';
    const contentDisp = response.headers.get('content-disposition');
    const filename = pickAssetFilename(finalUrl, contentDisp, bytes.subarray(0, 256), contentType);

    return new Response(bytes.slice().buffer, {
      status: 200,
      headers: {
        'content-type': 'application/octet-stream',
        'content-disposition': `attachment; filename="${filename.replace(/["\r\n]/g, '_')}"`,
        'x-asset-name': filename.replace(/[\r\n]/g, ''),
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, max-age=300',
      },
    });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Failed to download asset.' }, 502);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const reqUrl = new URL(request.url);
    if (reqUrl.pathname === '/api/resolve') {
      if (request.method !== 'GET') return json({ error: 'Method not allowed.' }, 405);
      return handleResolve(request, reqUrl);
    }
    if (reqUrl.pathname === '/api/asset') {
      if (request.method !== 'GET') return json({ error: 'Method not allowed.' }, 405);
      return handleAsset(request, reqUrl);
    }
    return env.ASSETS.fetch(request);
  },
};
