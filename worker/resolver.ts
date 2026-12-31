/**
 * Pure URL validation, hosting normalizers, Pling/OCS helpers, and zero-dependency
 * HTML/CSS/JS cursor candidate extractor shared by the Cloudflare Worker and unit tests.
 */

export const PLING_HOSTS = new Set([
  'pling.com',
  'www.pling.com',
  'gnome-look.org',
  'www.gnome-look.org',
  'store.kde.org',
  'www.store.kde.org',
  'opendesktop.org',
  'www.opendesktop.org',
  'xfce-look.org',
  'www.xfce-look.org',
  'cinnamon-look.org',
  'www.cinnamon-look.org',
  'mate-look.org',
  'www.mate-look.org',
]);

const ARCHIVE_RE = /\.(zip|tar\.gz|tgz|tar|tar\.xz|txz|tar\.bz2|tbz2)(\?|#|$)/i;
const CURSOR_FILE_RE = /\.(cur|ani)(\?|#|$)/i;
const IMAGE_FILE_RE = /\.(png|svg|gif|webp|jpe?g|bmp|ico)(\?|#|$)/i;
const JUNK_IMAGE_RE =
  /(logo|avatar|favicon|apple-touch|mask[-_]?icon|og[-_]?image|twitter[-_]?image|icon[-_]?\d+|badge|banner|header|footer|button|social|twitter|facebook|discord|patreon|paypal|donate|sponsor|emoji|smiley|screenshot|preview[-_]?(big|lg|large)?|thumb(nail)?|cover|poster|ads?|pixel|track|analytics|1x1)/i;
const CURSOR_HINT_RE =
  /(cursor|pointer|arrow|hand|ibeam|text|wait|busy|loading|spinner|crosshair|help|move|resize|size_?|fleur|watch|left_ptr|not[-_]?allowed|forbidden|pencil|grab|zoom|link|normal|alternate|diag|vert|horiz|download|icon)/i;

function isPrivateIpv4(host: string): boolean {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const parts = m.slice(1).map((n) => Number(n));
  if (parts.some((n) => n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 169 && b === 254) return true; // link-local
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isPrivateIpv6(host: string): boolean {
  const bare = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (!bare.includes(':')) return false;
  if (bare === '::' || bare === '::1') return true;
  if (bare.startsWith('fc') || bare.startsWith('fd')) return true; // ULA
  if (bare.startsWith('fe8') || bare.startsWith('fe9') || bare.startsWith('fea') || bare.startsWith('feb')) {
    return true; // link-local
  }
  if (bare.startsWith('ff')) return true; // multicast
  const v4Mapped = bare.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (v4Mapped && isPrivateIpv4(v4Mapped[1])) return true;
  // Hex form of IPv4-mapped loopback/private (e.g. ::ffff:7f00:1)
  if (bare.startsWith('::ffff:')) {
    const tail = bare.slice(7);
    const hexParts = tail.split(':');
    if (hexParts.length === 2 && /^[0-9a-f]{1,4}$/.test(hexParts[0]) && /^[0-9a-f]{1,4}$/.test(hexParts[1])) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
      if (isPrivateIpv4(ipv4)) return true;
    }
  }
  return false;
}

export function validatePublicUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim();
  if (!trimmed) throw new Error('Enter a URL to fetch.');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid URL. Include http:// or https://');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are supported.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('URLs with embedded credentials are not allowed.');
  }
  if (parsed.port && parsed.port !== '80' && parsed.port !== '443') {
    throw new Error('Only standard HTTP/HTTPS ports (80, 443) are allowed.');
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.arpa')
  ) {
    throw new Error('Local or internal hostnames are blocked.');
  }
  // Block single-integer / hex / octal IPv4 encodings (e.g. 2130706433, 0x7f000001).
  if (/^(0x[0-9a-f]+|\d+)$/i.test(host) || /^0[0-7]+\./.test(host)) {
    throw new Error('Numeric/encoded IP hosts are blocked.');
  }
  if (isPrivateIpv4(host) || isPrivateIpv6(host)) {
    throw new Error('Private or loopback IP addresses are blocked.');
  }

  return parsed;
}

export function parsePlingContentId(rawUrl: string): string | null {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return null;
  }
  if (!PLING_HOSTS.has(u.hostname.toLowerCase())) return null;
  const match = u.pathname.match(/\/p\/(\d+)/);
  return match ? match[1] : null;
}

export function normalizeCursorUrl(rawUrl: string): { url: string; note?: string } {
  const u = new URL(rawUrl);
  const host = u.hostname.toLowerCase();
  const path = u.pathname;

  // GitHub
  if (host === 'github.com' || host === 'www.github.com') {
    const parts = path.split('/').filter(Boolean);
    if (parts.length >= 4 && parts[2] === 'blob') {
      const [owner, repo, _blob, ...rest] = parts;
      return {
        url: `https://raw.githubusercontent.com/${owner}/${repo}/${rest.join('/')}`,
        note: 'Converted GitHub blob link to raw file.',
      };
    }
    if (parts.length >= 4 && parts[2] === 'raw') {
      const [owner, repo, _raw, ...rest] = parts;
      return {
        url: `https://raw.githubusercontent.com/${owner}/${repo}/${rest.join('/')}`,
        note: 'Converted GitHub raw link.',
      };
    }
    if (parts.length === 2 && !parts[1].includes('.')) {
      return {
        url: `https://github.com/${parts[0]}/${parts[1]}/archive/HEAD.zip`,
        note: 'Downloading GitHub repository archive.',
      };
    }
  }

  // GitLab
  if (host === 'gitlab.com' || host === 'www.gitlab.com') {
    if (path.includes('/-/blob/')) {
      return {
        url: `https://gitlab.com${path.replace('/-/blob/', '/-/raw/')}${u.search}`,
        note: 'Converted GitLab blob link to raw file.',
      };
    }
    const parts = path.split('/').filter(Boolean);
    if (parts.length === 2 && !parts[1].includes('.')) {
      const repo = parts[1];
      return {
        url: `https://gitlab.com/${parts[0]}/${repo}/-/archive/HEAD/${repo}-HEAD.zip`,
        note: 'Downloading GitLab repository archive.',
      };
    }
  }

  // Codeberg
  if (host === 'codeberg.org' || host === 'www.codeberg.org') {
    if (path.includes('/src/branch/')) {
      return {
        url: `https://codeberg.org${path.replace('/src/branch/', '/raw/branch/')}${u.search}`,
        note: 'Converted Codeberg file link to raw file.',
      };
    }
    const parts = path.split('/').filter(Boolean);
    if (parts.length === 2 && !parts[1].includes('.')) {
      return {
        url: `https://codeberg.org/${parts[0]}/${parts[1]}/archive/HEAD.zip`,
        note: 'Downloading Codeberg repository archive.',
      };
    }
  }

  // Google Drive
  if (host === 'drive.google.com') {
    const fileMatch = path.match(/\/file\/d\/([A-Za-z0-9_-]+)/);
    const id = fileMatch ? fileMatch[1] : u.searchParams.get('id');
    if (id) {
      return {
        url: `https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download&confirm=t`,
        note: 'Converted Google Drive link to direct download.',
      };
    }
  }

  // Dropbox
  if (host === 'dropbox.com' || host === 'www.dropbox.com') {
    const copy = new URL(u.toString());
    copy.searchParams.set('dl', '1');
    return {
      url: copy.toString(),
      note: 'Converted Dropbox link to direct download.',
    };
  }

  // RealWorld Designer single cursor detail page
  if ((host === 'www.rw-designer.com' || host === 'rw-designer.com') && path.startsWith('/cursor-detail/')) {
    const idMatch = path.match(/\/cursor-detail\/(\d+)/);
    if (idMatch) {
      return {
        url: `http://www.rw-designer.com/cursor-extern.php?id=${idMatch[1]}`,
        note: 'Resolved RealWorld Designer cursor download.',
      };
    }
  }

  return { url: u.toString() };
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

function resolveRelative(raw: string, baseUrl: string): string | null {
  const cleaned = decodeHtmlEntities(raw.trim().replace(/^["']|["']$/g, ''));
  if (!cleaned || cleaned.startsWith('data:') || cleaned.startsWith('javascript:') || cleaned.startsWith('#')) {
    return null;
  }
  try {
    const resolved = new URL(cleaned, baseUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

export interface ExtractedCandidates {
  category: 'archive' | 'cursor-files' | 'css-cursors' | 'images' | 'none';
  urls: string[];
  note: string;
}

export function extractCursorCandidates(html: string, baseUrl: string, maxAssets = 24): ExtractedCandidates {
  const archives = new Set<string>();
  const cursorFiles = new Set<string>();
  const cssCursors = new Set<string>();
  const images = new Set<string>();

  const baseParsed = (() => {
    try {
      return new URL(baseUrl);
    } catch {
      return null;
    }
  })();
  const baseSlugMatch = baseParsed ? baseParsed.pathname.toLowerCase().match(/^(\/cursor\/[^/]+\/)/) : null;

  const pushCandidate = (raw: string, source: 'href' | 'src' | 'css' | 'inline', hintText = '') => {
    const full = resolveRelative(raw, baseUrl);
    if (!full) return;
    let parsed: URL;
    try {
      parsed = validatePublicUrl(full);
    } catch {
      return;
    }
    const target = parsed.toString();
    const pathnameLower = parsed.pathname.toLowerCase();
    const lowerPath = (parsed.pathname + parsed.search).toLowerCase();

    // Ignore downloads belonging to a different /cursor/<slug>/ page (related cursors sidebar).
    if (baseSlugMatch && baseParsed && parsed.hostname.toLowerCase() === baseParsed.hostname.toLowerCase()) {
      const candSlugMatch = pathnameLower.match(/^(\/cursor\/[^/]+\/)/);
      if (candSlugMatch && candSlugMatch[1] !== baseSlugMatch[1]) {
        return;
      }
    }

    if (
      ARCHIVE_RE.test(lowerPath) ||
      /\/downloads\/(?:complete|full|windows|all|cursor)[-_]?pack\/?$/.test(pathnameLower)
    ) {
      archives.add(target);
      return;
    }
    if (/\/downloads\/(?:roblox|cursor[-_]image|pointer[-_]image)/.test(pathnameLower)) {
      return;
    }
    if (/\/downloads\/(?:windows[-_]?)?(?:cursor|pointer)\/?$/.test(pathnameLower)) {
      cursorFiles.add(target);
      return;
    }
    if (
      CURSOR_FILE_RE.test(lowerPath) ||
      lowerPath.includes('cursor-extern.php') ||
      lowerPath.includes('cursor-download.php')
    ) {
      cursorFiles.add(target);
      return;
    }
    if (source === 'css') {
      cssCursors.add(target);
      return;
    }
    if (IMAGE_FILE_RE.test(lowerPath)) {
      if (JUNK_IMAGE_RE.test(lowerPath) || JUNK_IMAGE_RE.test(hintText)) return;
      if (CURSOR_HINT_RE.test(lowerPath) || CURSOR_HINT_RE.test(hintText)) {
        images.add(target);
      }
    }
  };

  // href / data-download / data-url attributes
  for (const m of html.matchAll(/\b(?:href|data-download|data-url|data-src)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi)) {
    const raw = m[1] ?? m[2] ?? m[3] ?? '';
    pushCandidate(raw, 'href');
  }

  // img src with alt/title hint
  for (const m of html.matchAll(/<img\b([^>]*)>/gi)) {
    const attrs = m[1];
    const srcM = attrs.match(/\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i);
    if (!srcM) continue;
    const altM = attrs.match(/\b(?:alt|title)\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const hint = (altM ? altM[1] ?? altM[2] ?? '' : '').toLowerCase();
    pushCandidate(srcM[1] ?? srcM[2] ?? srcM[3] ?? '', 'src', hint);
  }

  // CSS cursor: url(...) declarations
  for (const m of html.matchAll(/cursor\s*:\s*[^;{}]*url\(\s*([^)]+)\s*\)/gi)) {
    pushCandidate(m[1], 'css');
  }

  // Inline JS/text references to .cur / .ani / .zip / cursor-extern.php
  for (const m of html.matchAll(/(?:https?:\/\/|\/)[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]+\.(?:cur|ani|zip|tar\.gz|tgz)(?:\?[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]*)?/gi)) {
    pushCandidate(m[0], 'inline');
  }
  for (const m of html.matchAll(/(?<![A-Za-z0-9._~:/-])(\/?cursor-extern\.php\?id=\d+)/gi)) {
    const raw = m[1].startsWith('/') ? m[1] : `/${m[1]}`;
    pushCandidate(raw, 'inline');
  }

  // Sort archives so complete-pack & browser-native formats (.zip, .tar.gz, .tgz, .tar) come ahead of .tar.xz/.tar.bz2
  const archiveScore = (u: string) => {
    const l = u.toLowerCase();
    if (/complete[-_]?pack|full[-_]?pack/.test(l)) return 0;
    if (/\.zip(\?|#|$)/.test(l)) return 1;
    if (/\.(tar\.gz|tgz)(\?|#|$)/.test(l)) return 2;
    if (/\.tar(\?|#|$)/.test(l)) return 3;
    return 4;
  };

  if (archives.size > 0) {
    const sorted = [...archives].sort((a, b) => archiveScore(a) - archiveScore(b)).slice(0, 3);
    return {
      category: 'archive',
      urls: sorted,
      note: `Found ${archives.size} downloadable archive${archives.size === 1 ? '' : 's'} on the page.`,
    };
  }
  if (cursorFiles.size > 0) {
    const list = [...cursorFiles].slice(0, maxAssets);
    return {
      category: 'cursor-files',
      urls: list,
      note: `Found ${cursorFiles.size} Windows cursor file${cursorFiles.size === 1 ? '' : 's'} on the page.`,
    };
  }
  if (cssCursors.size > 0) {
    const list = [...cssCursors].slice(0, maxAssets);
    return {
      category: 'css-cursors',
      urls: list,
      note: `Found ${cssCursors.size} CSS cursor asset${cssCursors.size === 1 ? '' : 's'} on the page.`,
    };
  }
  if (images.size > 0) {
    const list = [...images].slice(0, maxAssets);
    return {
      category: 'images',
      urls: list,
      note: `Found ${images.size} cursor-related image${images.size === 1 ? '' : 's'} on the page.`,
    };
  }

  const hostLower = baseParsed?.hostname.toLowerCase() ?? '';
  if (hostLower === 'sweezycursors.net' || hostLower === 'www.sweezycursors.net') {
    return {
      category: 'none',
      urls: [],
      note: 'sweezycursors.net generates cursor downloads in your browser with JavaScript (no direct file link on the page). Open the link, click Download (.zip or .cur), then drop the file here. (sweezy-cursors.com links can be fetched directly.)',
    };
  }
  if (baseParsed?.hash && baseParsed.hash.length > 1) {
    return {
      category: 'none',
      urls: [],
      note: 'This page uses a client-side JavaScript view (#...) with no direct downloadable cursor files. Download the .zip or .cur in your browser and drop it here.',
    };
  }

  return {
    category: 'none',
    urls: [],
    note: 'No downloadable cursor archives, .cur/.ani files, or cursor images were found on that page.',
  };
}

export function looksLikeHtml(head: Uint8Array, contentType: string): boolean {
  const ct = contentType.toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/xhtml')) return true;
  if (ct.startsWith('image/') || ct.includes('zip') || ct.includes('gzip') || ct.includes('octet-stream')) {
    return false;
  }
  const sample = new TextDecoder('utf-8', { fatal: false }).decode(head.subarray(0, 256)).trimStart().toLowerCase();
  return sample.startsWith('<!doctype html') || sample.startsWith('<html') || sample.startsWith('<head') || sample.startsWith('<body');
}

export function inferExtFromMagic(head: Uint8Array, contentType: string): string | null {
  if (head.length >= 4) {
    if (head[0] === 0x50 && head[1] === 0x4b && (head[2] === 0x03 || head[2] === 0x05)) return 'zip';
    if (head[0] === 0x1f && head[1] === 0x8b) return 'tar.gz';
    if (head[0] === 0xfd && head[1] === 0x37 && head[2] === 0x7a && head[3] === 0x58) return 'tar.xz';
    if (head[0] === 0x42 && head[1] === 0x5a && head[2] === 0x68) return 'tar.bz2';
    if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) return 'png';
    if (head[0] === 0x47 && head[1] === 0x49 && head[2] === 0x46) return 'gif';
    if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpg';
    if (head[0] === 0x42 && head[1] === 0x4d) return 'bmp';
    if (head[0] === 0x00 && head[1] === 0x00 && head[2] === 0x02 && head[3] === 0x00) return 'cur';
    if (head[0] === 0x00 && head[1] === 0x00 && head[2] === 0x01 && head[3] === 0x00) return 'ico';
    if (
      head.length >= 12 &&
      head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46 &&
      head[8] === 0x41 && head[9] === 0x43 && head[10] === 0x4f && head[11] === 0x4e
    ) {
      return 'ani';
    }
    if (
      head.length >= 12 &&
      head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46 &&
      head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50
    ) {
      return 'webp';
    }
  }
  const text = new TextDecoder('utf-8', { fatal: false }).decode(head.subarray(0, 256)).trimStart().toLowerCase();
  if (text.startsWith('<svg') || (text.startsWith('<?xml') && text.includes('<svg'))) return 'svg';
  const ct = contentType.toLowerCase();
  if (ct.includes('svg')) return 'svg';
  if (ct.includes('png')) return 'png';
  if (ct.includes('webp')) return 'webp';
  if (ct.includes('gif')) return 'gif';
  if (ct.includes('jpeg')) return 'jpg';
  if (ct.includes('zip')) return 'zip';
  if (ct.includes('gzip')) return 'tar.gz';
  return null;
}

export function pickAssetFilename(rawUrl: string, contentDisposition: string | null, head: Uint8Array, contentType: string): string {
  if (contentDisposition) {
    const utfMatch = contentDisposition.match(/filename\*\s*=\s*UTF-8''([^;\s]+)/i);
    if (utfMatch) {
      try {
        return decodeURIComponent(utfMatch[1]).replace(/[/\\]/g, '_');
      } catch {
        // ignore bad percent encoding
      }
    }
    const plainMatch = contentDisposition.match(/filename\s*=\s*(?:"([^"]+)"|([^;\s]+))/i);
    if (plainMatch) {
      const name = (plainMatch[1] ?? plainMatch[2] ?? '').trim().replace(/[/\\]/g, '_');
      if (name) return name;
    }
  }

  let base = 'cursor-asset';
  try {
    const u = new URL(rawUrl);
    const seg = u.pathname.split('/').filter(Boolean).pop();
    if (seg) {
      base = decodeURIComponent(seg).replace(/[/\\]/g, '_');
    }
    if (base.toLowerCase().endsWith('.php')) {
      const id = u.searchParams.get('id');
      base = id ? `cursor-${id}` : 'cursor';
    }
  } catch {
    // keep default
  }

  const magicExt = inferExtFromMagic(head, contentType);
  if (magicExt && !base.toLowerCase().endsWith(`.${magicExt}`)) {
    const knownExts = /\.(png|jpg|jpeg|webp|gif|svg|bmp|cur|ani|ico|zip|tar\.gz|tgz|tar|tar\.xz|txz|tar\.bz2)$/i;
    if (!knownExts.test(base)) {
      base = `${base}.${magicExt}`;
    }
  }
  return base;
}
