/**
 * Minimal ZIP reader built on node:zlib.
 *
 * DSH plugins ship without install-time dependencies, so this reads the
 * central directory itself instead of pulling in yauzl / adm-zip.
 * Supports stored (0) and deflated (8) entries, which is all a replay needs.
 */

import { readFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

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
 * @returns {Array<{ name: string, method: number, compressedSize: number, size: number, localHeaderOffset: number }>}
 */
export function readZipEntries(buffer) {
  const eocd = findEndOfCentralDirectory(buffer);
  const entryCount = buffer.readUInt16LE(eocd + 10);
  const directoryOffset = buffer.readUInt32LE(eocd + 16);

  const entries = [];
  let offset = directoryOffset;
  for (let i = 0; i < entryCount; i += 1) {
    if (buffer.readUInt32LE(offset) !== CENTRAL_SIGNATURE) {
      throw new Error(`corrupt central directory at entry ${i}`);
    }
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const size = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localHeaderOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);

    entries.push({ name, method, compressedSize, size, localHeaderOffset });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** Extract one entry's bytes from a ZIP held in memory. */
export function readZipEntry(buffer, entry) {
  const offset = entry.localHeaderOffset;
  if (buffer.readUInt32LE(offset) !== LOCAL_SIGNATURE) {
    throw new Error(`corrupt local header for ${entry.name}`);
  }
  const nameLength = buffer.readUInt16LE(offset + 26);
  const extraLength = buffer.readUInt16LE(offset + 28);
  const dataStart = offset + 30 + nameLength + extraLength;
  const raw = buffer.subarray(dataStart, dataStart + entry.compressedSize);

  if (entry.method === 0) return Buffer.from(raw);
  if (entry.method === 8) return inflateRawSync(raw);
  throw new Error(`unsupported compression method ${entry.method} for ${entry.name}`);
}

/**
 * Open a replay archive and expose its entries lazily.
 *
 * @param {string} path
 */
export function openArchive(path) {
  const buffer = readFileSync(path);
  const entries = readZipEntries(buffer);
  const byName = new Map(entries.map((entry) => [entry.name, entry]));

  return {
    path,
    buffer,
    entries,
    names: entries.map((entry) => entry.name),
    has(name) {
      return byName.has(name);
    },
    entry(name) {
      return byName.get(name);
    },
    read(name) {
      const entry = byName.get(name);
      if (!entry) throw new Error(`entry not found in archive: ${name}`);
      return readZipEntry(buffer, entry);
    },
    readText(name) {
      return this.read(name).toString('utf8');
    },
    readJson(name) {
      return JSON.parse(this.readText(name));
    },
  };
}
