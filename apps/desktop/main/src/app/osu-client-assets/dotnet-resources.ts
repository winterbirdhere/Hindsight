import { asBuffer, checkedSlice } from "./binary";

/** The .resources string length and type code use BinaryReader's unsigned 7-bit encoding. */
function encodedInt(bytes: Buffer, offset: number) {
  let value = 0;
  for (let i = 0; i < 5; i++) {
    const next = bytes.readUInt8(offset + i);
    if (i === 4 && next > 7) break;
    value += (next & 127) * 2 ** (7 * i);
    if (next < 128) return { value, end: offset + i + 1 };
  }
  throw new Error("Invalid resource integer.");
}

export function readResourceByteArrays(resources: Uint8Array, wanted: ReadonlySet<string>): Map<string, Uint8Array> {
  const bytes = asBuffer(resources);
  if (bytes.readUInt32LE(0) !== 0xbeefcace || bytes.readInt32LE(4) < 1) throw new Error("Invalid .resources header.");
  const headerLength = bytes.readInt32LE(8);
  checkedSlice(bytes, 12, headerLength);
  let pos = 12 + headerLength;
  if (bytes.readInt32LE(pos) !== 2) throw new Error("Unsupported .resources format version.");
  const count = bytes.readInt32LE(pos + 4),
    types = bytes.readInt32LE(pos + 8);
  pos += 12;
  if (count < 0 || types < 0 || types > bytes.length - pos) throw new Error("Invalid .resources table size.");
  for (let i = 0; i < types; i++) {
    const name = encodedInt(bytes, pos);
    checkedSlice(bytes, name.end, name.value);
    pos = name.end + name.value;
  }
  pos = Math.ceil(pos / 8) * 8;
  checkedSlice(bytes, pos, count * 8); // Hashes followed by name offsets.
  const offsets = pos + count * 4,
    afterTables = offsets + count * 4;
  const dataStart = bytes.readInt32LE(afterTables),
    nameStart = afterTables + 4;
  const names = checkedSlice(bytes, nameStart, dataStart - nameStart),
    data = checkedSlice(bytes, dataStart, bytes.length - dataStart);
  const dataOffsets = new Int32Array(count);
  const requested = new Map<number, string>();
  for (let i = 0; i < count; i++) {
    const name = encodedInt(names, bytes.readInt32LE(offsets + 4 * i));
    if (name.value % 2) throw new Error("Invalid UTF-16 resource name.");
    const key = checkedSlice(names, name.end, name.value).toString("utf16le");
    const entry = names.readInt32LE(name.end + name.value);
    if (entry < 0 || entry >= data.length) throw new Error("Invalid .resources data position.");
    dataOffsets[i] = entry;
    if (wanted.has(key)) requested.set(entry, key);
  }

  // Name entries are hash-sorted. The next physical data offset bounds each value.
  dataOffsets.sort();
  const result = new Map<string, Uint8Array>();
  for (let i = 0; i < dataOffsets.length; i++) {
    const start = dataOffsets[i];
    const end = i + 1 < dataOffsets.length ? dataOffsets[i + 1] : data.length;
    if (start === end) throw new Error("Overlapping .resources data entries.");
    const key = requested.get(start);
    if (key === undefined) continue;
    const entry = checkedSlice(data, start, end - start);
    const type = encodedInt(entry, 0);
    if (type.value !== 0x20) continue;
    if (result.has(key)) throw new Error("Duplicate byte-array resource.");
    result.set(key, checkedSlice(entry, type.end + 4, entry.readInt32LE(type.end)));
  }
  return result;
}
