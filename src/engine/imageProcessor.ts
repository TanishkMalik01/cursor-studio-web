/**
 * Browser image/GIF/SVG decoder, background remover, alpha trimmer, FX pipeline,
 * hotspot coordinate transformer, and built-in sample vector cursors.
 */

import { decompressFrames, parseGIF } from 'gifuct-js';
import type { BgRemoveMode, CursorItem, DecodedFrame, ScalingMode, StudioSettings } from '../types';
import { decodeAni, decodeCur } from './curAniParser';

export interface ProcessedCursor {
  frames: DecodedFrame[];
  hotspotX: number; // normalized [0..1]
  hotspotY: number; // normalized [0..1]
  canKeepRawSvg: boolean;
}

function getFileExt(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
}

function mimeForExt(ext: string): string {
  switch (ext) {
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
    case 'bmp':
      return 'image/bmp';
    case 'svg':
      return 'image/svg+xml';
    case 'gif':
      return 'image/gif';
    default:
      return 'image/png';
  }
}

export function createCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

async function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode image file.'));
    img.src = src;
  });
}

export async function decodeBlobToRgba(
  bytes: Uint8Array,
  mime: string,
  svgTargetSize?: number,
): Promise<{ width: number; height: number; rgba: Uint8ClampedArray }> {
  const blob = new Blob([bytes as BlobPart], { type: mime });
  const url = URL.createObjectURL(blob);
  try {
    const img = await loadImageElement(url);
    let w = img.naturalWidth || 256;
    let h = img.naturalHeight || 256;
    if (svgTargetSize && (w < svgTargetSize || h < svgTargetSize || mime === 'image/svg+xml')) {
      const scale = svgTargetSize / Math.max(w, h);
      w = Math.max(1, Math.round(w * scale));
      h = Math.max(1, Math.round(h * scale));
    } else if (Math.max(w, h) > 1024) {
      const scale = 1024 / Math.max(w, h);
      w = Math.max(1, Math.round(w * scale));
      h = Math.max(1, Math.round(h * scale));
    }
    const canvas = createCanvas(w, h);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Canvas 2D context unavailable.');
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const imageData = ctx.getImageData(0, 0, w, h);
    return { width: w, height: h, rgba: imageData.data };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function decodeGifBytes(bytes: Uint8Array): DecodedFrame[] {
  const gif = parseGIF(bytes.slice().buffer);
  const rawFrames = decompressFrames(gif, true);
  if (rawFrames.length === 0) {
    throw new Error('GIF contains no readable frames.');
  }

  const width = gif.lsd.width || rawFrames[0].dims.width;
  const height = gif.lsd.height || rawFrames[0].dims.height;

  const compCanvas = createCanvas(width, height);
  const compCtx = compCanvas.getContext('2d', { willReadFrequently: true });
  if (!compCtx) throw new Error('Canvas 2D context unavailable.');

  const patchCanvas = createCanvas(width, height);
  const patchCtx = patchCanvas.getContext('2d');
  if (!patchCtx) throw new Error('Canvas 2D context unavailable.');

  const out: DecodedFrame[] = [];
  let prevBackup: ImageData | null = null;

  for (const frame of rawFrames) {
    if (frame.disposalType === 3) {
      prevBackup = compCtx.getImageData(0, 0, width, height);
    }

    const { left, top, width: fw, height: fh } = frame.dims;
    if (fw > 0 && fh > 0) {
      patchCanvas.width = fw;
      patchCanvas.height = fh;
      const patchImg = new ImageData(new Uint8ClampedArray(frame.patch), fw, fh);
      patchCtx.putImageData(patchImg, 0, 0);
      compCtx.drawImage(patchCanvas, left, top);
    }

    const snapshot = compCtx.getImageData(0, 0, width, height);
    out.push({
      width,
      height,
      rgba: new Uint8ClampedArray(snapshot.data),
      hotspotX: 0,
      hotspotY: 0,
      delayMs: Math.max(20, frame.delay || 100),
    });

    if (frame.disposalType === 2) {
      compCtx.clearRect(left, top, fw, fh);
    } else if (frame.disposalType === 3 && prevBackup) {
      compCtx.putImageData(prevBackup, 0, 0);
    }
  }

  return out;
}

export async function decodeCursorFile(
  fileName: string,
  bytes: Uint8Array,
): Promise<{
  frames: DecodedFrame[];
  format: string;
  rawSvgText?: string;
  hasEmbeddedHotspot: boolean;
}> {
  const ext = getFileExt(fileName);
  const pngDecoder = (pngBytes: Uint8Array) => decodeBlobToRgba(pngBytes, 'image/png');

  if (ext === 'cur' || ext === 'ico') {
    const frames = await decodeCur(bytes, pngDecoder);
    return { frames, format: ext, hasEmbeddedHotspot: ext === 'cur' };
  }
  if (ext === 'ani') {
    const frames = await decodeAni(bytes, pngDecoder);
    return { frames, format: 'ani', hasEmbeddedHotspot: true };
  }
  if (ext === 'gif') {
    const frames = decodeGifBytes(bytes);
    return { frames, format: 'gif', hasEmbeddedHotspot: false };
  }
  if (ext === 'svg') {
    const rawSvgText = new TextDecoder('utf-8').decode(bytes);
    const decoded = await decodeBlobToRgba(bytes, 'image/svg+xml', 256);
    return {
      frames: [{ ...decoded, hotspotX: 0, hotspotY: 0, delayMs: 50 }],
      format: 'svg',
      rawSvgText,
      hasEmbeddedHotspot: false,
    };
  }

  const decoded = await decodeBlobToRgba(bytes, mimeForExt(ext));
  return {
    frames: [{ ...decoded, hotspotX: 0, hotspotY: 0, delayMs: 50 }],
    format: ext || 'png',
    hasEmbeddedHotspot: false,
  };
}

export function rgbaToDataUrl(rgba: Uint8ClampedArray, width: number, height: number): string {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  const data = new ImageData(new Uint8ClampedArray(rgba), width, height);
  ctx.putImageData(data, 0, 0);
  return canvas.toDataURL('image/png');
}

export async function rgbaToPngBytes(rgba: Uint8ClampedArray, width: number, height: number): Promise<Uint8Array> {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable.');
  const data = new ImageData(new Uint8ClampedArray(rgba), width, height);
  ctx.putImageData(data, 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Failed to encode PNG.');
  return new Uint8Array(await blob.arrayBuffer());
}

function colorDist(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number): number {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function sampleCornerColor(rgba: Uint8ClampedArray, w: number, h: number): [number, number, number] {
  const corners = [
    0,
    (w - 1) * 4,
    (h - 1) * w * 4,
    ((h - 1) * w + (w - 1)) * 4,
  ];
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let count = 0;
  for (const idx of corners) {
    if (rgba[idx + 3] > 20) {
      rSum += rgba[idx];
      gSum += rgba[idx + 1];
      bSum += rgba[idx + 2];
      count += 1;
    }
  }
  if (count === 0) return [rgba[0], rgba[1], rgba[2]];
  return [Math.round(rSum / count), Math.round(gSum / count), Math.round(bSum / count)];
}

export function applyBackgroundRemoval(
  frame: DecodedFrame,
  mode: BgRemoveMode,
  tolerance: number,
  seedColor?: [number, number, number],
): DecodedFrame {
  if (mode === 'none') return frame;
  const { width: w, height: h } = frame;
  const out = new Uint8ClampedArray(frame.rgba);
  const [sr, sg, sb] = seedColor ?? sampleCornerColor(out, w, h);
  const tol = Math.max(2, Math.min(180, tolerance * 1.45));

  if (mode === 'color-key') {
    for (let i = 0; i < out.length; i += 4) {
      if (out[i + 3] === 0) continue;
      const d = colorDist(out[i], out[i + 1], out[i + 2], sr, sg, sb);
      if (d <= tol) {
        out[i + 3] = 0;
      } else if (d <= tol + 18) {
        const alphaScale = (d - tol) / 18;
        out[i + 3] = Math.round(out[i + 3] * alphaScale);
      }
    }
    return { ...frame, rgba: out };
  }

  // edge-flood BFS from all image edges
  const visited = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0;
  let tail = 0;

  const tryPush = (x: number, y: number) => {
    const p = y * w + x;
    if (visited[p]) return;
    visited[p] = 1;
    const i = p * 4;
    if (out[i + 3] === 0) {
      queue[tail++] = p;
      return;
    }
    const d = colorDist(out[i], out[i + 1], out[i + 2], sr, sg, sb);
    if (d <= tol) {
      out[i + 3] = 0;
      queue[tail++] = p;
    }
  };

  for (let x = 0; x < w; x += 1) {
    tryPush(x, 0);
    if (h > 1) tryPush(x, h - 1);
  }
  for (let y = 1; y < h - 1; y += 1) {
    tryPush(0, y);
    if (w > 1) tryPush(w - 1, y);
  }

  while (head < tail) {
    const p = queue[head++];
    const x = p % w;
    const y = (p - x) / w;
    if (x > 0) tryPush(x - 1, y);
    if (x + 1 < w) tryPush(x + 1, y);
    if (y > 0) tryPush(x, y - 1);
    if (y + 1 < h) tryPush(x, y + 1);
  }

  // Soft 1px feather on pixels touching removed background.
  const copy = new Uint8ClampedArray(out);
  for (let y = 1; y < h - 1; y += 1) {
    for (let x = 1; x < w - 1; x += 1) {
      const p = y * w + x;
      const i = p * 4;
      if (copy[i + 3] === 0) continue;
      const neighborRemoved =
        copy[i - 4 + 3] === 0 ||
        copy[i + 4 + 3] === 0 ||
        copy[i - w * 4 + 3] === 0 ||
        copy[i + w * 4 + 3] === 0;
      if (neighborRemoved) {
        const d = colorDist(copy[i], copy[i + 1], copy[i + 2], sr, sg, sb);
        if (d <= tol + 24) {
          out[i + 3] = Math.round(copy[i + 3] * Math.max(0.15, (d - tol) / 24));
        }
      }
    }
  }

  return { ...frame, rgba: out };
}

export function transformHotspot(
  hx: number,
  hy: number,
  flipX: boolean,
  rotateDeg: number,
): [number, number] {
  let x = flipX ? 1 - hx : hx;
  let y = hy;
  const deg = ((rotateDeg % 360) + 360) % 360;
  if (deg === 90) {
    [x, y] = [1 - y, x];
  } else if (deg === 180) {
    [x, y] = [1 - x, 1 - y];
  } else if (deg === 270) {
    [x, y] = [y, 1 - x];
  }
  return [Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y))];
}

function flipAndRotateFrame(frame: DecodedFrame, flipX: boolean, rotateDeg: number): DecodedFrame {
  const deg = ((rotateDeg % 360) + 360) % 360;
  if (!flipX && deg === 0) return frame;

  const { width: w, height: h, rgba } = frame;
  const outW = deg === 90 || deg === 270 ? h : w;
  const outH = deg === 90 || deg === 270 ? w : h;
  const out = new Uint8ClampedArray(outW * outH * 4);

  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const fx = flipX ? w - 1 - x : x;
      const fy = y;
      let dx = fx;
      let dy = fy;
      if (deg === 90) {
        dx = h - 1 - fy;
        dy = fx;
      } else if (deg === 180) {
        dx = w - 1 - fx;
        dy = h - 1 - fy;
      } else if (deg === 270) {
        dx = fy;
        dy = w - 1 - fx;
      }
      const sIdx = (y * w + x) * 4;
      const dIdx = (dy * outW + dx) * 4;
      out[dIdx] = rgba[sIdx];
      out[dIdx + 1] = rgba[sIdx + 1];
      out[dIdx + 2] = rgba[sIdx + 2];
      out[dIdx + 3] = rgba[sIdx + 3];
    }
  }

  return { ...frame, width: outW, height: outH, rgba: out };
}

function computeUnionBbox(frames: DecodedFrame[]): [number, number, number, number] | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -1;
  let maxY = -1;
  for (const frame of frames) {
    const { width: w, height: h, rgba } = frame;
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        if (rgba[(y * w + x) * 4 + 3] > 8) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }
  }
  if (maxX < minX || maxY < minY) return null;
  return [minX, minY, maxX + 1, maxY + 1];
}

function cropFrame(frame: DecodedFrame, x0: number, y0: number, x1: number, y1: number): DecodedFrame {
  const cw = x1 - x0;
  const ch = y1 - y0;
  const out = new Uint8ClampedArray(cw * ch * 4);
  for (let y = 0; y < ch; y += 1) {
    const srcStart = ((y0 + y) * frame.width + x0) * 4;
    const dstStart = y * cw * 4;
    out.set(frame.rgba.subarray(srcStart, srcStart + cw * 4), dstStart);
  }
  return { ...frame, width: cw, height: ch, rgba: out };
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const n = parseInt(clean.length === 3 ? clean.replace(/(.)/g, '$1$1') : clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function applyOutline(frame: DecodedFrame, hexColor: string, radius: number): DecodedFrame {
  const { width: w, height: h, rgba } = frame;
  const [or, og, ob] = hexToRgb(hexColor);
  const out = new Uint8ClampedArray(rgba.length);
  const r2 = radius * radius;

  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const idx = (y * w + x) * 4;
      const srcA = rgba[idx + 3];
      let maxNeighborA = 0;
      for (let dy = -radius; dy <= radius; dy += 1) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -radius; dx <= radius; dx += 1) {
          if (dx * dx + dy * dy > r2) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          const na = rgba[(ny * w + nx) * 4 + 3];
          if (na > maxNeighborA) maxNeighborA = na;
        }
      }
      if (srcA === 255 || maxNeighborA === 0) {
        out[idx] = rgba[idx];
        out[idx + 1] = rgba[idx + 1];
        out[idx + 2] = rgba[idx + 2];
        out[idx + 3] = srcA;
      } else {
        // Composite source over outline color
        const sa = srcA / 255;
        const da = maxNeighborA / 255;
        const oa = sa + da * (1 - sa);
        out[idx] = Math.round((rgba[idx] * sa + or * da * (1 - sa)) / oa);
        out[idx + 1] = Math.round((rgba[idx + 1] * sa + og * da * (1 - sa)) / oa);
        out[idx + 2] = Math.round((rgba[idx + 2] * sa + ob * da * (1 - sa)) / oa);
        out[idx + 3] = Math.round(oa * 255);
      }
    }
  }
  return { ...frame, rgba: out };
}

function applyDropShadow(frame: DecodedFrame, targetCanvasSize: number): DecodedFrame {
  const { width: w, height: h, rgba } = frame;
  const srcCanvas = createCanvas(w, h);
  const srcCtx = srcCanvas.getContext('2d');
  if (!srcCtx) return frame;
  srcCtx.putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0);

  const outCanvas = createCanvas(w, h);
  const outCtx = outCanvas.getContext('2d', { willReadFrequently: true });
  if (!outCtx) return frame;

  const scale = targetCanvasSize / 64;
  outCtx.save();
  outCtx.shadowColor = 'rgba(0, 0, 0, 0.36)';
  outCtx.shadowBlur = Math.max(2, Math.round(2.5 * scale));
  outCtx.shadowOffsetX = Math.max(1, Math.round(1.5 * scale));
  outCtx.shadowOffsetY = Math.max(1, Math.round(2 * scale));
  outCtx.drawImage(srcCanvas, 0, 0);
  outCtx.restore();

  const data = outCtx.getImageData(0, 0, w, h).data;
  return { ...frame, rgba: data };
}

function letterboxToSquare(
  frame: DecodedFrame,
  squareSize: number,
  paddingPx: number,
  scaling: ScalingMode,
): { frame: DecodedFrame; drawX: number; drawY: number; drawW: number; drawH: number } {
  const inner = Math.max(1, squareSize - paddingPx * 2);
  const scale = inner / Math.max(frame.width, frame.height);
  const drawW = Math.max(1, Math.round(frame.width * scale));
  const drawH = Math.max(1, Math.round(frame.height * scale));
  const drawX = Math.round((squareSize - drawW) / 2);
  const drawY = Math.round((squareSize - drawH) / 2);

  const srcCanvas = createCanvas(frame.width, frame.height);
  const srcCtx = srcCanvas.getContext('2d');
  if (!srcCtx) {
    return {
      frame: { ...frame, width: squareSize, height: squareSize, rgba: new Uint8ClampedArray(squareSize * squareSize * 4) },
      drawX,
      drawY,
      drawW,
      drawH,
    };
  }
  srcCtx.putImageData(new ImageData(new Uint8ClampedArray(frame.rgba), frame.width, frame.height), 0, 0);

  const outCanvas = createCanvas(squareSize, squareSize);
  const outCtx = outCanvas.getContext('2d', { willReadFrequently: true });
  if (!outCtx) {
    return {
      frame: { ...frame, width: squareSize, height: squareSize, rgba: new Uint8ClampedArray(squareSize * squareSize * 4) },
      drawX,
      drawY,
      drawW,
      drawH,
    };
  }
  outCtx.imageSmoothingEnabled = scaling !== 'nearest';
  outCtx.imageSmoothingQuality = 'high';
  outCtx.drawImage(srcCanvas, drawX, drawY, drawW, drawH);

  return {
    frame: {
      width: squareSize,
      height: squareSize,
      rgba: outCtx.getImageData(0, 0, squareSize, squareSize).data,
      hotspotX: 0,
      hotspotY: 0,
      delayMs: frame.delayMs,
    },
    drawX,
    drawY,
    drawW,
    drawH,
  };
}

export function processCursorItem(
  item: CursorItem,
  settings: StudioSettings,
  baseSize = 256,
): ProcessedCursor {
  const canKeepRawSvg =
    item.format === 'svg' &&
    Boolean(item.rawSvgText) &&
    settings.bgRemove === 'none' &&
    !settings.trimAlpha &&
    settings.paddingPct === 0 &&
    settings.rotateDeg === 0 &&
    !settings.flipX &&
    !settings.dropShadow &&
    !settings.outlineEnabled;

  // Use frame 0's border color as consistent seed across all animation frames.
  const seedColor =
    settings.bgRemove !== 'none' && item.frames.length > 0
      ? sampleCornerColor(item.frames[0].rgba, item.frames[0].width, item.frames[0].height)
      : undefined;

  let frames = item.frames.map((f) =>
    applyBackgroundRemoval(f, settings.bgRemove, settings.bgTolerance, seedColor),
  );

  const [rotHx, rotHy] = transformHotspot(item.hotspotX, item.hotspotY, settings.flipX, settings.rotateDeg);
  frames = frames.map((f) => flipAndRotateFrame(f, settings.flipX, settings.rotateDeg));

  let hx = rotHx;
  let hy = rotHy;

  if (settings.trimAlpha) {
    const bbox = computeUnionBbox(frames);
    if (bbox) {
      const [x0, y0, x1, y1] = bbox;
      const origW = frames[0].width;
      const origH = frames[0].height;
      const cropW = x1 - x0;
      const cropH = y1 - y0;
      hx = (hx * origW - x0) / cropW;
      hy = (hy * origH - y0) / cropH;
      hx = Math.min(1, Math.max(0, hx));
      hy = Math.min(1, Math.max(0, hy));
      frames = frames.map((f) => cropFrame(f, x0, y0, x1, y1));
    }
  }

  const effectMarginPct =
    (settings.outlineEnabled ? 0.04 : 0) + (settings.dropShadow ? 0.05 : 0);
  const padPx = Math.round(baseSize * (settings.paddingPct / 100 + effectMarginPct));

  let drawRect = { drawX: 0, drawY: 0, drawW: baseSize, drawH: baseSize };
  const squared = frames.map((f, idx) => {
    const res = letterboxToSquare(f, baseSize, padPx, settings.scaling);
    if (idx === 0) drawRect = res;
    let outFrame = res.frame;
    if (settings.outlineEnabled) {
      const radius = Math.max(2, Math.round(baseSize / 64));
      outFrame = applyOutline(outFrame, settings.outlineColor, radius);
    }
    if (settings.dropShadow) {
      outFrame = applyDropShadow(outFrame, baseSize);
    }
    return outFrame;
  });

  const finalHx = (drawRect.drawX + hx * drawRect.drawW) / baseSize;
  const finalHy = (drawRect.drawY + hy * drawRect.drawH) / baseSize;

  return {
    frames: squared.map((f) => ({
      ...f,
      hotspotX: finalHx * baseSize,
      hotspotY: finalHy * baseSize,
    })),
    hotspotX: Math.min(1, Math.max(0, finalHx)),
    hotspotY: Math.min(1, Math.max(0, finalHy)),
    canKeepRawSvg,
  };
}

export function renderSquareFramesAtSize(
  processed: ProcessedCursor,
  size: number,
  scaling: ScalingMode,
): Array<{ size: number; width: number; height: number; hotspotX: number; hotspotY: number; delayMs: number; rgba: Uint8ClampedArray }> {
  const hx = processed.hotspotX * (size - 1);
  const hy = processed.hotspotY * (size - 1);

  return processed.frames.map((frame) => {
    if (frame.width === size && frame.height === size) {
      return {
        size,
        width: size,
        height: size,
        hotspotX: hx,
        hotspotY: hy,
        delayMs: frame.delayMs,
        rgba: frame.rgba,
      };
    }

    const srcCanvas = createCanvas(frame.width, frame.height);
    const srcCtx = srcCanvas.getContext('2d');
    if (!srcCtx) {
      throw new Error('Canvas 2D context unavailable.');
    }
    srcCtx.putImageData(new ImageData(new Uint8ClampedArray(frame.rgba), frame.width, frame.height), 0, 0);

    // Step-down halving produces crisper downscales than a single giant leap.
    let currentCanvas = srcCanvas;
    if (scaling !== 'nearest' && frame.width > size * 2) {
      let curW = frame.width;
      while (curW > size * 2) {
        const nextW = Math.max(size, Math.floor(curW / 2));
        const nextCanvas = createCanvas(nextW, nextW);
        const nextCtx = nextCanvas.getContext('2d');
        if (!nextCtx) break;
        nextCtx.imageSmoothingEnabled = true;
        nextCtx.imageSmoothingQuality = 'high';
        nextCtx.drawImage(currentCanvas, 0, 0, nextW, nextW);
        currentCanvas = nextCanvas;
        curW = nextW;
      }
    }

    const outCanvas = createCanvas(size, size);
    const outCtx = outCanvas.getContext('2d', { willReadFrequently: true });
    if (!outCtx) throw new Error('Canvas 2D context unavailable.');
    outCtx.imageSmoothingEnabled = scaling !== 'nearest';
    outCtx.imageSmoothingQuality = 'high';
    outCtx.drawImage(currentCanvas, 0, 0, size, size);

    return {
      size,
      width: size,
      height: size,
      hotspotX: hx,
      hotspotY: hy,
      delayMs: frame.delayMs,
      rgba: outCtx.getImageData(0, 0, size, size).data,
    };
  });
}

const SAMPLE_ARROW_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
  <path d="M18 14 L18 106 L44 82 L64 114 L80 105 L61 73 L98 73 Z"
        fill="#151514" stroke="#F7F5F0" stroke-width="6" stroke-linejoin="round"/>
  <circle cx="24" cy="24" r="5" fill="#D1432A"/>
</svg>`;

const SAMPLE_HAND_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
  <path d="M44 18 C39 18 35 22 35 28 L35 66 L26 57 C21 52 14 53 11 58 C8 63 10 70 15 75 L41 104 C47 110 54 114 63 114 L82 114 C97 114 108 102 108 86 L108 58 C108 51 102 46 95 46 C92 46 89 47 87 49 C85 43 80 39 74 39 C70 39 67 41 65 43 C63 39 59 36 53 36 L53 28 C53 22 49 18 44 18 Z"
        fill="#151514" stroke="#F7F5F0" stroke-width="5.5" stroke-linejoin="round"/>
  <circle cx="44" cy="28" r="5.5" fill="#D1432A"/>
</svg>`;

export async function buildSampleCursors(): Promise<CursorItem[]> {
  const enc = new TextEncoder();
  const arrowBytes = enc.encode(SAMPLE_ARROW_SVG);
  const handBytes = enc.encode(SAMPLE_HAND_SVG);
  const arrow = await decodeCursorFile('sample-arrow.svg', arrowBytes);
  const hand = await decodeCursorFile('sample-hand.svg', handBytes);

  return [
    {
      id: 'sample-default',
      name: 'sample-arrow.svg',
      role: 'default',
      format: 'svg',
      confidence: 'pair',
      frames: arrow.frames,
      rawBytes: arrowBytes,
      rawSvgText: SAMPLE_ARROW_SVG,
      hotspotX: 0.14,
      hotspotY: 0.11,
      keepEmbeddedHotspot: false,
      previewUrl: rgbaToDataUrl(arrow.frames[0].rgba, arrow.frames[0].width, arrow.frames[0].height),
    },
    {
      id: 'sample-pointer',
      name: 'sample-hand.svg',
      role: 'pointer',
      format: 'svg',
      confidence: 'pair',
      frames: hand.frames,
      rawBytes: handBytes,
      rawSvgText: SAMPLE_HAND_SVG,
      hotspotX: 0.34,
      hotspotY: 0.14,
      keepEmbeddedHotspot: false,
      previewUrl: rgbaToDataUrl(hand.frames[0].rgba, hand.frames[0].width, hand.frames[0].height),
    },
  ];
}
