/**
 * Minimal ZIP reader/writer built on node:zlib.
 *
 * DSH plugins ship without install-time dependencies, so this reads and writes
 * the ZIP container itself instead of pulling in yauzl / adm-zip. Supports
 * stored (0) and deflated (8) entries, which is all a replay needs.
 *
 * Editing replay archives must be lossless: untouched entries are re-emitted
 * from their original compressed bytes (`rawEntry()` → `buildZip({ raw })`)
 * without inflating/deflating them again, so only metadata.json actually
 * changes. CRC32 is verified when reading and computed when writing.
 */

import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { deflateRawSync, inflateRawSync } from 'node:zlib';

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

/** General purpose bit 11: file name is UTF-8. */
const UTF8_FLAG = 0x0800;
const MAX_UINT16 = 0xffff;
const MAX_UINT32 = 0xffffffff;

/** Standard CRC32 (IEEE 802.3, polynomial 0xEDB88320), as used by ZIP. */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

/** Compute the ZIP CRC32 of a buffer. */
export function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** Locate the End Of Central Directory record, scanning backwards. */
function findEndOfCentralDirectory(buffer) {
  const minOffset = Math.max(0, buffer.length - 0xffff - 22);
  for (let offset = buffer.length - 22; offset >= minOffset; offset -= 1) {
    if (buffer.readUInt32LE(offset) === EOCD_SIGNATURE) return offset;
  }
  throw new Error('not a ZIP archive: end of central directory not found');
}

/**
 * Read the central directory of a ZIP held in memory.
 *
 * @param {Buffer} buffer
 * @returns {Array<{ name: string, flags: number, method: number, crc32: number, compressedSize: number, size: number, localHeaderOffset: number }>}
 */
export function readZipEntries(buffer) {
  const eocd = findEndOfCentralDirectory(buffer);
  return parseCentralDirectory(buffer, buffer.readUInt32LE(eocd + 16), buffer.readUInt16LE(eocd + 10));
}

function parseCentralDirectory(buffer, directoryOffset, entryCount) {
  const entries = [];
  let offset = directoryOffset;
  for (let i = 0; i < entryCount; i += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== CENTRAL_SIGNATURE) {
      throw new Error(`corrupt central directory at entry ${i}`);
    }
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const crc = buffer.readUInt32LE(offset + 16);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const size = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localHeaderOffset = buffer.readUInt32LE(offset + 42);
    if (compressedSize === MAX_UINT32 || size === MAX_UINT32 || localHeaderOffset === MAX_UINT32) {
      throw new Error(`ZIP64 archive entry "${buffer.toString('utf8', offset + 46, offset + 46 + nameLength)}" is not supported`);
    }
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);

    entries.push({ name, flags, method, crc32: crc, compressedSize, size, localHeaderOffset });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** Locate the compressed bytes of an entry inside the archive buffer. */
function entryDataStart(buffer, entry) {
  const offset = entry.localHeaderOffset;
  if (offset + 30 > buffer.length || buffer.readUInt32LE(offset) !== LOCAL_SIGNATURE) {
    throw new Error(`corrupt local header for ${entry.name}`);
  }
  const nameLength = buffer.readUInt16LE(offset + 26);
  const extraLength = buffer.readUInt16LE(offset + 28);
  return offset + 30 + nameLength + extraLength;
}

/** Extract one entry's bytes from a ZIP held in memory. */
export function readZipEntry(buffer, entry) {
  const dataStart = entryDataStart(buffer, entry);
  if (dataStart + entry.compressedSize > buffer.length) {
    throw new Error(`truncated entry data for ${entry.name}`);
  }
  return decodeEntryData(entry, buffer.subarray(dataStart, dataStart + entry.compressedSize));
}

function decodeEntryData(entry, raw) {
  let data;
  if (entry.method === 0) data = Buffer.from(raw);
  else if (entry.method === 8) data = inflateRawSync(raw);
  else throw new Error(`unsupported compression method ${entry.method} for ${entry.name}`);

  if (data.length !== entry.size) {
    throw new Error(`size mismatch for ${entry.name}: expected ${entry.size}, got ${data.length}`);
  }
  const actualCrc = crc32(data);
  if (actualCrc !== entry.crc32) {
    throw new Error(
      `CRC32 mismatch for ${entry.name}: expected 0x${entry.crc32.toString(16)}, got 0x${actualCrc.toString(16)}`,
    );
  }
  return data;
}

/** Read an exact byte range from a file without loading the whole file. */
function readRange(path, position, length) {
  if (length === 0) return Buffer.alloc(0);
  const fd = openSync(path, 'r');
  try {
    const buffer = Buffer.allocUnsafe(length);
    let read = 0;
    while (read < length) {
      const count = readSync(fd, buffer, read, length - read, position + read);
      if (count <= 0) throw new Error(`unexpected EOF reading ${path} at ${position + read}`);
      read += count;
    }
    return buffer;
  } finally {
    closeSync(fd);
  }
}

/** Convert a JS Date to DOS time/date fields. */
function dosDateTime(date = new Date()) {
  const year = Math.max(1980, date.getFullYear());
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const day = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time: time & MAX_UINT16, date: day & MAX_UINT16 };
}

/**
 * Build a ZIP archive in memory.
 *
 * Each entry is one of:
 *   - { name, data: Buffer|string, level?: number }
 *       New content: CRC32 is computed and the data is deflated (level 0 = stored).
 *   - { name, raw: rawEntry } where rawEntry came from `archive.rawEntry(name)`
 *       Existing content: the original compressed bytes, method, CRC32 and sizes
 *       are copied verbatim (no recompression).
 *
 * @param {Array<object>} entries
 * @returns {Buffer}
 */
export function buildZip(entries) {
  if (!Array.isArray(entries)) throw new TypeError('buildZip expects an array of entries');
  if (entries.length > MAX_UINT16) throw new Error('too many ZIP entries (max 65535)');

  const { time, date } = dosDateTime();
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const entry of entries) {
    if (!entry || typeof entry.name !== 'string' || entry.name.length === 0) {
      throw new Error('every ZIP entry needs a non-empty name');
    }
    const nameBytes = Buffer.from(entry.name, 'utf8');
    if (nameBytes.length > MAX_UINT16) throw new Error(`ZIP entry name too long: ${entry.name}`);

    let method;
    let flags;
    let crc;
    let compressed;
    let uncompressedSize;

    if (entry.raw !== undefined) {
      const raw = entry.raw;
      if (!raw || typeof raw !== 'object' || !Buffer.isBuffer(raw.data)) {
        throw new Error(`raw entry "${entry.name}" must come from archive.rawEntry()`);
      }
      method = raw.method;
      flags = 0; // we always write sizes in the local header (no data descriptor)
      crc = raw.crc32 >>> 0;
      compressed = raw.data;
      uncompressedSize = raw.size;
      if (!Number.isInteger(raw.compressedSize) || raw.compressedSize !== compressed.length) {
        throw new Error(`raw entry "${entry.name}" has inconsistent compressedSize`);
      }
      if (!Number.isInteger(uncompressedSize) || uncompressedSize < 0) {
        throw new Error(`raw entry "${entry.name}" has no valid uncompressed size`);
      }
    } else if (entry.data !== undefined) {
      const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
      const level = entry.level ?? 6;
      crc = crc32(data);
      uncompressedSize = data.length;
      if (level === 0) {
        method = 0;
        compressed = Buffer.from(data);
      } else {
        method = 8;
        compressed = deflateRawSync(data, { level });
      }
      flags = UTF8_FLAG;
    } else {
      throw new Error(`ZIP entry "${entry.name}" needs either data or raw`);
    }

    if (nameBytes.length > 0 && /[^\x00-\x7f]/.test(entry.name)) flags |= UTF8_FLAG;
    if (compressed.length > MAX_UINT32 || uncompressedSize > MAX_UINT32 || offset > MAX_UINT32) {
      throw new Error('archive exceeds ZIP32 limits (4 GB)');
    }

    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL_SIGNATURE, 0);
    local.writeUInt16LE(20, 4); // version needed to extract
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(uncompressedSize, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28); // extra length
    locals.push(local, nameBytes, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(CENTRAL_SIGNATURE, 0);
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(uncompressedSize, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30); // extra length
    central.writeUInt16LE(0, 32); // comment length
    central.writeUInt16LE(0, 34); // disk number start
    central.writeUInt16LE(0, 36); // internal attributes
    central.writeUInt32LE(0, 38); // external attributes
    central.writeUInt32LE(offset, 42); // local header offset
    centrals.push(central, nameBytes);

    offset += 30 + nameBytes.length + compressed.length;
  }

  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  if (offset > MAX_UINT32 || centralSize > MAX_UINT32) {
    throw new Error('archive exceeds ZIP32 limits (4 GB)');
  }
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIGNATURE, 0);
  eocd.writeUInt16LE(0, 4); // number of this disk
  eocd.writeUInt16LE(0, 6); // disk where central directory starts
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...locals, ...centrals, eocd]);
}

/**
 * Open a replay archive and expose its entries lazily.
 *
 * @param {string} path
 */
export function openArchive(path) {
  // Do not read whole recordings into memory. A 359 MB replay only needs its
  // tail (EOCD), its central directory, and the requested entry's byte range.
  const size = statSync(path).size;
  const tailStart = Math.max(0, size - 0xffff - 22);
  const tail = readRange(path, tailStart, size - tailStart);
  const eocd = findEndOfCentralDirectory(tail);
  const entryCount = tail.readUInt16LE(eocd + 10);
  const directorySize = tail.readUInt32LE(eocd + 12);
  const directoryOffset = tail.readUInt32LE(eocd + 16);
  if (entryCount === MAX_UINT16 || directoryOffset === MAX_UINT32 || directorySize === MAX_UINT32) {
    throw new Error('ZIP64 archives are not supported');
  }
  if (directoryOffset + directorySize > size) {
    throw new Error('corrupt ZIP: central directory is outside the file');
  }
  const entries = parseCentralDirectory(
    readRange(path, directoryOffset, directorySize), 0, entryCount,
  );
  const byName = new Map(entries.map((entry) => [entry.name, entry]));

  function compressedBytes(entry) {
    const local = readRange(path, entry.localHeaderOffset, 30);
    if (local.readUInt32LE(0) !== LOCAL_SIGNATURE) {
      throw new Error(`corrupt local header for ${entry.name}`);
    }
    const nameLength = local.readUInt16LE(26);
    const extraLength = local.readUInt16LE(28);
    const dataStart = entry.localHeaderOffset + 30 + nameLength + extraLength;
    if (dataStart + entry.compressedSize > size) {
      throw new Error(`truncated entry data for ${entry.name}`);
    }
    return readRange(path, dataStart, entry.compressedSize);
  }

  return {
    path,
    size,
    entries,
    names: entries.map((entry) => entry.name),
    /** Compatibility escape hatch; prefer read()/rawEntry() to keep memory low. */
    get buffer() {
      return readFileSync(path);
    },
    has(name) {
      return byName.has(name);
    },
    entry(name) {
      return byName.get(name);
    },
    read(name) {
      const entry = byName.get(name);
      if (!entry) throw new Error(`entry not found in archive: ${name}`);
      return decodeEntryData(entry, compressedBytes(entry));
    },
    readText(name) {
      return this.read(name).toString('utf8');
    },
    readJson(name) {
      return JSON.parse(this.readText(name));
    },
    /**
     * Raw compressed bytes plus the metadata needed to copy an entry verbatim.
     * @returns {{ name: string, flags: number, method: number, crc32: number, compressedSize: number, size: number, data: Buffer }}
     */
    rawEntry(name) {
      const entry = byName.get(name);
      if (!entry) throw new Error(`entry not found in archive: ${name}`);
      return {
        name: entry.name,
        flags: entry.flags,
        method: entry.method,
        crc32: entry.crc32,
        compressedSize: entry.compressedSize,
        size: entry.size,
        data: compressedBytes(entry),
      };
    },
  };
}
