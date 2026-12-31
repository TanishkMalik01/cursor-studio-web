import rawData from './cursorAliases.json';
import type { CursorRoleDef } from '../types';

export interface CursorAliasData {
  version: number;
  infSlots: string[];
  twoImageExtraPointerAliases: string[];
  roles: CursorRoleDef[];
  filenamePatterns: Array<{ pattern: string; role: string }>;
}

export const CURSOR_ALIASES = rawData as CursorAliasData;

export const ROLES_BY_ID: Record<string, CursorRoleDef> = Object.fromEntries(
  CURSOR_ALIASES.roles.map((r) => [r.id, r]),
);

export const ESSENTIAL_ROLE_IDS = [
  'default',
  'pointer',
  'text',
  'wait',
  'progress',
  'not-allowed',
  'crosshair',
  'help',
  'move',
  'ns-resize',
  'ew-resize',
  'nwse-resize',
  'nesw-resize',
];

export const EXTRA_ROLE_IDS = [
  'pencil',
  'up-arrow',
  'grab',
  'grabbing',
  'pin',
  'person',
  'zoom-in',
  'zoom-out',
];

export function guessRoleFromFilename(filename: string): { role: string; confidence: 'filename' | 'unknown' } {
  const dot = filename.lastIndexOf('.');
  const stem = (dot >= 0 ? filename.slice(0, dot) : filename).toLowerCase();
  if (/--(cursor|normal|arrow)(?:--|-image|-icon|$)/.test(stem)) {
    return { role: 'default', confidence: 'filename' };
  }
  if (/--(pointer|link|hand)(?:--|-image|-icon|$)/.test(stem)) {
    return { role: 'pointer', confidence: 'filename' };
  }
  for (const rule of CURSOR_ALIASES.filenamePatterns) {
    if (new RegExp(rule.pattern).test(stem)) {
      return { role: rule.role, confidence: 'filename' };
    }
  }
  return { role: 'skip', confidence: 'unknown' };
}
