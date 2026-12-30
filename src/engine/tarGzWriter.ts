/**
 * Minimal POSIX USTAR tar builder preserving real symlinks (typeflag = '2'),
 * compressed natively with the browser's CompressionStream('gzip').
 */

export type TarEntry =
  | { type: 'dir'; path: string }
  | { type: 'file'; path: string; data: Uint8Array; mode?: number }
  | { type: 'symlink'; path: string; target: string };

const encoder = new TextEncoder();

function writeString(header: Uint8Array, offset: number, length: number, value: string): void {
  const bytes = encoder.encode(value);
  header.set(bytes.subarray(0, length), offset);
}

function writeOctal(header: Uint8Array, offset: number, length: number, value: number): void {
  const str = value.toString(8).padStart(length - 1, '0') + '\0';
  writeString(header, offset, length, str);
}

function buildHeader(entry: TarEntry): Uint8Array {
  const header = new Uint8Array(512);
  let name = entry.path;
  let prefix = '';

  if (encoder.encode(name).length > 100) {
    const slash = name.lastIndexOf('/');
    if (slash > 0) {
      prefix = name.slice(0, slash);
      name = name.slice(slash + 1);
    }
  }

  writeString(header, 0, 100, name);
  const mode = entry.type === 'dir' ? 0o755 : entry.type === 'symlink' ? 0o777 : (entry.mode ?? 0o644);
  writeOctal(header, 100, 8, mode);
  writeOctal(header, 108, 8, 1000);
  writeOctal(header, 116, 8, 1000);
  writeOctal(header, 124, 12, entry.type === 'file' ? entry.data.length : 0);
  writeOctal(header, 136, 12, Math.floor(Date.now() / 1000));
  // Checksum field filled with spaces during calculation.
  header.fill(0x20, 148, 156);
  header[156] = entry.type === 'dir' ? 0x35 : entry.type === 'symlink' ? 0x32 : 0x30;
  if (entry.type === 'symlink') {
    writeString(header, 157, 100, entry.target);
  }
  writeString(header, 257, 6, 'ustar\0');
  writeString(header, 263, 2, '00');
  if (prefix) {
    writeString(header, 345, 155, prefix);
  }

  let sum = 0;
  for (let i = 0; i < 512; i += 1) {
    sum += header[i];
  }
  const chk = sum.toString(8).padStart(6, '0') + '\0 ';
  writeString(header, 148, 8, chk);
  return header;
}

export function buildTar(entries: TarEntry[]): Uint8Array {
  const parts: Uint8Array[] = [];
  let total = 0;

  for (const entry of entries) {
    const hdr = buildHeader(entry);
    parts.push(hdr);
    total += hdr.length;
    if (entry.type === 'file' && entry.data.length > 0) {
      parts.push(entry.data);
      total += entry.data.length;
      const rem = entry.data.length % 512;
      if (rem !== 0) {
        const pad = new Uint8Array(512 - rem);
        parts.push(pad);
        total += pad.length;
      }
    }
  }

  // Two 512-byte zero blocks terminate a tar archive.
  parts.push(new Uint8Array(1024));
  total += 1024;

  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of parts) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

export async function buildTarGz(entries: TarEntry[]): Promise<Blob> {
  const tar = buildTar(entries);
  if (typeof CompressionStream === 'undefined') {
    throw new Error('This browser does not support native gzip compression. Use the .zip export instead.');
  }
  const stream = new Blob([tar as BlobPart]).stream().pipeThrough(new CompressionStream('gzip'));
  const gz = await new Response(stream).arrayBuffer();
  return new Blob([gz], { type: 'application/gzip' });
}
