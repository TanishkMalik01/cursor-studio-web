/**
 * Packaging, export, import, and CSS live-cursor helpers.
 * Portable .zip format matches Quickshell cursor_studio.py (PR #258 & PR #259).
 */

import { unzipSync, zipSync } from 'fflate';
import { CURSOR_ALIASES, ROLES_BY_ID, guessRoleFromFilename } from '../data/aliases';
import {
  type CursorItem,
  type StudioMode,
  type StudioSettings,
  sanitizeThemeName,
  targetSizesFor,
} from '../types';
import { encodeCurPng } from './curAniParser';
import { buildHlcArchive, buildManifestHl, type HyprcursorSizeImage } from './hyprcursorWriter';
import { decodeTextAuto, parseWindowsInf } from './infParser';
import {
  decodeCursorFile,
  processCursorItem,
  renderSquareFramesAtSize,
  rgbaToDataUrl,
  rgbaToPngBytes,
} from './imageProcessor';
import { buildTarGz, type TarEntry } from './tarGzWriter';
import { gunzipAndUntar, untarSync } from './tarReader';
import { encodeXCursor, type XCursorInputFrame } from './xcursorWriter';

const PACK_MANIFEST_NAME = 'cursor-pack.json';
const PACK_FORMAT_ID = 'ii-cursor-pack';
const SUPPORTED_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'bmp', 'svg', 'gif', 'cur', 'ani', 'ico']);

function extOf(path: string): string {
  const dot = path.lastIndexOf('.');
  return dot >= 0 ? path.slice(dot + 1).toLowerCase() : '';
}

function baseNameOf(path: string): string {
  const clean = path.replace(/\\/g, '/');
  const slash = clean.lastIndexOf('/');
  return slash >= 0 ? clean.slice(slash + 1) : clean;
}

export function resolveRoleAliases(
  roleId: string,
  allActiveRoles: Set<string>,
  twoImageMode: boolean,
  includeExtraPointerAliases: boolean,
): { canonical: string; aliases: string[] } | null {
  const def = ROLES_BY_ID[roleId];
  if (!def) return null;
  const aliases = new Set<string>(def.aliases);
  if (
    roleId === 'pointer' &&
    twoImageMode &&
    includeExtraPointerAliases &&
    !allActiveRoles.has('grab')
  ) {
    for (const extra of CURSOR_ALIASES.twoImageExtraPointerAliases) {
      if (extra !== def.canonical) aliases.add(extra);
    }
  }
  aliases.delete(def.canonical);
  return {
    canonical: def.canonical,
    aliases: [...aliases].sort(),
  };
}

export interface BuildThemeArtifactsResult {
  themeName: string;
  title: string;
  roleCount: number;
  symlinkCount: number;
  indexTheme: string;
  cursorTheme: string;
  manifestHl?: string;
  xcursors: Array<{ canonical: string; aliases: string[]; data: Uint8Array }>;
  hlcs: Array<{ canonical: string; data: Uint8Array }>;
}

export async function buildThemeArtifacts(
  items: CursorItem[],
  settings: StudioSettings,
  onProgress?: (label: string, fraction: number) => void,
): Promise<BuildThemeArtifactsResult> {
  const active = items.filter((item) => item.role !== 'skip' && ROLES_BY_ID[item.role]);
  if (active.length === 0) {
    throw new Error('Assign at least one cursor role before exporting.');
  }

  // Deduplicate by role (last assignment wins).
  const byRole = new Map<string, CursorItem>();
  for (const item of active) {
    byRole.set(item.role, item);
  }
  const activeRoles = new Set(byRole.keys());
  const isTwoImage = byRole.size <= 2 && [...activeRoles].every((r) => r === 'default' || r === 'pointer');

  const themeName = sanitizeThemeName(settings.name || 'CustomCursor');
  const title = (settings.title || themeName).trim();
  const comment = (settings.comment || 'Built with Cursor Studio').trim();
  const inherits = (settings.inherits || 'Bibata-Modern-Classic').trim();
  const sizes = targetSizesFor(settings.sizePreset);

  const indexTheme = [
    '[Icon Theme]',
    `Name=${title}`,
    `Comment=${comment}`,
    `Inherits=${inherits}`,
    '',
  ].join('\n');

  const cursorTheme = [
    '[Icon Theme]',
    `Name=${title}`,
    `Comment=${comment}`,
    `Inherits=${inherits}`,
    '',
  ].join('\n');

  const xcursors: Array<{ canonical: string; aliases: string[]; data: Uint8Array }> = [];
  const hlcs: Array<{ canonical: string; data: Uint8Array }> = [];
  let symlinkCount = 0;

  const entries = [...byRole.entries()];
  for (let idx = 0; idx < entries.length; idx += 1) {
    const [roleId, item] = entries[idx];
    const resolved = resolveRoleAliases(
      roleId,
      activeRoles,
      isTwoImage,
      settings.twoImageExtraPointerAliases,
    );
    if (!resolved) continue;

    onProgress?.(`Building ${ROLES_BY_ID[roleId].label}…`, idx / entries.length);

    const processed = processCursorItem(item, settings, 256);
    const xcurFrames: XCursorInputFrame[] = [];
    const hyprImages: HyprcursorSizeImage[] = [];
    const isAnimated = processed.frames.length > 1;

    for (const size of sizes) {
      const sizedFrames = renderSquareFramesAtSize(processed, size, settings.scaling);
      for (let fi = 0; fi < sizedFrames.length; fi += 1) {
        const sf = sizedFrames[fi];
        xcurFrames.push({
          size,
          width: sf.width,
          height: sf.height,
          hotspotX: sf.hotspotX,
          hotspotY: sf.hotspotY,
          delayMs: sf.delayMs,
          rgba: sf.rgba,
        });

        if (settings.includeHyprcursor && !processed.canKeepRawSvg) {
          const png = await rgbaToPngBytes(sf.rgba, sf.width, sf.height);
          const suffix = isAnimated ? `_${String(fi).padStart(3, '0')}` : '';
          hyprImages.push({
            size,
            delayMs: isAnimated ? sf.delayMs : 0,
            filename: `${resolved.canonical}_${size}${suffix}.png`,
            data: png,
          });
        }
      }
    }

    xcursors.push({
      canonical: resolved.canonical,
      aliases: resolved.aliases,
      data: encodeXCursor(xcurFrames),
    });
    symlinkCount += resolved.aliases.length;

    if (settings.includeHyprcursor) {
      const hlc = buildHlcArchive({
        canonical: resolved.canonical,
        aliases: resolved.aliases,
        hotspotX: processed.hotspotX,
        hotspotY: processed.hotspotY,
        scaling: settings.scaling,
        images: hyprImages,
        rawSvg:
          processed.canKeepRawSvg && item.rawSvgText
            ? { filename: `${resolved.canonical}.svg`, content: item.rawSvgText }
            : undefined,
      });
      hlcs.push({ canonical: resolved.canonical, data: hlc });
    }
  }

  onProgress?.('Packaging archive…', 0.96);

  return {
    themeName,
    title,
    roleCount: xcursors.length,
    symlinkCount,
    indexTheme,
    cursorTheme,
    manifestHl: settings.includeHyprcursor ? buildManifestHl(themeName, comment) : undefined,
    xcursors,
    hlcs,
  };
}

export async function exportLinuxThemeTarGz(
  items: CursorItem[],
  settings: StudioSettings,
  onProgress?: (label: string, fraction: number) => void,
): Promise<{ blob: Blob; filename: string; themeName: string; roleCount: number; symlinkCount: number }> {
  const art = await buildThemeArtifacts(items, settings, onProgress);
  const enc = new TextEncoder();
  const root = art.themeName;
  const entries: TarEntry[] = [
    { type: 'dir', path: root },
    { type: 'file', path: `${root}/index.theme`, data: enc.encode(art.indexTheme) },
    { type: 'file', path: `${root}/cursor.theme`, data: enc.encode(art.cursorTheme) },
    { type: 'dir', path: `${root}/cursors` },
  ];

  for (const xc of art.xcursors) {
    entries.push({ type: 'file', path: `${root}/cursors/${xc.canonical}`, data: xc.data });
    for (const alias of xc.aliases) {
      entries.push({
        type: 'symlink',
        path: `${root}/cursors/${alias}`,
        target: xc.canonical,
      });
    }
  }

  if (art.manifestHl && art.hlcs.length > 0) {
    entries.push({ type: 'file', path: `${root}/manifest.hl`, data: enc.encode(art.manifestHl) });
    entries.push({ type: 'dir', path: `${root}/hyprcursors` });
    for (const hlc of art.hlcs) {
      entries.push({ type: 'file', path: `${root}/hyprcursors/${hlc.canonical}.hlc`, data: hlc.data });
    }
  }

  const blob = await buildTarGz(entries);
  onProgress?.('Done', 1);
  return {
    blob,
    filename: `${art.themeName}.tar.gz`,
    themeName: art.themeName,
    roleCount: art.roleCount,
    symlinkCount: art.symlinkCount,
  };
}

export async function exportLinuxThemeZip(
  items: CursorItem[],
  settings: StudioSettings,
  onProgress?: (label: string, fraction: number) => void,
): Promise<{ blob: Blob; filename: string; themeName: string }> {
  const art = await buildThemeArtifacts(items, settings, onProgress);
  const enc = new TextEncoder();
  const root = art.themeName;
  const files: Record<string, Uint8Array> = {
    [`${root}/index.theme`]: enc.encode(art.indexTheme),
    [`${root}/cursor.theme`]: enc.encode(art.cursorTheme),
  };

  const symlinkLines = ['#!/usr/bin/env bash', 'set -euo pipefail', 'DIR="$(cd "$(dirname "$0")" && pwd)"', 'TARGET="${XDG_DATA_HOME:-$HOME/.local/share}/icons/' + root + '"', 'mkdir -p "$TARGET/cursors"', 'cp -r "$DIR/." "$TARGET/"', 'cd "$TARGET/cursors"'];

  for (const xc of art.xcursors) {
    files[`${root}/cursors/${xc.canonical}`] = xc.data;
    for (const alias of xc.aliases) {
      symlinkLines.push(`ln -sf "${xc.canonical}" "${alias}"`);
    }
  }

  if (art.manifestHl && art.hlcs.length > 0) {
    files[`${root}/manifest.hl`] = enc.encode(art.manifestHl);
    for (const hlc of art.hlcs) {
      files[`${root}/hyprcursors/${hlc.canonical}.hlc`] = hlc.data;
    }
  }

  symlinkLines.push('echo "Installed ' + root + ' to $TARGET"');
  symlinkLines.push('echo "Apply with: hyprctl setcursor ' + root + ' 24"');
  files[`${root}/install.sh`] = enc.encode(symlinkLines.join('\n') + '\n');

  const zipped = zipSync(files, { level: 6 });
  onProgress?.('Done', 1);
  return {
    blob: new Blob([zipped as BlobPart], { type: 'application/zip' }),
    filename: `${art.themeName}-linux.zip`,
    themeName: art.themeName,
  };
}

/**
 * Portable .zip with cursor-pack.json + assets/ matching Quickshell PR #258 & #259 byte-for-schema.
 */
export async function exportPortableCursorPackZip(
  items: CursorItem[],
  settings: StudioSettings,
): Promise<{ blob: Blob; filename: string; kind: 'two' | 'pack' }> {
  const active = items.filter((it) => it.role !== 'skip' && ROLES_BY_ID[it.role]);
  if (active.length === 0) {
    throw new Error('Assign at least one cursor role before exporting a pack.');
  }

  const roleIds = new Set(active.map((it) => it.role));
  const kind: 'two' | 'pack' =
    active.length <= 2 && [...roleIds].every((r) => r === 'default' || r === 'pointer') ? 'two' : 'pack';
  const themeName = sanitizeThemeName(settings.name || 'CustomCursor');
  const title = (settings.title || themeName).trim();
  const comment = (settings.comment || 'Built with Cursor Studio').trim();

  const files: Record<string, Uint8Array> = {};
  const manifestItems: Array<Record<string, unknown>> = [];
  const usedNames = new Set<string>();
  const enc = new TextEncoder();

  for (const item of active) {
    const ext = `.${item.format || 'png'}`;
    const base = sanitizeThemeName(item.role);
    let assetName = `${base}${ext}`;
    let suffix = 2;
    while (usedNames.has(assetName)) {
      assetName = `${base}-${suffix}${ext}`;
      suffix += 1;
    }
    usedNames.add(assetName);
    const rel = `assets/${assetName}`;

    if (item.rawBytes && item.rawBytes.length > 0) {
      files[rel] = item.rawBytes;
    } else {
      const f0 = item.frames[0];
      files[rel] = await rgbaToPngBytes(f0.rgba, f0.width, f0.height);
    }

    manifestItems.push({
      role: item.role,
      asset: rel,
      hotspotX: Number(item.hotspotX.toFixed(4)),
      hotspotY: Number(item.hotspotY.toFixed(4)),
      keepHotspot: item.keepEmbeddedHotspot,
    });
  }

  const manifest = {
    format: PACK_FORMAT_ID,
    version: 1,
    kind,
    name: themeName,
    title,
    author: settings.author.trim(),
    comment,
    inherits: settings.inherits.trim() || 'Bibata-Modern-Classic',
    sizes: targetSizesFor(settings.sizePreset),
    scaling: settings.scaling,
    formats: settings.includeHyprcursor ? ['xcursor', 'hyprcursor'] : ['xcursor'],
    bgRemove: settings.bgRemove,
    bgTolerance: settings.bgTolerance,
    trimAlpha: settings.trimAlpha,
    paddingPct: settings.paddingPct,
    shadow: settings.dropShadow,
    outlineEnabled: settings.outlineEnabled,
    outlineColor: settings.outlineColor,
    rotateDeg: settings.rotateDeg,
    flipX: settings.flipX,
    twoImageExtraPointerAliases: settings.twoImageExtraPointerAliases,
    items: manifestItems,
  };

  files[PACK_MANIFEST_NAME] = enc.encode(JSON.stringify(manifest, null, 2) + '\n');
  files['README.md'] = enc.encode(
    [
      `# ${title}`,
      '',
      comment,
      '',
      ...(settings.author.trim() ? [`Author: ${settings.author.trim()}`, ''] : []),
      '## Import',
      'Open this zip inside Cursor Studio Web or Quickshell Settings -> Hyprland -> Cursor & icons -> Make a custom cursor -> Import pack.',
      '',
    ].join('\n'),
  );

  const zipped = zipSync(files, { level: 6 });
  return {
    blob: new Blob([zipped as BlobPart], { type: 'application/zip' }),
    filename: `${themeName}-cursor-pack.zip`,
    kind,
  };
}

export async function exportSingleCur(item: CursorItem, settings: StudioSettings): Promise<{ blob: Blob; filename: string }> {
  const processed = processCursorItem(item, settings, 256);
  const sized = renderSquareFramesAtSize(processed, 64, settings.scaling)[0];
  const png = await rgbaToPngBytes(sized.rgba, sized.width, sized.height);
  const curBytes = encodeCurPng(sized.width, sized.height, sized.hotspotX, sized.hotspotY, png);
  const stem = sanitizeThemeName(item.role !== 'skip' ? item.role : item.name.replace(/\.[^.]+$/, ''));
  return {
    blob: new Blob([curBytes as BlobPart], { type: 'application/x-win-bitmap' }),
    filename: `${stem}.cur`,
  };
}

export interface ImportResult {
  items: CursorItem[];
  detectedMode: StudioMode;
  suggestedSettings?: Partial<StudioSettings>;
  note: string;
}

let uidCounter = 1;
function nextItemId(): string {
  uidCounter += 1;
  return `cur-${Date.now()}-${uidCounter}`;
}

export async function importCursorFiles(files: FileList | File[]): Promise<ImportResult> {
  const list = Array.from(files);
  if (list.length === 0) {
    throw new Error('No files selected.');
  }
  const entries = await Promise.all(
    list.map(async (file) => ({
      name: file.name,
      bytes: new Uint8Array(await file.arrayBuffer()),
    })),
  );
  return importCursorBytes(entries);
}

export async function importCursorBytes(
  entries: Array<{ name: string; bytes: Uint8Array }>,
  fallbackName?: string,
): Promise<ImportResult> {
  if (entries.length === 0) {
    throw new Error('No files found.');
  }

  const collectedAssets: Array<{ path: string; bytes: Uint8Array }> = [];
  const infTexts: string[] = [];
  let packManifest: Record<string, unknown> | null = null;
  let packFiles = new Map<string, Uint8Array>();
  let sawLinuxThemeFiles = false;
  let sawUnsupportedTar = '';

  const ingestArchiveFiles = (filesList: Array<{ path: string; bytes: Uint8Array }>) => {
    const localMap = new Map<string, Uint8Array>();
    for (const { path: rawPath, bytes } of filesList) {
      const cleanPath = rawPath.replace(/\\/g, '/').replace(/^\.\//, '');
      if (!cleanPath || cleanPath.endsWith('/') || cleanPath.includes('..') || cleanPath.startsWith('__MACOSX/')) {
        continue;
      }
      const lower = cleanPath.toLowerCase();
      if (lower.endsWith('/index.theme') || lower === 'index.theme' || lower.includes('/cursors/') || lower.includes('/hyprcursors/')) {
        sawLinuxThemeFiles = true;
      }
      localMap.set(lower, bytes);
      const base = baseNameOf(cleanPath).toLowerCase();
      const ext = extOf(base);
      if (base === PACK_MANIFEST_NAME && !packManifest) {
        try {
          const parsed = JSON.parse(decodeTextAuto(bytes)) as Record<string, unknown>;
          if (parsed && (parsed.format === PACK_FORMAT_ID || parsed.format == null)) {
            packManifest = parsed;
            packFiles = localMap;
          }
        } catch {
          // ignore malformed manifest
        }
      } else if (ext === 'inf') {
        infTexts.push(decodeTextAuto(bytes));
      } else if (SUPPORTED_EXTS.has(ext)) {
        collectedAssets.push({ path: cleanPath, bytes });
      }
    }
  };

  let suggestedName = fallbackName ? sanitizeThemeName(fallbackName) : '';
  for (const file of entries) {
    const { bytes } = file;
    const lowerName = file.name.toLowerCase();
    const ext = extOf(lowerName);
    if (ext === 'zip' || (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03)) {
      if (!suggestedName) suggestedName = sanitizeThemeName(file.name.replace(/\.zip$/i, '').replace(/-cursor-pack$/i, ''));
      const unzipped = unzipSync(bytes);
      const list = Object.entries(unzipped);
      if (list.length > 512) {
        throw new Error('Archive has too many files (limit: 512).');
      }
      ingestArchiveFiles(list.map(([path, data]) => ({ path, bytes: data })));
    } else if (
      lowerName.endsWith('.tar.gz') ||
      lowerName.endsWith('.tgz') ||
      (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b)
    ) {
      if (!suggestedName) suggestedName = sanitizeThemeName(file.name.replace(/\.(tar\.gz|tgz)$/i, ''));
      ingestArchiveFiles(await gunzipAndUntar(bytes));
    } else if (ext === 'tar') {
      if (!suggestedName) suggestedName = sanitizeThemeName(file.name.replace(/\.tar$/i, ''));
      ingestArchiveFiles(untarSync(bytes));
    } else if (lowerName.endsWith('.tar.xz') || lowerName.endsWith('.txz') || lowerName.endsWith('.tar.bz2') || lowerName.endsWith('.tbz2')) {
      sawUnsupportedTar = file.name;
    } else if (ext === 'inf') {
      infTexts.push(decodeTextAuto(bytes));
    } else if (baseNameOf(lowerName) === PACK_MANIFEST_NAME) {
      packManifest = JSON.parse(decodeTextAuto(bytes)) as Record<string, unknown>;
    } else if (SUPPORTED_EXTS.has(ext)) {
      collectedAssets.push({ path: file.name, bytes });
    }
  }

  if (collectedAssets.length === 0 && !packManifest) {
    if (sawLinuxThemeFiles) {
      throw new Error(
        'That archive is already a compiled Linux cursor theme (index.theme + cursors/). Extract it directly into ~/.local/share/icons/ — or use Quickshell Settings → Cursor & icons to install it in one click.',
      );
    }
    if (sawUnsupportedTar) {
      throw new Error(
        `Browser import cannot unpack .tar.xz / .tar.bz2 archives yet (${sawUnsupportedTar}). Download a .zip/.tar.gz version, or import it directly in Quickshell Settings.`,
      );
    }
  }

  // Case 1: Portable cursor-pack.json archive
  if (packManifest && Array.isArray(packManifest.items)) {
    const items: CursorItem[] = [];
    for (const rawEntry of packManifest.items) {
      if (!rawEntry || typeof rawEntry !== 'object') continue;
      const entry = rawEntry as Record<string, unknown>;
      const rel = String(entry.asset ?? '').replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
      const assetBytes = packFiles.get(rel);
      if (!assetBytes) continue;
      const decoded = await decodeCursorFile(baseNameOf(rel), assetBytes);
      const role = String(entry.role ?? 'skip');
      items.push({
        id: nextItemId(),
        name: baseNameOf(rel),
        role: ROLES_BY_ID[role] ? role : 'skip',
        format: decoded.format,
        confidence: 'pack',
        frames: decoded.frames,
        rawBytes: assetBytes,
        rawSvgText: decoded.rawSvgText,
        hotspotX: Number(entry.hotspotX ?? 0),
        hotspotY: Number(entry.hotspotY ?? 0),
        keepEmbeddedHotspot: Boolean(entry.keepHotspot ?? decoded.hasEmbeddedHotspot),
        previewUrl: rgbaToDataUrl(decoded.frames[0].rgba, decoded.frames[0].width, decoded.frames[0].height),
      });
    }

    if (items.length === 0) {
      throw new Error('cursor-pack.json did not match any bundled asset files.');
    }

    const kind = String(packManifest.kind ?? '');
    const detectedMode: StudioMode =
      kind === 'two' || (items.length <= 2 && items.every((i) => i.role === 'default' || i.role === 'pointer'))
        ? 'two'
        : 'pack';

    const sizesArr = Array.isArray(packManifest.sizes) ? packManifest.sizes : [];
    const formatsArr = Array.isArray(packManifest.formats) ? packManifest.formats : ['xcursor', 'hyprcursor'];
    const suggestedSettings: Partial<StudioSettings> = {
      name: sanitizeThemeName(String(packManifest.name ?? suggestedName ?? 'ImportedCursor')),
      title: String(packManifest.title ?? packManifest.name ?? 'Imported Cursor'),
      author: String(packManifest.author ?? ''),
      comment: String(packManifest.comment ?? 'Imported cursor pack'),
      inherits: String(packManifest.inherits ?? 'Bibata-Modern-Classic'),
      sizePreset: sizesArr.some((s) => Number(s) >= 192) ? 'hidpi' : 'standard',
      scaling: packManifest.scaling === 'nearest' ? 'nearest' : 'bilinear',
      includeHyprcursor: formatsArr.includes('hyprcursor'),
      bgRemove: (['none', 'edge-flood', 'color-key'].includes(String(packManifest.bgRemove))
        ? String(packManifest.bgRemove)
        : 'none') as StudioSettings['bgRemove'],
      bgTolerance: Number(packManifest.bgTolerance ?? 28),
      trimAlpha: Boolean(packManifest.trimAlpha ?? false),
      paddingPct: Number(packManifest.paddingPct ?? 0),
      dropShadow: Boolean(packManifest.shadow ?? false),
      outlineEnabled: Boolean(packManifest.outlineEnabled ?? false),
      outlineColor: packManifest.outlineColor === '#151514' ? '#151514' : '#FFFFFF',
      rotateDeg: Number(packManifest.rotateDeg ?? 0),
      flipX: Boolean(packManifest.flipX ?? false),
      twoImageExtraPointerAliases: Boolean(packManifest.twoImageExtraPointerAliases ?? true),
    };

    return {
      items,
      detectedMode,
      suggestedSettings,
      note: `Imported portable pack (${items.length} cursor${items.length === 1 ? '' : 's'}, detected as ${detectedMode === 'two' ? '2-image pair' : 'full pack'}).`,
    };
  }

  // Case 2: Windows Install.inf + .cur/.ani or loose images
  if (collectedAssets.length === 0) {
    throw new Error('No supported cursor images (.png, .svg, .gif, .webp, .cur, .ani) found.');
  }

  // Prefer .cur/.ani over companion raster images sharing the same directory and stem
  // (e.g. Sweezy complete packs bundle both foo--cursor.cur and foo--cursor.png).
  const winStems = new Set<string>();
  for (const asset of collectedAssets) {
    const lower = asset.path.replace(/\\/g, '/').toLowerCase();
    const ext = extOf(lower);
    if (ext === 'cur' || ext === 'ani') {
      const stemPath = lower.slice(0, -(ext.length + 1));
      winStems.add(stemPath);
    }
  }
  const dedupedAssets =
    winStems.size > 0
      ? collectedAssets.filter((asset) => {
          const lower = asset.path.replace(/\\/g, '/').toLowerCase();
          const ext = extOf(lower);
          if (ext === 'cur' || ext === 'ani') return true;
          const stemPath = ext ? lower.slice(0, -(ext.length + 1)) : lower;
          return !winStems.has(stemPath);
        })
      : collectedAssets;

  const infRoleByFilename = new Map<string, string>();
  for (const inf of infTexts) {
    const map = parseWindowsInf(inf);
    for (const [role, filename] of Object.entries(map)) {
      if (!infRoleByFilename.has(filename)) infRoleByFilename.set(filename, role);
    }
  }

  const items: CursorItem[] = [];
  for (const asset of dedupedAssets) {
    const base = baseNameOf(asset.path);
    const decoded = await decodeCursorFile(base, asset.bytes);
    const lowerBase = base.toLowerCase();

    let role = 'skip';
    let confidence: CursorItem['confidence'] = 'unknown';
    if (infRoleByFilename.has(lowerBase)) {
      role = infRoleByFilename.get(lowerBase)!;
      confidence = 'inf';
    } else {
      const guessed = guessRoleFromFilename(base);
      role = guessed.role;
      confidence = guessed.confidence;
    }

    const f0 = decoded.frames[0];
    const defaultSpot = ROLES_BY_ID[role]?.defaultHotspot ?? [0, 0];
    const hx = decoded.hasEmbeddedHotspot && f0.width > 1 ? f0.hotspotX / Math.max(1, f0.width - 1) : defaultSpot[0];
    const hy = decoded.hasEmbeddedHotspot && f0.height > 1 ? f0.hotspotY / Math.max(1, f0.height - 1) : defaultSpot[1];

    items.push({
      id: nextItemId(),
      name: base,
      role,
      format: decoded.format,
      confidence,
      frames: decoded.frames,
      rawBytes: asset.bytes,
      rawSvgText: decoded.rawSvgText,
      hotspotX: Math.min(1, Math.max(0, hx)),
      hotspotY: Math.min(1, Math.max(0, hy)),
      keepEmbeddedHotspot: decoded.hasEmbeddedHotspot,
      previewUrl: rgbaToDataUrl(f0.rgba, f0.width, f0.height),
    });
  }

  if (items.length === 1 && items[0].role === 'skip') {
    items[0].role = 'default';
    items[0].confidence = 'single';
  } else if (items.length === 2) {
    const r0 = items[0].role;
    const r1 = items[1].role;
    const pairEligible = [r0, r1].every((r) => r === 'default' || r === 'pointer' || r === 'skip');
    if (pairEligible) {
      if (r0 === r1) {
        // Avoid silently colliding both files into the same slot (leaving the other empty).
        items[0].role = 'default';
        items[0].confidence = 'pair';
        items[1].role = 'pointer';
        items[1].confidence = 'pair';
      } else if (r0 === 'default' && r1 === 'skip') {
        items[1].role = 'pointer';
        items[1].confidence = 'pair';
      } else if (r1 === 'default' && r0 === 'skip') {
        items[0].role = 'pointer';
        items[0].confidence = 'pair';
      } else if (r0 === 'pointer' && r1 === 'skip') {
        items[1].role = 'default';
        items[1].confidence = 'pair';
      } else if (r1 === 'pointer' && r0 === 'skip') {
        items[0].role = 'default';
        items[0].confidence = 'pair';
      }
    }
  }

  const detectedMode: StudioMode = items.length <= 2 ? 'two' : 'import';
  const note =
    infRoleByFilename.size > 0
      ? `Mapped ${items.filter((i) => i.confidence === 'inf').length} of ${items.length} files via Install.inf.`
      : items.length <= 2
        ? `Detected a ${items.length}-cursor pair — loaded into 2 Images mode.`
        : `Imported ${items.length} files — review role mapping below.`;

  return {
    items,
    detectedMode,
    suggestedSettings: suggestedName ? { name: suggestedName, title: suggestedName.replace(/[-_]+/g, ' ') } : undefined,
    note,
  };
}

export function buildCssCursorSnippet(
  cursors: {
    default?: { dataUrl: string; hxPx: number; hyPx: number };
    pointer?: { dataUrl: string; hxPx: number; hyPx: number };
  },
): string {
  const lines: string[] = [];
  if (cursors.default) {
    lines.push(
      `html, body {\n  cursor: url("${cursors.default.dataUrl}") ${Math.round(cursors.default.hxPx)} ${Math.round(cursors.default.hyPx)}, auto;\n}`,
    );
  }
  if (cursors.pointer) {
    lines.push(
      `a, button, [role="button"] {\n  cursor: url("${cursors.pointer.dataUrl}") ${Math.round(cursors.pointer.hxPx)} ${Math.round(cursors.pointer.hyPx)}, pointer;\n}`,
    );
  }
  return lines.join('\n\n') || '/* Upload a cursor image to generate CSS rules. */';
}

export function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}
