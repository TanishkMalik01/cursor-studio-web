import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { guessRoleFromFilename } from '../../data/aliases';
import { decodeAni, decodeCur, encodeCurDib } from '../curAniParser';
import { buildHlcArchive, buildManifestHl } from '../hyprcursorWriter';
import { decodeTextAuto, parseWindowsInf } from '../infParser';
import { buildTar } from '../tarGzWriter';
import { encodeXCursor } from '../xcursorWriter';

function solidRgba(w: number, h: number, r: number, g: number, b: number, a: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i += 1) {
    out[i * 4] = r;
    out[i * 4 + 1] = g;
    out[i * 4 + 2] = b;
    out[i * 4 + 3] = a;
  }
  return out;
}

describe('xcursorWriter', () => {
  it('writes valid Xcur magic, TOC, hotspot, delay, and premultiplied BGRA pixels', () => {
    const rgba = solidRgba(2, 2, 200, 100, 50, 128);
    const bytes = encodeXCursor([
      { size: 24, width: 2, height: 2, hotspotX: 1, hotspotY: 0, delayMs: 80, rgba },
    ]);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe('Xcur');
    expect(dv.getUint32(4, true)).toBe(16);
    expect(dv.getUint32(8, true)).toBe(0x10000);
    expect(dv.getUint32(12, true)).toBe(1);

    // TOC entry
    expect(dv.getUint32(16, true)).toBe(0xfffd0002);
    expect(dv.getUint32(20, true)).toBe(24);
    const off = dv.getUint32(24, true);
    expect(off).toBe(28);

    // Image header
    expect(dv.getUint32(off + 16, true)).toBe(2);
    expect(dv.getUint32(off + 20, true)).toBe(2);
    expect(dv.getUint32(off + 24, true)).toBe(1);
    expect(dv.getUint32(off + 28, true)).toBe(0);
    expect(dv.getUint32(off + 32, true)).toBe(80);

    // Premultiplied BGRA
    const px = off + 36;
    expect(bytes[px]).toBe(Math.floor((50 * 128 + 127) / 255));
    expect(bytes[px + 1]).toBe(Math.floor((100 * 128 + 127) / 255));
    expect(bytes[px + 2]).toBe(Math.floor((200 * 128 + 127) / 255));
    expect(bytes[px + 3]).toBe(128);
  });
});

describe('curAniParser', () => {
  it('round-trips a 32-bit DIB .cur preserving pixels and hotspot', async () => {
    const rgba = solidRgba(4, 4, 209, 67, 42, 255);
    // Make top-right pixel transparent
    rgba[3 * 4 + 3] = 0;
    const cur = encodeCurDib({
      width: 4,
      height: 4,
      rgba,
      hotspotX: 2,
      hotspotY: 1,
      delayMs: 50,
    });
    const decoded = await decodeCur(cur);
    expect(decoded).toHaveLength(1);
    expect(decoded[0].width).toBe(4);
    expect(decoded[0].height).toBe(4);
    expect(decoded[0].hotspotX).toBe(2);
    expect(decoded[0].hotspotY).toBe(1);
    expect(Array.from(decoded[0].rgba.slice(0, 4))).toEqual([209, 67, 42, 255]);
    expect(decoded[0].rgba[3 * 4 + 3]).toBe(0);
  });

  it('decodes a synthetic RIFF/ACON .ani with rate and seq chunks', async () => {
    const f0 = encodeCurDib({ width: 2, height: 2, rgba: solidRgba(2, 2, 10, 20, 30, 255), hotspotX: 0, hotspotY: 0, delayMs: 50 });
    const f1 = encodeCurDib({ width: 2, height: 2, rgba: solidRgba(2, 2, 200, 10, 10, 255), hotspotX: 1, hotspotY: 1, delayMs: 50 });

    const chunk = (id: string, data: Uint8Array): Uint8Array => {
      const pad = data.length & 1;
      const out = new Uint8Array(8 + data.length + pad);
      for (let i = 0; i < 4; i += 1) out[i] = id.charCodeAt(i);
      new DataView(out.buffer).setUint32(4, data.length, true);
      out.set(data, 8);
      return out;
    };

    const u32 = (vals: number[]): Uint8Array => {
      const out = new Uint8Array(vals.length * 4);
      const dv = new DataView(out.buffer);
      vals.forEach((v, i) => dv.setUint32(i * 4, v, true));
      return out;
    };

    const concat = (parts: Uint8Array[]): Uint8Array => {
      const len = parts.reduce((acc, p) => acc + p.length, 0);
      const out = new Uint8Array(len);
      let pos = 0;
      for (const p of parts) {
        out.set(p, pos);
        pos += p.length;
      }
      return out;
    };

    const anih = chunk('anih', u32([36, 2, 2, 2, 2, 32, 1, 6, 1]));
    const rate = chunk('rate', u32([6, 12]));
    const seq = chunk('seq ', u32([1, 0]));
    const framBody = concat([
      new TextEncoder().encode('fram'),
      chunk('icon', f0),
      chunk('icon', f1),
    ]);
    const list = chunk('LIST', framBody);
    const body = concat([new TextEncoder().encode('ACON'), anih, rate, seq, list]);
    const riff = chunk('RIFF', body);

    const decoded = await decodeAni(riff);
    expect(decoded).toHaveLength(2);
    expect(decoded[0].rgba[0]).toBe(200); // seq puts frame 1 first
    expect(decoded[0].delayMs).toBe(100); // 6 jiffies = 100ms
    expect(decoded[1].rgba[0]).toBe(10);
    expect(decoded[1].delayMs).toBe(200); // 12 jiffies = 200ms
  });
});

describe('infParser', () => {
  it('handles UTF-16LE BOM, AddReg Schemes, and [Strings] fallback', () => {
    const inf = [
      '[Version]',
      'signature="$CHICAGO$"',
      '[DefaultInstall]',
      'AddReg = Scheme.Reg',
      '[Scheme.Reg]',
      'HKCU,"Control Panel\\Cursors\\Schemes","Demo",,"%10%\\normal.cur,%10%\\help.cur,,,,,,,,,,,,,%10%\\link.ani"',
      '[Strings]',
      'busy = "spinner.ani"',
    ].join('\r\n');

    const utf16 = new Uint8Array(2 + inf.length * 2);
    utf16[0] = 0xff;
    utf16[1] = 0xfe;
    for (let i = 0; i < inf.length; i += 1) {
      utf16[2 + i * 2] = inf.charCodeAt(i);
      utf16[2 + i * 2 + 1] = 0;
    }

    const map = parseWindowsInf(decodeTextAuto(utf16));
    expect(map.default).toBe('normal.cur');
    expect(map.help).toBe('help.cur');
    expect(map.pointer).toBe('link.ani');
    expect(map.wait).toBe('spinner.ani');
  });

  it('preserves blank slots inside sparse [Scheme.Cur]', () => {
    const inf = [
      '[Scheme.Cur]',
      'arrow.cur',
      '',
      '',
      'busy.ani',
    ].join('\n');
    const map = parseWindowsInf(inf);
    expect(map.default).toBe('arrow.cur');
    expect(map.wait).toBe('busy.ani');
    expect(map.help).toBeUndefined();
  });
});

describe('guessRoleFromFilename', () => {
  it('does not confuse normal.png with not-allowed', () => {
    expect(guessRoleFromFilename('normal.png').role).toBe('default');
    expect(guessRoleFromFilename('link.cur').role).toBe('pointer');
    expect(guessRoleFromFilename('no.cur').role).toBe('not-allowed');
    expect(guessRoleFromFilename('working_in_bg.ani').role).toBe('progress');
  });
});

describe('tarGzWriter', () => {
  it('builds valid POSIX USTAR headers with checksums and symlink entries', () => {
    const tar = buildTar([
      { type: 'dir', path: 'Demo' },
      { type: 'file', path: 'Demo/index.theme', data: new TextEncoder().encode('[Icon Theme]\n') },
      { type: 'symlink', path: 'Demo/cursors/arrow', target: 'left_ptr' },
    ]);
    expect(tar.length % 512).toBe(0);
    // Validate checksum of symlink header (block 3: dir=0, fileHdr=1, fileData=2, symlink=3)
    const sym = tar.subarray(3 * 512, 4 * 512);
    expect(String.fromCharCode(sym[156])).toBe('2');
    const linkName = new TextDecoder().decode(sym.subarray(157, 165));
    expect(linkName).toBe('left_ptr');
    expect(String.fromCharCode(...sym.subarray(257, 262))).toBe('ustar');

    const storedOct = new TextDecoder().decode(sym.subarray(148, 154)).trim();
    const storedSum = parseInt(storedOct, 8);
    const copy = new Uint8Array(sym);
    copy.fill(0x20, 148, 156);
    const computedSum = copy.reduce((acc, b) => acc + b, 0);
    expect(computedSum).toBe(storedSum);
  });
});

describe('hyprcursorWriter', () => {
  it('produces valid .hlc zip with meta.hl and vector SVG support', () => {
    const hlc = buildHlcArchive({
      canonical: 'left_ptr',
      aliases: ['arrow', 'default', 'left_ptr'],
      hotspotX: 0.125,
      hotspotY: 0.25,
      scaling: 'bilinear',
      images: [],
      rawSvg: { filename: 'left_ptr.svg', content: '<svg></svg>' },
    });
    const unzipped = unzipSync(hlc);
    const meta = new TextDecoder().decode(unzipped['meta.hl']);
    expect(meta).toContain('resize_algorithm = bilinear');
    expect(meta).toContain('hotspot_x = 0.125');
    expect(meta).toContain('hotspot_y = 0.250');
    expect(meta).toContain('define_override = arrow');
    expect(meta).not.toContain('define_override = left_ptr');
    expect(meta).toContain('define_size = 0, left_ptr.svg');
    expect(new TextDecoder().decode(unzipped['left_ptr.svg'])).toBe('<svg></svg>');

    const manifest = buildManifestHl('Demo', 'Test description');
    expect(manifest).toContain('cursors_directory = hyprcursors');
  });
});
