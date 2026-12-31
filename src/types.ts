export type StudioMode = 'two' | 'pack' | 'import';

export type BgRemoveMode = 'none' | 'edge-flood' | 'color-key';
export type ScalingMode = 'bilinear' | 'nearest';
export type BackdropMode = 'checker' | 'dark' | 'light' | 'paper';
export type SizePreset = 'standard' | 'hidpi';

export interface CursorRoleDef {
  id: string;
  label: string;
  description: string;
  canonical: string;
  defaultHotspot: [number, number];
  infName: string;
  aliases: string[];
}

export interface DecodedFrame {
  width: number;
  height: number;
  /** Straight RGBA pixel buffer (width * height * 4 bytes). */
  rgba: Uint8ClampedArray;
  hotspotX: number;
  hotspotY: number;
  delayMs: number;
}

export interface CursorItem {
  id: string;
  name: string;
  role: string; // role id or "skip"
  format: string; // png | jpg | webp | svg | gif | cur | ani
  confidence: 'manual' | 'inf' | 'filename' | 'pair' | 'single' | 'pack' | 'unknown';
  frames: DecodedFrame[];
  /** Preserved raw bytes for portable cursor-pack.json export or raw SVG Hyprcursor output. */
  rawBytes?: Uint8Array;
  rawSvgText?: string;
  /** Normalized click hotspot [0..1] on frame 0 before transforms. */
  hotspotX: number;
  hotspotY: number;
  keepEmbeddedHotspot: boolean;
  previewUrl: string;
}

export interface StudioSettings {
  name: string;
  title: string;
  author: string;
  comment: string;
  inherits: string;
  sizePreset: SizePreset;
  scaling: ScalingMode;
  includeHyprcursor: boolean;
  twoImageExtraPointerAliases: boolean;
  bgRemove: BgRemoveMode;
  bgTolerance: number;
  trimAlpha: boolean;
  paddingPct: number;
  rotateDeg: number;
  flipX: boolean;
  dropShadow: boolean;
  outlineEnabled: boolean;
  outlineColor: '#FFFFFF' | '#151514';
}

export const DEFAULT_SETTINGS: StudioSettings = {
  name: 'CustomCursor',
  title: 'Custom Cursor',
  author: '',
  comment: 'Built with Cursor Studio',
  inherits: 'Bibata-Modern-Classic',
  sizePreset: 'standard',
  scaling: 'bilinear',
  includeHyprcursor: true,
  twoImageExtraPointerAliases: true,
  bgRemove: 'none',
  bgTolerance: 28,
  trimAlpha: false,
  paddingPct: 0,
  rotateDeg: 0,
  flipX: false,
  dropShadow: false,
  outlineEnabled: false,
  outlineColor: '#FFFFFF',
};

export function targetSizesFor(preset: SizePreset): number[] {
  return preset === 'hidpi'
    ? [16, 24, 32, 48, 64, 96, 128, 192, 256]
    : [16, 24, 32, 48, 64, 96, 128];
}

export function sanitizeThemeName(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '');
  return (cleaned || 'CustomCursor').slice(0, 48);
}
