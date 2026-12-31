/**
 * Fetches cursor archives, .cur/.ani files, images, or full cursor webpages
 * via the same-origin Cloudflare Worker API (/api/resolve & /api/asset),
 * with a direct-fetch fallback for CORS-enabled URLs on static-only hosts.
 */

export interface FetchedAsset {
  name: string;
  bytes: Uint8Array;
}

export interface RemoteFetchResult {
  files: FetchedAsset[];
  sourceNote: string;
  suggestedName?: string;
}

interface ResolveApiResponse {
  error?: string;
  sourceNote?: string;
  suggestedName?: string;
  category?: string;
  inlineAssets?: Array<{
    name: string;
    text: string;
  }>;
  assets?: Array<{
    name?: string;
    url: string;
    referer?: string;
    proxyUrl: string;
  }>;
}

function guessNameFromUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const seg = u.pathname.split('/').filter(Boolean).pop();
    if (seg) return decodeURIComponent(seg);
  } catch {
    // ignore
  }
  return 'downloaded-cursor';
}

function suggestedThemeNameFromUrl(rawUrl: string): string | undefined {
  try {
    const u = new URL(rawUrl);
    const segs = u.pathname.split('/').filter(Boolean);
    if (segs.length >= 2 && /github|gitlab|codeberg/i.test(u.hostname)) {
      return segs[1].replace(/\.(zip|git)$/i, '');
    }
    const last = segs[segs.length - 1];
    if (last && !/^\d+$/.test(last)) {
      return decodeURIComponent(last).replace(/\.(zip|tar\.gz|tgz|tar|cur|ani|png|svg|gif|webp|jpe?g|bmp)$/i, '');
    }
  } catch {
    // ignore
  }
  return undefined;
}

async function fetchDirectFallback(rawUrl: string): Promise<RemoteFetchResult> {
  const resp = await fetch(rawUrl);
  if (!resp.ok) {
    throw new Error(`Direct fetch returned HTTP ${resp.status}.`);
  }
  const bytes = new Uint8Array(await resp.arrayBuffer());
  const name = guessNameFromUrl(rawUrl);
  return {
    files: [{ name, bytes }],
    sourceNote: `Fetched directly from ${new URL(rawUrl).hostname}.`,
    suggestedName: suggestedThemeNameFromUrl(rawUrl),
  };
}

export async function fetchCursorUrl(
  rawUrl: string,
  onProgress?: (label: string) => void,
): Promise<RemoteFetchResult> {
  const trimmed = rawUrl.trim();
  if (!trimmed) throw new Error('Paste a cursor or theme URL first.');

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid URL. Include http:// or https://');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are supported.');
  }

  onProgress?.('Resolving link…');

  let resolveResp: Response;
  try {
    resolveResp = await fetch(`/api/resolve?url=${encodeURIComponent(trimmed)}`);
  } catch {
    throw new Error('Could not reach the URL resolver. Try downloading the file and dropping it here.');
  }

  // When running locally under `vite dev` or on a static-only host, /api/resolve won't exist (404 / HTML).
  const ct = resolveResp.headers.get('content-type') ?? '';
  if (resolveResp.status === 404 && !ct.includes('application/json')) {
    onProgress?.('Trying direct download…');
    try {
      return await fetchDirectFallback(trimmed);
    } catch {
      throw new Error(
        'This host does not expose /api/resolve, and the remote site blocked cross-origin browser fetch (CORS). Use the deployed Cloudflare Workers URL or download the file directly.',
      );
    }
  }

  const data = (await resolveResp.json().catch(() => ({}))) as ResolveApiResponse;
  if (!resolveResp.ok) {
    throw new Error(data.error || `Failed to resolve URL (HTTP ${resolveResp.status}).`);
  }

  if (data.inlineAssets && data.inlineAssets.length > 0) {
    const encoder = new TextEncoder();
    return {
      files: data.inlineAssets.map((a) => ({
        name: a.name,
        bytes: encoder.encode(a.text),
      })),
      sourceNote: data.sourceNote || `Rendered ${data.inlineAssets.length} vector cursor SVGs.`,
      suggestedName: data.suggestedName ?? suggestedThemeNameFromUrl(trimmed),
    };
  }

  const assets = data.assets ?? [];
  if (assets.length === 0) {
    throw new Error('No downloadable cursor files were found at that URL.');
  }

  const files: FetchedAsset[] = [];
  for (let i = 0; i < assets.length; i += 1) {
    const asset = assets[i];
    onProgress?.(`Downloading ${i + 1} / ${assets.length}…`);
    const resp = await fetch(asset.proxyUrl);
    if (!resp.ok) {
      const errJson = (await resp.json().catch(() => ({}))) as { error?: string };
      // Skip individual failing scraped images when multiple assets exist.
      if (assets.length > 1) continue;
      throw new Error(errJson.error || `Failed to download asset (HTTP ${resp.status}).`);
    }
    const bytes = new Uint8Array(await resp.arrayBuffer());
    const headerName = resp.headers.get('x-asset-name');
    const name = headerName || asset.name || guessNameFromUrl(asset.url);
    files.push({ name, bytes });
  }

  if (files.length === 0) {
    throw new Error('None of the resolved cursor files could be downloaded.');
  }

  return {
    files,
    sourceNote: data.sourceNote || `Fetched ${files.length} file${files.length === 1 ? '' : 's'} from ${parsed.hostname}.`,
    suggestedName: suggestedThemeNameFromUrl(trimmed),
  };
}
