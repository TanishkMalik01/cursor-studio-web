import { CURSOR_ALIASES } from '../data/aliases';

export function decodeTextAuto(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3));
  }
  try {
    const utf = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (!utf.includes('\0')) return utf;
  } catch {
    // Fall back to Windows-1252.
  }
  return new TextDecoder('windows-1252').decode(bytes);
}

const STRING_ROLE_KEYS: Record<string, string> = {
  pointer: 'default',
  arrow: 'default',
  normal: 'default',
  help: 'help',
  work: 'progress',
  working: 'progress',
  appstarting: 'progress',
  busy: 'wait',
  wait: 'wait',
  cross: 'crosshair',
  crosshair: 'crosshair',
  text: 'text',
  ibeam: 'text',
  handwriting: 'pencil',
  nwpen: 'pencil',
  unavailiable: 'not-allowed',
  unavailable: 'not-allowed',
  no: 'not-allowed',
  vert: 'ns-resize',
  sizens: 'ns-resize',
  horz: 'ew-resize',
  sizewe: 'ew-resize',
  dgn1: 'nwse-resize',
  sizenwse: 'nwse-resize',
  dgn2: 'nesw-resize',
  sizenesw: 'nesw-resize',
  move: 'move',
  sizeall: 'move',
  alternate: 'up-arrow',
  uparrow: 'up-arrow',
  link: 'pointer',
  hand: 'pointer',
  pin: 'pin',
  person: 'person',
};

/**
 * Parse Windows Install.inf and return roleId -> lowercase basename map.
 */
export function parseWindowsInf(text: string): Record<string, string> {
  const sections: Record<string, string[]> = {};
  let current = '';

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith(';')) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      current = line.slice(1, -1).trim().toLowerCase();
      sections[current] ??= [];
      continue;
    }
    if (!line && current !== 'scheme.cur') continue;
    sections[current] ??= [];
    sections[current].push(line);
  }

  const strings: Record<string, string> = {};
  for (const line of sections.strings ?? []) {
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    const val = line.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    strings[key] = val;
  }

  const expand = (val: string): string =>
    val
      .replace(/%([^%]+)%/g, (_m, k: string) => strings[k.toLowerCase()] ?? `%${k}%`)
      .trim()
      .replace(/^"|"$/g, '');

  const basenameLower = (entry: string): string => {
    const clean = entry.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const slash = clean.lastIndexOf('/');
    return (slash >= 0 ? clean.slice(slash + 1) : clean).toLowerCase();
  };

  let ordered: string[] = [];
  for (const lines of Object.values(sections)) {
    for (const line of lines) {
      if (!line.toLowerCase().includes('control panel\\cursors\\schemes')) continue;
      const quoted = [...line.matchAll(/"([^"]*)"/g)];
      if (quoted.length > 0) {
        const expanded = expand(quoted[quoted.length - 1][1]);
        if (expanded.includes(',')) {
          ordered = expanded.split(',').map((part) => expand(part));
          break;
        }
      }
    }
    if (ordered.length > 0) break;
  }

  if (ordered.length === 0 && sections['scheme.cur']) {
    const rawLines = [...sections['scheme.cur']];
    while (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') rawLines.pop();
    ordered = rawLines.map((line) => (line ? expand(line.split(';')[0]) : ''));
  }

  const mapping: Record<string, string> = {};
  const slots = CURSOR_ALIASES.infSlots;
  for (let i = 0; i < ordered.length && i < slots.length; i += 1) {
    const base = basenameLower(ordered[i]);
    if (base) mapping[slots[i]] = base;
  }

  for (const [k, v] of Object.entries(strings)) {
    const role = STRING_ROLE_KEYS[k];
    if (!role || mapping[role]) continue;
    const base = basenameLower(v);
    if (base.endsWith('.cur') || base.endsWith('.ani')) {
      mapping[role] = base;
    }
  }

  return mapping;
}
