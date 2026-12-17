/**
 * Small bounds-checked NBT reader for Minecraft's network NBT form.
 *
 * Since 1.20.2 chat components in packets are NBT with an unnamed root: the
 * first byte is the root TAG type, followed directly by its payload. This
 * reader supports every vanilla tag type needed by chat components (compound,
 * list, string, numeric tags, arrays) and fails loudly on truncated input.
 */

const MAX_LIST_LENGTH = 1_000_000;
const MAX_DEPTH = 256;

export class NbtReader {
  constructor(buffer, offset = 0) {
    if (!Buffer.isBuffer(buffer)) throw new TypeError('NBT input must be a Buffer');
    this.buffer = buffer;
    this.offset = offset;
  }

  need(n, what) {
    if (!Number.isInteger(n) || n < 0 || this.offset + n > this.buffer.length) {
      throw new RangeError(`truncated NBT while reading ${what}`);
    }
  }

  u8() {
    this.need(1, 'u8');
    return this.buffer.readUInt8(this.offset++);
  }

  i8() {
    this.need(1, 'i8');
    return this.buffer.readInt8(this.offset++);
  }

  i16() {
    this.need(2, 'i16');
    const value = this.buffer.readInt16BE(this.offset);
    this.offset += 2;
    return value;
  }

  u16() {
    this.need(2, 'u16');
    const value = this.buffer.readUInt16BE(this.offset);
    this.offset += 2;
    return value;
  }

  i32() {
    this.need(4, 'i32');
    const value = this.buffer.readInt32BE(this.offset);
    this.offset += 4;
    return value;
  }

  i64() {
    this.need(8, 'i64');
    const value = this.buffer.readBigInt64BE(this.offset);
    this.offset += 8;
    return value;
  }

  f32() {
    this.need(4, 'f32');
    const value = this.buffer.readFloatBE(this.offset);
    this.offset += 4;
    return value;
  }

  f64() {
    this.need(8, 'f64');
    const value = this.buffer.readDoubleBE(this.offset);
    this.offset += 8;
    return value;
  }

  string() {
    const length = this.u16();
    this.need(length, 'string');
    const text = this.buffer.toString('utf8', this.offset, this.offset + length);
    this.offset += length;
    return text;
  }

  payload(type, depth = 0) {
    if (depth > MAX_DEPTH) throw new RangeError('NBT nesting is too deep');
    switch (type) {
      case 1: return this.i8();
      case 2: return this.i16();
      case 3: return this.i32();
      case 4: return this.i64();
      case 5: return this.f32();
      case 6: return this.f64();
      case 7: { // TAG_Byte_Array
        const length = this.i32();
        if (length < 0 || length > this.buffer.length) throw new RangeError('invalid NBT byte array length');
        this.need(length, 'byte array');
        const bytes = this.buffer.subarray(this.offset, this.offset + length);
        this.offset += length;
        return [...bytes];
      }
      case 8: return this.string();
      case 9: { // TAG_List
        const elementType = this.u8();
        const length = this.i32();
        if (length < 0 || length > MAX_LIST_LENGTH) throw new RangeError('invalid NBT list length');
        if (elementType === 0 && length > 0) throw new Error('NBT list of TAG_End cannot have elements');
        const list = new Array(length);
        for (let i = 0; i < length; i += 1) list[i] = this.payload(elementType, depth + 1);
        return list;
      }
      case 10: { // TAG_Compound
        const compound = Object.create(null);
        for (;;) {
          const childType = this.u8();
          if (childType === 0) return compound;
          const name = this.string();
          compound[name] = this.payload(childType, depth + 1);
        }
      }
      case 11: { // TAG_Int_Array
        const length = this.i32();
        if (length < 0 || length > MAX_LIST_LENGTH) throw new RangeError('invalid NBT int array length');
        const values = new Array(length);
        for (let i = 0; i < length; i += 1) values[i] = this.i32();
        return values;
      }
      case 12: { // TAG_Long_Array
        const length = this.i32();
        if (length < 0 || length > MAX_LIST_LENGTH) throw new RangeError('invalid NBT long array length');
        const values = new Array(length);
        for (let i = 0; i < length; i += 1) values[i] = this.i64();
        return values;
      }
      default:
        throw new Error(`unknown NBT tag type ${type} at offset ${this.offset}`);
    }
  }

  /** Read a network-NBT root (no root name). */
  networkRoot() {
    const type = this.u8();
    return this.payload(type);
  }
}

/** Parse one network-NBT value. Returns the value and the offset after it. */
export function parseNetworkNbt(buffer, offset = 0) {
  const reader = new NbtReader(buffer, offset);
  const value = reader.networkRoot();
  return { value, offset: reader.offset };
}
