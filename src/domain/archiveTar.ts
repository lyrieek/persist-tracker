import type { ArchiveEntryInput, ByteReader } from "./archive";

const BLOCK_SIZE = 512;
const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

function readCString(buf: Uint8Array, start: number, len: number): string {
  let end = start;
  const max = Math.min(buf.length, start + len);
  while (end < max && buf[end] !== 0) end++;
  return utf8Decoder.decode(buf.subarray(start, end));
}

function parseOctal(buf: Uint8Array, start: number, len: number): number {
  const raw = readCString(buf, start, len).trim();
  if (!raw) return 0;
  const val = Number.parseInt(raw, 8);
  return Number.isFinite(val) && val >= 0 ? val : 0;
}

function parseTarSize(buf: Uint8Array, start: number, len: number): number {
  // GNU base-256 extension for files >= 8 GiB (high bit set on first byte).
  if ((buf[start]! & 0x80) !== 0) {
    let val = buf[start]! & 0x7f;
    for (let i = 1; i < len; i++) {
      val = val * 256 + buf[start + i]!;
    }
    return Number.isFinite(val) && val >= 0 ? val : 0;
  }
  return parseOctal(buf, start, len);
}

function isZeroBlock(buf: Uint8Array): boolean {
  for (const b of buf) {
    if (b !== 0) return false;
  }
  return true;
}

function verifyTarChecksum(block: Uint8Array): boolean {
  if (block.length < BLOCK_SIZE) return false;
  const expected = parseOctal(block, 148, 8);
  if (expected === 0 && isZeroBlock(block)) return false;

  let unsignedSum = 0;
  for (let i = 0; i < BLOCK_SIZE; i++) {
    // Checksum field (148..155) is treated as ASCII spaces (0x20).
    unsignedSum += i >= 148 && i < 156 ? 0x20 : block[i]!;
  }
  return unsignedSum === expected;
}

function parsePaxRecords(data: Uint8Array): { path?: string; size?: number; mtime?: number } {
  const text = utf8Decoder.decode(data);
  const out: { path?: string; size?: number; mtime?: number } = {};
  let pos = 0;
  while (pos < text.length) {
    const space = text.indexOf(" ", pos);
    if (space === -1) break;
    const len = Math.trunc(Number(text.slice(pos, space)));
    if (!Number.isFinite(len) || len <= 0) break;
    const record = text.slice(space + 1, pos + len);
    pos += len;
    const eq = record.indexOf("=");
    if (eq === -1) continue;
    const key = record.slice(0, eq);
    const val = record.slice(eq + 1).replace(/\n$/, "");
    if (key === "path") out.path = val;
    else if (key === "size") {
      const n = Number(val);
      if (Number.isFinite(n) && n >= 0) out.size = n;
    } else if (key === "mtime") {
      const sec = Number(val);
      if (Number.isFinite(sec) && sec >= 0) out.mtime = Math.round(sec * 1000);
    }
  }
  return out;
}

/** Check whether a 512-byte buffer looks like a valid TAR header block. */
export function isTarHeader(block: Uint8Array): boolean {
  if (block.length < BLOCK_SIZE) return false;
  const magic = readCString(block, 257, 6);
  if (magic === "ustar" || magic === "ustar ") return true;
  return verifyTarChecksum(block);
}

const ENTRY_TYPE_FLAGS = new Set(["0", "\0", "5", "7"]);
const SKIP_TYPE_FLAGS = new Set(["K", "g", "V"]);

/**
 * Parse TAR entry metadata using random-access `ByteReader`.
 * Skips file payloads without reading them into memory.
 */
export async function readTarEntries(reader: ByteReader): Promise<ArchiveEntryInput[]> {
  if (reader.size < BLOCK_SIZE) {
    throw new Error("Invalid TAR archive: file too small");
  }

  const entries: ArchiveEntryInput[] = [];
  let offset = 0;
  let nextLongName: string | undefined;
  let nextPax: { path?: string; size?: number; mtime?: number } | undefined;
  let validatedFirst = false;

  while (offset + BLOCK_SIZE <= reader.size) {
    const header = await reader.read(offset, BLOCK_SIZE);
    if (header.length < BLOCK_SIZE) break;

    if (isZeroBlock(header)) {
      if (!validatedFirst) throw new Error("Invalid TAR archive: empty header");
      break;
    }

    if (!validatedFirst) {
      if (!isTarHeader(header)) throw new Error("Invalid TAR archive: bad header checksum");
      validatedFirst = true;
    } else if (!verifyTarChecksum(header)) {
      break;
    }

    offset += BLOCK_SIZE;

    const rawName = readCString(header, 0, 100);
    const prefix = readCString(header, 345, 155);
    const typeFlag = String.fromCodePoint(header[156]!);
    const size = nextPax?.size ?? parseTarSize(header, 124, 12);
    const paddedDataSize = Math.ceil(size / BLOCK_SIZE) * BLOCK_SIZE;

    if ((typeFlag === "L" || typeFlag === "x") && size > 0 && size <= 1024 * 1024) {
      const payload = await reader.read(offset, size);
      if (typeFlag === "L") nextLongName = readCString(payload, 0, payload.length);
      else nextPax = parsePaxRecords(payload);
      offset += paddedDataSize;
      continue;
    }

    if (SKIP_TYPE_FLAGS.has(typeFlag)) {
      nextLongName = undefined;
      nextPax = undefined;
      offset += paddedDataSize;
      continue;
    }

    const basePath = prefix ? `${prefix}/${rawName}` : rawName;
    const path = nextPax?.path ?? nextLongName ?? basePath;
    const mtime = nextPax?.mtime ?? parseOctal(header, 136, 12) * 1000;
    nextLongName = undefined;
    nextPax = undefined;

    if (ENTRY_TYPE_FLAGS.has(typeFlag)) {
      const isDir = typeFlag === "5" || path.endsWith("/");
      entries.push({ path, isDir, size: isDir ? 0 : size, mtime });
    }

    offset += paddedDataSize;
  }

  return entries;
}
