/**
 * Minimal POSIX USTAR / GNU LongLink tar reader plus native gzip decompression
 * so remote Linux cursor archives (.tar.gz / .tgz / .tar) unpack in browser memory.
 */

export interface TarExtractedFile {
  path: string;
  bytes: Uint8Array;
}

const MAX_TAR_FILES = 512;
const MAX_TAR_BYTES = 128 * 1024 * 1024;

function readCString(bytes: Uint8Array, start: number, len: number): string {
  let end = start;
  const max = Math.min(bytes.length, start + len);
  while (end < max && bytes[end] !== 0) end += 1;
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(start, end));
}

function parseOctal(bytes: Uint8Array, start: number, len: number): number {
  const str = readCString(bytes, start, len).trim();
  if (!str) return 0;
  const n = parseInt(str, 8);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

export function untarSync(tarBytes: Uint8Array): TarExtractedFile[] {
  const files: TarExtractedFile[] = [];
  let pos = 0;
  let totalOut = 0;
  let pendingLongName: string | null = null;

  while (pos + 512 <= tarBytes.length) {
    // End of archive is signaled by zeroed 512-byte header blocks.
    let allZero = true;
    for (let i = 0; i < 512; i += 1) {
      if (tarBytes[pos + i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) break;

    const rawName = readCString(tarBytes, pos, 100);
    const size = parseOctal(tarBytes, pos + 124, 12);
    const typeFlag = String.fromCharCode(tarBytes[pos + 156]);
    const prefix = readCString(tarBytes, pos + 345, 155);
    const dataStart = pos + 512;
    const dataEnd = dataStart + size;
    const nextPos = dataStart + Math.ceil(size / 512) * 512;

    if (dataEnd > tarBytes.length) {
      throw new Error('Truncated tar archive.');
    }

    if (typeFlag === 'L') {
      pendingLongName = readCString(tarBytes, dataStart, size).trim();
      pos = nextPos;
      continue;
    }

    let fullPath = pendingLongName ?? (prefix ? `${prefix}/${rawName}` : rawName);
    pendingLongName = null;
    fullPath = fullPath.replace(/\\/g, '/').replace(/^\.\//, '');

    if (
      (typeFlag === '0' || typeFlag === '\0') &&
      fullPath &&
      !fullPath.endsWith('/') &&
      !fullPath.startsWith('/') &&
      !fullPath.includes('..')
    ) {
      totalOut += size;
      if (files.length >= MAX_TAR_FILES) {
        throw new Error(`Archive exceeds the ${MAX_TAR_FILES}-file limit.`);
      }
      if (totalOut > MAX_TAR_BYTES) {
        throw new Error('Archive exceeds the 128 MB extracted size limit.');
      }
      files.push({
        path: fullPath,
        bytes: tarBytes.slice(dataStart, dataEnd),
      });
    }

    pos = nextPos;
  }

  return files;
}

export async function gunzipAndUntar(gzBytes: Uint8Array): Promise<TarExtractedFile[]> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser cannot decompress .tar.gz archives. Download a .zip instead.');
  }
  const stream = new Blob([gzBytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
  const tarBuf = await new Response(stream).arrayBuffer();
  return untarSync(new Uint8Array(tarBuf));
}
