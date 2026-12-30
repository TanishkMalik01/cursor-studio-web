/**
 * Pure TypeScript decoder for Windows .cur / .ico and animated .ani (RIFF/ACON) files,
 * plus single-frame .cur encoders (PNG-in-CUR and 32-bit DIB-in-CUR).
 */

import type { DecodedFrame } from '../types';

export type PngDecoderFn = (
  pngBytes: Uint8Array,
) => Promise<{ width: number; height: number; rgba: Uint8ClampedArray }>;

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function isPngBytes(data: Uint8Array): boolean {
  if (data.length < 8) return false;
  for (let i = 0; i < 8; i += 1) {
    if (data[i] !== PNG_MAGIC[i]) return false;
  }
  return true;
}

interface DirEntry {
  width: number;
  height: number;
  hotspotX: number;
  hotspotY: number;
  bitCount: number;
  size: number;
  offset: number;
  isCur: boolean;
}

function readIconDir(bytes: Uint8Array): DirEntry[] {
  if (bytes.length < 6) {
    throw new Error('File is too small to be a valid .cur/.ico cursor.');
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const reserved = dv.getUint16(0, true);
  const type = dv.getUint16(2, true);
  const count = dv.getUint16(4, true);

  if (reserved !== 0 || (type !== 1 && type !== 2) || count === 0) {
    throw new Error('Invalid .cur/.ico header.');
  }
  if (bytes.length < 6 + count * 16) {
    throw new Error('Truncated .cur/.ico directory table.');
  }

  const isCur = type === 2;
  const entries: DirEntry[] = [];
  for (let i = 0; i < count; i += 1) {
    const base = 6 + i * 16;
    const rawW = bytes[base];
    const rawH = bytes[base + 1];
    const width = rawW === 0 ? 256 : rawW;
    const height = rawH === 0 ? 256 : rawH;
    const hotspotX = isCur ? dv.getUint16(base + 4, true) : 0;
    const hotspotY = isCur ? dv.getUint16(base + 6, true) : 0;
    const bitCount = dv.getUint16(base + 6, true);
    const size = dv.getUint32(base + 8, true);
    const offset = dv.getUint32(base + 12, true);
    if (offset + size > bytes.length || size === 0) {
      continue;
    }
    entries.push({
      width,
      height,
      hotspotX,
      hotspotY,
      bitCount: isCur ? 32 : bitCount,
      size,
      offset,
      isCur,
    });
  }
  if (entries.length === 0) {
    throw new Error('No readable image entries found in cursor file.');
  }
  return entries;
}

function entryScore(entry: DirEntry, bytes: Uint8Array): [number, number] {
  const payload = bytes.subarray(entry.offset, entry.offset + entry.size);
  let width = entry.width;
  let height = entry.height;
  let bpp = entry.bitCount;

  if (isPngBytes(payload) && payload.length >= 24) {
    const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    width = dv.getUint32(16, false) || width;
    height = dv.getUint32(20, false) || height;
    bpp = 32;
  } else if (payload.length >= 40) {
    const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    const biSize = dv.getUint32(0, true);
    if (biSize >= 40) {
      width = Math.abs(dv.getInt32(4, true)) || width;
      height = Math.floor(Math.abs(dv.getInt32(8, true)) / 2) || height;
      bpp = dv.getUint16(14, true) || bpp;
    }
  }
  return [width * height, bpp];
}

export function decodeDibFrame(payload: Uint8Array, hotspotX: number, hotspotY: number): DecodedFrame {
  if (payload.length < 40) {
    throw new Error('Truncated DIB bitmap header inside cursor.');
  }
  const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const biSize = dv.getUint32(0, true);
  if (biSize < 40 || biSize > payload.length) {
    throw new Error(`Unsupported DIB header size: ${biSize}`);
  }
  const width = dv.getInt32(4, true);
  const rawHeight = dv.getInt32(8, true);
  const topDown = rawHeight < 0;
  const height = Math.floor(Math.abs(rawHeight) / 2);
  const bitCount = dv.getUint16(14, true);
  const compression = dv.getUint32(16, true);
  const clrUsed = dv.getUint32(32, true);

  if (width <= 0 || height <= 0 || width > 1024 || height > 1024) {
    throw new Error(`Invalid cursor dimensions: ${width}x${height}`);
  }
  if (compression !== 0 && !(compression === 3 && bitCount === 32)) {
    throw new Error(`Unsupported DIB compression: ${compression}`);
  }

  let cursorOffset = biSize;
  if (compression === 3 && bitCount === 32) {
    cursorOffset += 12;
  }

  let paletteEntries = 0;
  if (bitCount <= 8) {
    paletteEntries = clrUsed > 0 ? clrUsed : 1 << bitCount;
  }
  const paletteOffset = cursorOffset;
  cursorOffset += paletteEntries * 4;

  const xorStride = Math.floor((width * bitCount + 31) / 32) * 4;
  const andStride = Math.floor((width + 31) / 32) * 4;
  const xorOffset = cursorOffset;
  const andOffset = xorOffset + xorStride * height;

  if (xorOffset + xorStride * height > payload.length) {
    throw new Error('Truncated XOR bitmap payload inside cursor.');
  }
  const hasAndMask = andOffset + andStride * height <= payload.length;

  const rgba = new Uint8ClampedArray(width * height * 4);
  let sawNonZeroAlpha = false;

  for (let y = 0; y < height; y += 1) {
    const srcRow = xorOffset + y * xorStride;
    const dstY = topDown ? y : height - 1 - y;
    const andRow = andOffset + y * andStride;

    for (let x = 0; x < width; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 255;

      if (bitCount === 32) {
        const idx = srcRow + x * 4;
        b = payload[idx];
        g = payload[idx + 1];
        r = payload[idx + 2];
        a = payload[idx + 3];
        if (a !== 0) sawNonZeroAlpha = true;
      } else if (bitCount === 24) {
        const idx = srcRow + x * 3;
        b = payload[idx];
        g = payload[idx + 1];
        r = payload[idx + 2];
      } else if (bitCount === 8) {
        const pIdx = payload[srcRow + x];
        if (pIdx < paletteEntries) {
          const base = paletteOffset + pIdx * 4;
          b = payload[base];
          g = payload[base + 1];
          r = payload[base + 2];
        }
      } else if (bitCount === 4) {
        const byte = payload[srcRow + (x >> 1)];
        const pIdx = (x & 1) === 0 ? (byte >> 4) & 0x0f : byte & 0x0f;
        if (pIdx < paletteEntries) {
          const base = paletteOffset + pIdx * 4;
          b = payload[base];
          g = payload[base + 1];
          r = payload[base + 2];
        }
      } else if (bitCount === 1) {
        const byte = payload[srcRow + (x >> 3)];
        const pIdx = (byte >> (7 - (x & 7))) & 1;
        if (pIdx < paletteEntries) {
          const base = paletteOffset + pIdx * 4;
          b = payload[base];
          g = payload[base + 1];
          r = payload[base + 2];
        }
      } else {
        throw new Error(`Unsupported .cur bit depth: ${bitCount}`);
      }

      if (bitCount !== 32 && hasAndMask) {
        const maskByte = payload[andRow + (x >> 3)];
        const masked = ((maskByte >> (7 - (x & 7))) & 1) === 1;
        if (masked) a = 0;
      }

      const outIdx = (dstY * width + x) * 4;
      rgba[outIdx] = r;
      rgba[outIdx + 1] = g;
      rgba[outIdx + 2] = b;
      rgba[outIdx + 3] = a;
    }
  }

  // Legacy 32-bit cursors often store alpha=0 everywhere and rely on the AND mask.
  if (bitCount === 32 && !sawNonZeroAlpha && hasAndMask) {
    for (let y = 0; y < height; y += 1) {
      const dstY = topDown ? y : height - 1 - y;
      const andRow = andOffset + y * andStride;
      for (let x = 0; x < width; x += 1) {
        const maskByte = payload[andRow + (x >> 3)];
        const masked = ((maskByte >> (7 - (x & 7))) & 1) === 1;
        const outIdx = (dstY * width + x) * 4;
        rgba[outIdx + 3] = masked ? 0 : 255;
      }
    }
  }

  return {
    width,
    height,
    rgba,
    hotspotX: Math.min(Math.max(0, hotspotX), Math.max(0, width - 1)),
    hotspotY: Math.min(Math.max(0, hotspotY), Math.max(0, height - 1)),
    delayMs: 50,
  };
}

function pickBestEntry(entries: DirEntry[], bytes: Uint8Array): DirEntry {
  let best = entries[0];
  let bestScore = entryScore(best, bytes);
  for (let i = 1; i < entries.length; i += 1) {
    const score = entryScore(entries[i], bytes);
    if (score[0] > bestScore[0] || (score[0] === bestScore[0] && score[1] > bestScore[1])) {
      best = entries[i];
      bestScore = score;
    }
  }
  return best;
}

export async function decodeCur(bytes: Uint8Array, pngDecoder?: PngDecoderFn): Promise<DecodedFrame[]> {
  const entries = readIconDir(bytes);
  const best = pickBestEntry(entries, bytes);
  const payload = bytes.subarray(best.offset, best.offset + best.size);

  if (isPngBytes(payload)) {
    if (!pngDecoder) {
      throw new Error('Embedded PNG inside .cur requires a PNG decoder.');
    }
    const decoded = await pngDecoder(payload);
    return [
      {
        width: decoded.width,
        height: decoded.height,
        rgba: decoded.rgba,
        hotspotX: Math.min(Math.max(0, best.hotspotX), Math.max(0, decoded.width - 1)),
        hotspotY: Math.min(Math.max(0, best.hotspotY), Math.max(0, decoded.height - 1)),
        delayMs: 50,
      },
    ];
  }

  return [decodeDibFrame(payload, best.hotspotX, best.hotspotY)];
}

function readFourCC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
}

export async function decodeAni(bytes: Uint8Array, pngDecoder?: PngDecoderFn): Promise<DecodedFrame[]> {
  if (bytes.length < 12 || readFourCC(bytes, 0) !== 'RIFF' || readFourCC(bytes, 8) !== 'ACON') {
    throw new Error('File is not a valid Windows RIFF/ACON .ani cursor.');
  }

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const riffEnd = Math.min(bytes.length, 8 + dv.getUint32(4, true));

  let defaultJiffies = 4;
  let rates: number[] = [];
  let seq: number[] = [];
  const rawFrames: Uint8Array[] = [];

  const parseChunks = (start: number, end: number): void => {
    let pos = start;
    while (pos + 8 <= end) {
      const id = readFourCC(bytes, pos);
      const size = dv.getUint32(pos + 4, true);
      const dataStart = pos + 8;
      const dataEnd = Math.min(end, dataStart + size);

      if (id === 'LIST' && dataStart + 4 <= dataEnd) {
        const listType = readFourCC(bytes, dataStart);
        if (listType === 'fram') {
          parseChunks(dataStart + 4, dataEnd);
        }
      } else if (id === 'anih' && size >= 32) {
        const dispRate = dv.getUint32(dataStart + 28, true);
        if (dispRate > 0) defaultJiffies = dispRate;
      } else if (id === 'rate') {
        const count = Math.floor(size / 4);
        rates = [];
        for (let i = 0; i < count; i += 1) {
          rates.push(dv.getUint32(dataStart + i * 4, true));
        }
      } else if (id === 'seq ') {
        const count = Math.floor(size / 4);
        seq = [];
        for (let i = 0; i < count; i += 1) {
          seq.push(dv.getUint32(dataStart + i * 4, true));
        }
      } else if (id === 'icon') {
        rawFrames.push(bytes.subarray(dataStart, dataEnd));
      }

      pos = dataStart + size + (size & 1);
    }
  };

  parseChunks(12, riffEnd);

  if (rawFrames.length === 0) {
    throw new Error('No animation frames found inside .ani cursor.');
  }

  const decodedRaw: DecodedFrame[] = [];
  for (const frameBytes of rawFrames) {
    const frames = await decodeCur(frameBytes, pngDecoder);
    decodedRaw.push(frames[0]);
  }

  const steps = seq.length > 0 ? seq : decodedRaw.map((_f, idx) => idx);
  const output: DecodedFrame[] = [];
  for (let i = 0; i < steps.length; i += 1) {
    const frameIdx = steps[i];
    if (frameIdx >= decodedRaw.length) continue;
    const base = decodedRaw[frameIdx];
    const jiffies = rates[i] && rates[i] > 0 ? rates[i] : defaultJiffies;
    const delayMs = Math.max(16, Math.round((jiffies * 1000) / 60));
    output.push({
      width: base.width,
      height: base.height,
      rgba: new Uint8ClampedArray(base.rgba),
      hotspotX: base.hotspotX,
      hotspotY: base.hotspotY,
      delayMs,
    });
  }

  if (output.length === 0) {
    throw new Error('No valid animation sequence steps inside .ani cursor.');
  }
  return output;
}

/**
 * Encode a single-frame PNG-in-CUR binary suitable for Windows downloads.
 */
export function encodeCurPng(width: number, height: number, hotspotX: number, hotspotY: number, pngBytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(22 + pngBytes.length);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, 0, true); // reserved
  dv.setUint16(2, 2, true); // type = CUR
  dv.setUint16(4, 1, true); // count = 1

  out[6] = width >= 256 ? 0 : width;
  out[7] = height >= 256 ? 0 : height;
  out[8] = 0; // palette count
  out[9] = 0; // reserved
  dv.setUint16(10, Math.min(Math.max(0, Math.round(hotspotX)), Math.max(0, width - 1)), true);
  dv.setUint16(12, Math.min(Math.max(0, Math.round(hotspotY)), Math.max(0, height - 1)), true);
  dv.setUint32(14, pngBytes.length, true);
  dv.setUint32(18, 22, true);
  out.set(pngBytes, 22);
  return out;
}

/**
 * Encode a single-frame 32-bit BGRA DIB + AND mask .cur binary (universally supported, lossless).
 */
export function encodeCurDib(frame: DecodedFrame): Uint8Array {
  const { width, height, rgba, hotspotX, hotspotY } = frame;
  const xorSize = width * height * 4;
  const andStride = Math.floor((width + 31) / 32) * 4;
  const andSize = andStride * height;
  const dibSize = 40 + xorSize + andSize;

  const out = new Uint8Array(22 + dibSize);
  const dv = new DataView(out.buffer);

  // ICONDIR
  dv.setUint16(0, 0, true);
  dv.setUint16(2, 2, true); // CUR
  dv.setUint16(4, 1, true);

  // ICONDIRENTRY
  out[6] = width >= 256 ? 0 : width;
  out[7] = height >= 256 ? 0 : height;
  dv.setUint16(10, Math.min(Math.max(0, Math.round(hotspotX)), Math.max(0, width - 1)), true);
  dv.setUint16(12, Math.min(Math.max(0, Math.round(hotspotY)), Math.max(0, height - 1)), true);
  dv.setUint32(14, dibSize, true);
  dv.setUint32(18, 22, true);

  // BITMAPINFOHEADER
  const hOff = 22;
  dv.setUint32(hOff, 40, true);
  dv.setInt32(hOff + 4, width, true);
  dv.setInt32(hOff + 8, height * 2, true);
  dv.setUint16(hOff + 12, 1, true); // planes
  dv.setUint16(hOff + 14, 32, true); // bitCount
  dv.setUint32(hOff + 16, 0, true); // BI_RGB
  dv.setUint32(hOff + 20, xorSize + andSize, true);

  const xorOff = hOff + 40;
  const andOff = xorOff + xorSize;

  for (let y = 0; y < height; y += 1) {
    const srcY = height - 1 - y;
    const dstRow = xorOff + y * width * 4;
    const andRow = andOff + y * andStride;

    for (let x = 0; x < width; x += 1) {
      const sIdx = (srcY * width + x) * 4;
      const dIdx = dstRow + x * 4;
      const r = rgba[sIdx];
      const g = rgba[sIdx + 1];
      const b = rgba[sIdx + 2];
      const a = rgba[sIdx + 3];
      out[dIdx] = b;
      out[dIdx + 1] = g;
      out[dIdx + 2] = r;
      out[dIdx + 3] = a;

      if (a < 16) {
        out[andRow + (x >> 3)] |= 1 << (7 - (x & 7));
      }
    }
  }

  return out;
}
