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
      note: 'Open a specific cursor on sweezycursors.net (e.g. #cursor-sakura-breeze) so it can be rendered directly, or download its .zip/.cur and drop it here.',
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

const HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;
const SWEEZY_NET_STROKE = 'stroke="#111" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"';
const SWEEZY_NET_ARROW_D = 'M4 2.5V25l5.6-5.2 3.8 8.4 3.8-1.6-3.7-8.2H21Z';

function sweezyNetEmblem(key: string, c0: string, c1: string): string | null {
  const S = SWEEZY_NET_STROKE;
  switch (key) {
    case 'star':
      return `<polygon points="16,3 19.8,11.5 29,12.3 22,18.4 24.2,27.5 16,22.7 7.8,27.5 10,18.4 3,12.3 12.2,11.5" fill="${c0}" ${S}/><circle cx="13" cy="15" r="1.3" fill="#111"/><circle cx="19" cy="15" r="1.3" fill="#111"/><path d="M14.5 18q1.5 1.2 3 0" fill="none" ${S}/>`;
    case 'heart':
      return `<path d="M16 28C6 21 3 15 3 10.5 3 6.5 6 4 9.5 4c3 0 5.1 1.8 6.5 4 1.4-2.2 3.5-4 6.5-4C26 4 29 6.5 29 10.5 29 15 26 21 16 28Z" fill="${c0}" ${S}/><rect x="7" y="8" width="3" height="3" fill="#fff"/><rect x="10" y="7" width="2" height="2" fill="#fff"/>`;
    case 'paw':
      return `<ellipse cx="16" cy="21.5" rx="7.5" ry="6.2" fill="${c0}" ${S}/><circle cx="7.5" cy="13" r="3.2" fill="${c0}" ${S}/><circle cx="12.6" cy="7.6" r="3.2" fill="${c0}" ${S}/><circle cx="19.4" cy="7.6" r="3.2" fill="${c0}" ${S}/><circle cx="24.5" cy="13" r="3.2" fill="${c0}" ${S}/><ellipse cx="16" cy="22" rx="4" ry="3" fill="${c1}"/>`;
    case 'ghost':
      return `<path d="M7 28V14C7 8 11 4 16 4s9 4 9 10v14l-3-2.5-3 2.5-3-2.5-3 2.5-3-2.5Z" fill="${c1}" ${S}/><circle cx="12.5" cy="14" r="1.9" fill="#111"/><circle cx="19.5" cy="14" r="1.9" fill="#111"/><ellipse cx="16" cy="19.5" rx="1.8" ry="1.3" fill="${c0}" stroke="#111" stroke-width="1"/>`;
    case 'flame':
      return `<path d="M16 3c2 6 9 9 9 17 0 5.5-4 9-9 9s-9-3.5-9-9c0-5 3-7 4-11 2 3 3 4 4 4 0-4 0-7 1-10Z" fill="${c0}" ${S}/><path d="M16 15c1.5 3 5 4.5 5 8.5 0 2.6-2.2 4.5-5 4.5s-5-1.9-5-4.5c0-2.5 2-3.5 2.5-5.5 1 1 1.6 1.5 2.5 1.5V15Z" fill="${c1}"/>`;
    case 'bolt':
      return `<polygon points="19,2 6,18 14.5,18 12,30 26,12 17.5,12" fill="${c0}" ${S}/><polygon points="17,7 11,15.5 15,15.5" fill="#fff" opacity=".7"/>`;
    case 'rocket':
      return `<path d="M12 21 16 30 20 21Z" fill="#FFD23F" ${S}/><path d="M10 15 4.5 22.5H10.5ZM22 15l5.5 7.5h-6Z" fill="${c1}" ${S}/><path d="M16 2c5 4 7 10 6 19H10C9 12 11 6 16 2Z" fill="${c0}" ${S}/><circle cx="16" cy="11.5" r="3.2" fill="#fff" ${S}/>`;
    case 'strawberry':
      return `<path d="M16 29C9 25 5 18 6 13c1-4 5-5 10-4 5-1 9 0 10 4 1 5-3 12-10 16Z" fill="${c0}" ${S}/><path d="M9.5 10 12.5 4.5 16 8.5 19.5 4.5 22.5 10Z" fill="#2DC653" ${S}/><g fill="${c1}"><circle cx="11" cy="15" r="1"/><circle cx="16" cy="14" r="1"/><circle cx="21" cy="15" r="1"/><circle cx="13" cy="20" r="1"/><circle cx="19" cy="20" r="1"/><circle cx="16" cy="24.5" r="1"/></g>`;
    case 'sakura': {
      let petals = '';
      for (let a = 0; a < 360; a += 72) {
        petals += `<path transform="rotate(${a} 16 16)" d="M16 16C12 13 11.5 6.5 14 3.5l2 2 2-2c2.5 3 2 9.5-2 12.5Z" fill="${c0}" ${S}/>`;
      }
      return `${petals}<circle cx="16" cy="16" r="3" fill="${c1}" ${S}/>`;
    }
    case 'pizza':
      return `<path d="M3.5 7C11 2.5 21 2.5 28.5 7L16 30Z" fill="#FFD166" ${S}/><path d="M3.5 7C11 2.5 21 2.5 28.5 7l-1.6 3C20 6.2 12 6.2 5.1 10Z" fill="${c0}" ${S}/><circle cx="12" cy="13" r="2.4" fill="${c1}" ${S}/><circle cx="19.5" cy="14" r="2.2" fill="${c1}" ${S}/><circle cx="16" cy="21" r="2" fill="${c1}" ${S}/>`;
    case 'planet':
      return `<circle cx="16" cy="16" r="8.5" fill="${c0}" ${S}/><ellipse cx="16" cy="16" rx="14" ry="4.2" transform="rotate(-20 16 16)" fill="none" stroke="#111" stroke-width="4"/><ellipse cx="16" cy="16" rx="14" ry="4.2" transform="rotate(-20 16 16)" fill="none" stroke="${c1}" stroke-width="2"/><path d="M11 12a6 6 0 0 1 4-3" stroke="#fff" stroke-width="1.6" fill="none" stroke-linecap="round"/>`;
    case 'crown':
      return `<path d="M4 24 6 9l6 7 4-10 4 10 6-7 2 15Z" fill="${c0}" ${S}/><rect x="4" y="24" width="24" height="4" rx="1" fill="${c1}" ${S}/><circle cx="16" cy="19" r="2" fill="#FF4D6D" ${S}/>`;
    case 'moon':
      return `<path d="M21 3.5a12 12 0 1 0 7.5 19A10 10 0 0 1 21 3.5Z" fill="${c0}" ${S}/><circle cx="11" cy="13" r="1.6" fill="${c1}"/><circle cx="14" cy="21" r="2.2" fill="${c1}"/><circle cx="8.5" cy="19" r="1" fill="${c1}"/>`;
    case 'mushroom':
      return `<path d="M12 16h8v10.5c0 1.8-8 1.8-8 0Z" fill="#FFF1E6" ${S}/><path d="M3.5 17C3.5 9 9.5 4 16 4s12.5 5 12.5 13Z" fill="${c0}" ${S}/><circle cx="10" cy="11" r="2" fill="${c1}"/><circle cx="17" cy="8.5" r="1.8" fill="${c1}"/><circle cx="22.5" cy="13" r="2.2" fill="${c1}"/>`;
    case 'gem':
      return `<polygon points="8,4 24,4 30,12 16,29 2,12" fill="${c0}" ${S}/><polygon points="2,12 30,12 16,29" fill="${c1}" ${S}/><path d="M8 4 12 12 16 4 20 12 24 4" fill="none" ${S}/>`;
    case 'leaf':
      return `<path d="M5 27C5 14 13 5 28 4c-1 15-10 23-23 23Z" fill="${c0}" ${S}/><path d="M5 27 21 11M12 20h6M15 17v-5" fill="none" ${S}/>`;
    case 'cat':
      return `<path d="M6 13 7.5 3l6 5q2.5-.8 5 0l6-5L26 13c2 9-3 15-10 15S4 22 6 13Z" fill="${c0}" ${S}/><path d="M9 7.5 9.6 11 12 9ZM23 7.5 22.4 11 20 9Z" fill="${c1}"/><circle cx="11.5" cy="17" r="1.6" fill="#111"/><circle cx="20.5" cy="17" r="1.6" fill="#111"/><path d="M14.5 20.5q1.5 1.3 3 0M2.5 17.5l5 1M2.5 21l5-.5M29.5 17.5l-5 1M29.5 21l-5-.5" fill="none" ${S}/><ellipse cx="9" cy="21" rx="1.7" ry="1" fill="#FF8FC7"/><ellipse cx="23" cy="21" rx="1.7" ry="1" fill="#FF8FC7"/>`;
    case 'note':
      return `<path d="M11.5 24V7.5L26 4v16.5" fill="none" stroke="#111" stroke-width="2.6" stroke-linejoin="round"/><path d="M11.5 10.5 26 7" stroke="#111" stroke-width="2.6"/><ellipse cx="8" cy="24.5" rx="4" ry="3.3" fill="${c0}" ${S}/><ellipse cx="22.5" cy="21" rx="4" ry="3.3" fill="${c1}" ${S}/>`;
    case 'flake': {
      let arms = '';
      for (let a = 0; a < 180; a += 60) {
        arms += `<g transform="rotate(${a} 16 16)"><path d="M16 3v26M12 6.5l4 3.5 4-3.5M12 25.5l4-3.5 4 3.5"/></g>`;
      }
      return `<g stroke="#111" stroke-width="4.4" stroke-linecap="round" stroke-linejoin="round" fill="none">${arms}</g><g stroke="${c0}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" fill="none">${arms}</g><circle cx="16" cy="16" r="3" fill="${c1}" ${S}/>`;
    }
    case 'gift':
      return `<rect x="5" y="14" width="22" height="14" rx="1.5" fill="${c0}" ${S}/><rect x="3" y="9.5" width="26" height="5" rx="1.5" fill="${c0}" ${S}/><rect x="14" y="9.5" width="4" height="18.5" fill="${c1}" ${S}/><path d="M16 9.5C13 4 8.5 4.5 9 7.5s5 2 7 2Zm0 0c3-5.5 7.5-5 7-2s-5 2-7 2Z" fill="${c1}" ${S}/>`;
    case 'window':
      return `<rect x="3" y="5" width="26" height="22" rx="2" fill="${c1}" ${S}/><path d="M3 7a2 2 0 0 1 2-2h22a2 2 0 0 1 2 2v4H3Z" fill="${c0}" ${S}/><rect x="22" y="7" width="4" height="2.4" fill="#fff" stroke="#111" stroke-width="1"/><path d="M7 16h12M7 20h8" ${S}/><rect x="19" y="18" width="6" height="5" fill="${c0}" stroke="#111" stroke-width="1.2"/>`;
    case 'coin':
      return `<circle cx="16" cy="16" r="12.5" fill="${c0}" ${S}/><circle cx="16" cy="16" r="9" fill="none" stroke="${c1}" stroke-width="2"/><polygon points="16,9.5 17.9,13.8 22.5,14.2 19,17.2 20.1,21.7 16,19.3 11.9,21.7 13,17.2 9.5,14.2 14.1,13.8" fill="#fff" ${S}/>`;
    case 'slime':
      return `<path d="M3.5 27C3.5 16 9 6 16 6s12.5 10 12.5 21Z" fill="${c0}" ${S}/><path d="M8.5 16q1.5-5 5-6.5" stroke="${c1}" stroke-width="2.4" fill="none" stroke-linecap="round"/><rect x="11" y="16" width="3" height="4" fill="#111"/><rect x="18" y="16" width="3" height="4" fill="#111"/><path d="M14 23h4" ${S}/>`;
    case 'mug':
      return `<path d="M11 7q-1.5-2 0-4M16 7q-1.5-2 0-4M21 7q-1.5-2 0-4" fill="none" ${S}/><path d="M23 13h2.5a3.5 3.5 0 0 1 0 7H23" fill="none" stroke="#111" stroke-width="2.4"/><path d="M6 10h17v13a5 5 0 0 1-5 5h-7a5 5 0 0 1-5-5Z" fill="${c1}" ${S}/><path d="M6 10h17v3H6Z" fill="${c0}" ${S}/><path d="M12.5 19.5c-2-1.6-1-3.6.8-2.6.4.2.7.5.7.5s.3-.3.7-.5c1.8-1 2.8 1 .8 2.6l-1.5 1.2Z" fill="#FF4D6D"/>`;
    default:
      return null;
  }
}

export function extractSweezyNetSvgs(
  html: string,
  rawUrl: string,
): { suggestedName: string; sourceNote: string; inlineAssets: Array<{ name: string; text: string }> } | null {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  if (host !== 'sweezycursors.net' && host !== 'www.sweezycursors.net') return null;
  const fragMatch = u.hash.replace(/^#/, '').trim().match(/^cursor-([a-z0-9-]+)$/i);
  if (!fragMatch) return null;
  const targetId = fragMatch[1].toLowerCase();
  const escapedId = targetId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const packRe = new RegExp(
    `\\{id:'${escapedId}',n:'([^']+)',[^}]*?e:'([a-z]+)',c:\\['(#[0-9a-fA-F]{3,8})','(#[0-9a-fA-F]{3,8})'\\]`,
  );
  const m = html.match(packRe);
  if (!m) return null;
  const [, title, embKey, c0, c1] = m;
  if (!HEX_COLOR_RE.test(c0) || !HEX_COLOR_RE.test(c1)) return null;
  const emb = sweezyNetEmblem(embKey, c0, c1);
  if (!emb) return null;
  const safeId = targetId.replace(/[^a-z0-9-]+/g, '-');
  const arrowSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 32 32"><defs><linearGradient id="g-${safeId}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c0}"/><stop offset="1" stop-color="${c1}"/></linearGradient></defs><path d="${SWEEZY_NET_ARROW_D}" fill="url(#g-${safeId})" stroke="#111" stroke-width="1.7" stroke-linejoin="round"/><g transform="translate(16.5 16.5) scale(.46)">${emb}</g></svg>`;
  const pointerSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 32 32">${emb}</svg>`;
  return {
    suggestedName: title.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || safeId,
    sourceNote: `Rendered vector SVGs for "${title}" from sweezycursors.net.`,
    inlineAssets: [
      { name: `${safeId}--cursor.svg`, text: arrowSvg },
      { name: `${safeId}--pointer.svg`, text: pointerSvg },
    ],
  };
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
