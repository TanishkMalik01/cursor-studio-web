/**
 * Pure TypeScript Hyprcursor archive builder (.hlc ZIP + manifest.hl).
 * Matches hyprcursor-util / cursor_studio.py metadata layout.
 */

import { zipSync } from 'fflate';
import type { ScalingMode } from '../types';

export interface HyprcursorSizeImage {
  size: number;
  delayMs: number;
  filename: string;
  data: Uint8Array;
}

export interface HlcBuildOptions {
  canonical: string;
  aliases: string[];
  hotspotX: number; // normalized [0..1]
  hotspotY: number; // normalized [0..1]
  scaling: ScalingMode;
  images: HyprcursorSizeImage[];
  /** When set, overrides raster images with crisp vector SVG sizing (size = 0). */
  rawSvg?: { filename: string; content: string };
}

export function buildManifestHl(
  name: string,
  description: string,
  version = '1.0',
  cursorsDirectory = 'hyprcursors',
): string {
  return [
    `name = ${name}`,
    `description = ${description}`,
    `version = ${version}`,
    `cursors_directory = ${cursorsDirectory}`,
    '',
  ].join('\n');
}

export function buildMetaHl(opts: HlcBuildOptions): string {
  const lines: string[] = [
    `resize_algorithm = ${opts.scaling === 'nearest' ? 'none' : 'bilinear'}`,
    `hotspot_x = ${Math.min(1, Math.max(0, opts.hotspotX)).toFixed(3)}`,
    `hotspot_y = ${Math.min(1, Math.max(0, opts.hotspotY)).toFixed(3)}`,
    '',
  ];

  const seen = new Set<string>();
  for (const alias of opts.aliases) {
    if (!alias || alias === opts.canonical || seen.has(alias)) continue;
    seen.add(alias);
    lines.push(`define_override = ${alias}`);
  }
  if (seen.size > 0) lines.push('');

  if (opts.rawSvg) {
    lines.push(`define_size = 0, ${opts.rawSvg.filename}`);
  } else {
    for (const img of opts.images) {
      if (img.delayMs > 0) {
        lines.push(`define_size = ${img.size}, ${img.filename}, ${Math.max(1, Math.round(img.delayMs))}`);
      } else {
        lines.push(`define_size = ${img.size}, ${img.filename}`);
      }
    }
  }

  lines.push('');
  return lines.join('\n');
}

export function buildHlcArchive(opts: HlcBuildOptions): Uint8Array {
  const enc = new TextEncoder();
  const files: Record<string, Uint8Array> = {
    'meta.hl': enc.encode(buildMetaHl(opts)),
  };

  if (opts.rawSvg) {
    files[opts.rawSvg.filename] = enc.encode(opts.rawSvg.content);
  } else {
    for (const img of opts.images) {
      files[img.filename] = img.data;
    }
  }

  return zipSync(files, { level: 6 });
}
