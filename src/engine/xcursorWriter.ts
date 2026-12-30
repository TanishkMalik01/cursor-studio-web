/**
 * Pure TypeScript XCursor binary encoder.
 * Layout matches Xlib / win2xcur.writer.to_x11 / cursor_studio.py byte-for-byte:
 *   - 16-byte file header ("Xcur", 16, 0x10000, ntoc)
 *   - ntoc * 12-byte TOC entries (0xFFFD0002, nominalSize, fileOffset)
 *   - Per-chunk 36-byte image header + premultiplied BGRA pixels
 */

const XCUR_HEADER_SIZE = 16;
const XCUR_VERSION = 0x10000;
const XCUR_CHUNK_IMAGE = 0xfffd0002;
const XCUR_IMAGE_HEADER_SIZE = 36;

export interface XCursorInputFrame {
  size: number;
  width: number;
  height: number;
  hotspotX: number;
  hotspotY: number;
  delayMs: number;
  /** Straight RGBA pixel bytes (width * height * 4). */
  rgba: Uint8ClampedArray;
}

export function premultiplyRgbaToBgra(rgba: Uint8ClampedArray): Uint8Array {
  const out = new Uint8Array(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const a = rgba[i + 3];
    if (a === 0) {
      out[i] = 0;
      out[i + 1] = 0;
      out[i + 2] = 0;
      out[i + 3] = 0;
    } else if (a === 255) {
      out[i] = b;
      out[i + 1] = g;
      out[i + 2] = r;
      out[i + 3] = 255;
    } else {
      out[i] = (b * a + 127) / 255;
      out[i + 1] = (g * a + 127) / 255;
      out[i + 2] = (r * a + 127) / 255;
      out[i + 3] = a;
    }
  }
  return out;
}

export function encodeXCursor(frames: XCursorInputFrame[]): Uint8Array {
  if (frames.length === 0) {
    throw new Error('Cannot encode an empty XCursor.');
  }
  const chunks: Array<{ size: number; bytes: Uint8Array }> = [];
  let payloadTotal = 0;

  for (const frame of frames) {
    const bgra = premultiplyRgbaToBgra(frame.rgba);
    const chunk = new Uint8Array(XCUR_IMAGE_HEADER_SIZE + bgra.length);
    const dv = new DataView(chunk.buffer);
    dv.setUint32(0, XCUR_IMAGE_HEADER_SIZE, true);
    dv.setUint32(4, XCUR_CHUNK_IMAGE, true);
    dv.setUint32(8, frame.size, true);
    dv.setUint32(12, 1, true); // version
    dv.setUint32(16, frame.width, true);
    dv.setUint32(20, frame.height, true);
    dv.setUint32(24, Math.min(Math.max(0, Math.round(frame.hotspotX)), Math.max(0, frame.width - 1)), true);
    dv.setUint32(28, Math.min(Math.max(0, Math.round(frame.hotspotY)), Math.max(0, frame.height - 1)), true);
    dv.setUint32(32, Math.max(1, Math.round(frame.delayMs)), true);
    chunk.set(bgra, XCUR_IMAGE_HEADER_SIZE);
    chunks.push({ size: frame.size, bytes: chunk });
    payloadTotal += chunk.length;
  }

  const tocSize = chunks.length * 12;
  const totalSize = XCUR_HEADER_SIZE + tocSize + payloadTotal;
  const out = new Uint8Array(totalSize);
  const dv = new DataView(out.buffer);

  // Magic "Xcur"
  out[0] = 0x58;
  out[1] = 0x63;
  out[2] = 0x75;
  out[3] = 0x72;
  dv.setUint32(4, XCUR_HEADER_SIZE, true);
  dv.setUint32(8, XCUR_VERSION, true);
  dv.setUint32(12, chunks.length, true);

  let dataOffset = XCUR_HEADER_SIZE + tocSize;
  let tocOffset = XCUR_HEADER_SIZE;
  for (const chunk of chunks) {
    dv.setUint32(tocOffset, XCUR_CHUNK_IMAGE, true);
    dv.setUint32(tocOffset + 4, chunk.size, true);
    dv.setUint32(tocOffset + 8, dataOffset, true);
    out.set(chunk.bytes, dataOffset);
    tocOffset += 12;
    dataOffset += chunk.bytes.length;
  }

  return out;
}
