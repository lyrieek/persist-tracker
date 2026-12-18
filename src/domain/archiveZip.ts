import type { ArchiveEntryInput, ByteReader } from "./archive";

const EOCD_SIG = 0x06054b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const CD_HEADER_SIG = 0x02014b50;
const MAX_EOCD_SEARCH = 65_535 + 22;

const utf8Decoder = new TextDecoder("utf-8", { fatal: false });
const latin1Decoder = new TextDecoder("latin1");

function readUint64LE(view: DataView, offset: number): number {
  const lo = view.getUint32(offset, true);
  const hi = view.getUint32(offset + 4, true);
  return hi * 0x1_0000_0000 + lo;
}

function dosDateTimeToMs(dosTime: number, dosDate: number): number {
  if (dosDate === 0 && dosTime === 0) return 0;
  const sec = (dosTime & 0x1f) * 2;
  const min = (dosTime >> 5) & 0x3f;
  const hour = (dosTime >> 11) & 0x1f;
  const day = dosDate & 0x1f;
  const month = ((dosDate >> 5) & 0x0f) - 1;
  const year = ((dosDate >> 9) & 0x7f) + 1980;
  if (day === 0 || month < 0 || month > 11) return 0;
  return Date.UTC(year, month, day, hour, min, sec);
}

function parseZip64Extra(buf: Uint8Array, uncompressed32: number, compressed32: number): number {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let pos = 0;
  while (pos + 4 <= buf.byteLength) {
    const id = view.getUint16(pos, true);
    const len = view.getUint16(pos + 2, true);
    pos += 4;
    if (id === 0x0001 && pos + len <= buf.byteLength) {
      let fieldPos = pos;
      if (uncompressed32 === 0xffffffff && fieldPos + 8 <= pos + len) {
        return readUint64LE(view, fieldPos);
      }
      if (compressed32 === 0xffffffff) fieldPos += 8;
      void fieldPos;
    }
    pos += len;
  }
  return uncompressed32;
}

/**
 * Parse ZIP Central Directory metadata using random-access `ByteReader`.
 * Reads only the EOCD + Central Directory without decompressing any file contents.
 */
export async function readZipEntries(reader: ByteReader): Promise<ArchiveEntryInput[]> {
  if (reader.size < 22) {
    throw new Error("Invalid ZIP archive: file too small");
  }

  const tailLen = Math.min(reader.size, MAX_EOCD_SEARCH);
  const tailOffset = reader.size - tailLen;
  const tail = await reader.read(tailOffset, tailLen);
  const tailView = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);

  let eocdLocalOffset = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tailView.getUint32(i, true) === EOCD_SIG) {
      const commentLen = tailView.getUint16(i + 20, true);
      if (i + 22 + commentLen <= tail.byteLength) {
        eocdLocalOffset = i;
        break;
      }
    }
  }
  if (eocdLocalOffset === -1) {
    throw new Error("Invalid ZIP archive: EOCD not found");
  }

  let cdSize = tailView.getUint32(eocdLocalOffset + 12, true);
  let cdOffset = tailView.getUint32(eocdLocalOffset + 16, true);
  const eocdAbsOffset = tailOffset + eocdLocalOffset;

  // Check for Zip64 EOCD Locator immediately before EOCD.
  if (eocdAbsOffset >= 20 && (cdSize === 0xffffffff || cdOffset === 0xffffffff)) {
    const locBuf = eocdLocalOffset >= 20 ? tail.subarray(eocdLocalOffset - 20, eocdLocalOffset) : await reader.read(eocdAbsOffset - 20, 20);
    const locView = new DataView(locBuf.buffer, locBuf.byteOffset, locBuf.byteLength);
    if (locView.getUint32(0, true) === ZIP64_LOCATOR_SIG) {
      const zip64EocdOffset = readUint64LE(locView, 8);
      const z64Buf = await reader.read(zip64EocdOffset, 56);
      if (z64Buf.byteLength >= 56) {
        const z64View = new DataView(z64Buf.buffer, z64Buf.byteOffset, z64Buf.byteLength);
        if (z64View.getUint32(0, true) === ZIP64_EOCD_SIG) {
          cdSize = readUint64LE(z64View, 40);
          cdOffset = readUint64LE(z64View, 48);
        }
      }
    }
  }

  if (cdSize === 0) return [];
  if (cdOffset + cdSize > reader.size) {
    throw new Error("Invalid ZIP archive: Central Directory out of bounds");
  }

  const cd = await reader.read(cdOffset, cdSize);
  const cdView = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
  const entries: ArchiveEntryInput[] = [];

  let pos = 0;
  while (pos + 46 <= cd.byteLength) {
    if (cdView.getUint32(pos, true) !== CD_HEADER_SIG) {
      throw new Error("Invalid ZIP archive: corrupt Central Directory entry");
    }

    const flags = cdView.getUint16(pos + 8, true);
    const dosTime = cdView.getUint16(pos + 12, true);
    const dosDate = cdView.getUint16(pos + 14, true);
    const compressed32 = cdView.getUint32(pos + 20, true);
    const uncompressed32 = cdView.getUint32(pos + 24, true);
    const nameLen = cdView.getUint16(pos + 28, true);
    const extraLen = cdView.getUint16(pos + 30, true);
    const commentLen = cdView.getUint16(pos + 32, true);
    const externalAttrs = cdView.getUint32(pos + 38, true);

    const nameStart = pos + 46;
    const extraStart = nameStart + nameLen;
    const nextPos = extraStart + extraLen + commentLen;
    if (nextPos > cd.byteLength) break;

    const nameBytes = cd.subarray(nameStart, nameStart + nameLen);
    const isUtf8 = (flags & 0x0800) !== 0;
    const name = (isUtf8 ? utf8Decoder : latin1Decoder).decode(nameBytes);

    let size = uncompressed32;
    if (uncompressed32 === 0xffffffff && extraLen > 0) {
      size = parseZip64Extra(cd.subarray(extraStart, extraStart + extraLen), uncompressed32, compressed32);
    }

    const isDir = name.endsWith("/") || (externalAttrs & 0x10) !== 0;
    entries.push({
      path: name,
      isDir,
      size: isDir ? 0 : size,
      mtime: dosDateTimeToMs(dosTime, dosDate),
    });

    pos = nextPos;
  }

  return entries;
}
