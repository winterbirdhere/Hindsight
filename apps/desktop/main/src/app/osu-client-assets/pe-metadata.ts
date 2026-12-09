import { asBuffer, checkedSlice, MAX_ASSEMBLY_BYTES } from "./binary";

export interface ResourceRange {
  offset: number;
  length: number;
}

function findDirectories(file: Buffer) {
  if (file.readUInt16LE(0) !== 0x5a4d) throw new Error("Missing DOS header.");
  const pe = file.readUInt32LE(0x3c);
  if (file.readUInt32LE(pe) !== 0x4550) throw new Error("Missing PE header.");
  const sectionCount = file.readUInt16LE(pe + 6),
    optionalLength = file.readUInt16LE(pe + 20);
  const optional = checkedSlice(file, pe + 24, optionalLength);
  const magic = optional.readUInt16LE(0);
  if (magic !== 0x10b && magic !== 0x20b) throw new Error("Unknown PE optional header.");
  const directories = magic === 0x10b ? 96 : 112;
  if (optional.readUInt32LE(directories - 4) <= 14) throw new Error("Missing CLI directory.");
  const sections = checkedSlice(file, pe + 24 + optionalLength, sectionCount * 40);
  function translate(rva: number, length: number) {
    for (let pos = 0; pos < sections.length; pos += 40) {
      const delta = rva - sections.readUInt32LE(pos + 12),
        rawSize = sections.readUInt32LE(pos + 16);
      if (delta >= 0 && delta < rawSize && length <= rawSize - delta) {
        const offset = sections.readUInt32LE(pos + 20) + delta;
        return { offset, bytes: checkedSlice(file, offset, length) };
      }
    }
    throw new Error("Unmapped CLI resource directory.");
  }
  const cli = translate(
    optional.readUInt32LE(directories + 14 * 8),
    optional.readUInt32LE(directories + 14 * 8 + 4),
  ).bytes;
  if (cli.readUInt32LE(0) < 72 || cli.length < 72) throw new Error("Truncated CLI header.");
  return {
    metadata: translate(cli.readUInt32LE(8), cli.readUInt32LE(12)).bytes,
    resources: translate(cli.readUInt32LE(24), cli.readUInt32LE(28)),
  };
}

function metadataStreams(metadata: Buffer) {
  if (metadata.readUInt32LE(0) !== 0x424a5342) throw new Error("Missing CLI metadata signature.");
  let pos = 16 + Math.ceil(metadata.readUInt32LE(12) / 4) * 4;
  const count = metadata.readUInt16LE(pos + 2);
  pos += 4;
  const streams = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    const offset = metadata.readUInt32LE(pos),
      length = metadata.readUInt32LE(pos + 4);
    const start = pos + 8,
      limit = Math.min(start + 32, metadata.length);
    const end = metadata.subarray(start, limit).indexOf(0);
    if (end < 0) throw new Error("Invalid CLI stream name.");
    const name = metadata.toString("ascii", start, start + end);
    if (streams.has(name)) throw new Error("Duplicate CLI stream.");
    streams.set(name, checkedSlice(metadata, offset, length));
    pos = start + Math.ceil((end + 1) / 4) * 4;
  }
  const tables = streams.get("#~"),
    strings = streams.get("#Strings");
  if (!tables || !strings) throw new Error("Missing CLI metadata streams.");
  return { tables, strings };
}

/** ECMA-335 II.22, II.24.2.6. Each expression is the byte width of one table row. */
function manifestRows(tables: Buffer) {
  const heaps = tables.readUInt8(6),
    strings = heaps & 1 ? 4 : 2,
    guid = heaps & 2 ? 4 : 2,
    blob = heaps & 4 ? 4 : 2;
  const rows: number[] = Array(64).fill(0);
  let pos = 24;
  for (let id = 0; id < 64; id++) {
    if (tables.readUInt8(8 + (id >> 3)) & (1 << id % 8)) {
      rows[id] = tables.readUInt32LE(pos);
      pos += 4;
    }
  }
  if (heaps & 0x40) pos += 4;
  const index = (id: number) => (rows[id] < 65536 ? 2 : 4);
  const coded = (bits: number, ...ids: number[]) => (ids.every((id) => rows[id] < 2 ** (16 - bits)) ? 2 : 4);
  const type = coded(2, 2, 1, 27),
    method = coded(1, 6, 10),
    implementation = coded(2, 38, 35, 39);
  const field = index(4),
    methodDef = index(6),
    param = index(8),
    typeDef = index(2),
    event = index(20),
    property = index(23),
    assemblyRef = index(35);
  const widths = [
    2 + strings + 3 * guid, // Module
    coded(2, 0, 26, 35, 1) + 2 * strings, // TypeRef
    4 + 2 * strings + type + field + methodDef,
    field,
    2 + strings + blob,
    methodDef, // TypeDef through MethodPtr
    8 + strings + blob + param,
    param,
    4 + strings,
    typeDef + type, // MethodDef through InterfaceImpl
    coded(3, 2, 1, 26, 6, 27) + strings + blob, // MemberRef
    2 + coded(2, 4, 8, 23) + blob, // Constant
    coded(5, 6, 4, 1, 2, 8, 9, 10, 0, 14, 23, 20, 17, 26, 27, 32, 35, 38, 39, 40, 42, 44, 43) + coded(3, 6, 10) + blob, // CustomAttribute
    coded(1, 4, 8) + blob,
    2 + coded(2, 2, 6, 32) + blob, // FieldMarshal, DeclSecurity
    6 + typeDef,
    4 + field,
    blob,
    typeDef + event,
    event, // ClassLayout through EventPtr
    2 + strings + type,
    typeDef + property,
    property,
    2 + strings + blob, // Event through Property
    2 + methodDef + coded(1, 20, 23),
    typeDef + 2 * method,
    strings,
    blob, // MethodSemantics through TypeSpec
    2 + coded(1, 4, 6) + strings + index(26),
    4 + field,
    8,
    4, // ImplMap through ENCMap
    16 + blob + 2 * strings,
    4,
    12, // Assembly, AssemblyProcessor, AssemblyOS
    12 + 2 * blob + 2 * strings,
    4 + assemblyRef,
    12 + assemblyRef, // AssemblyRef, AssemblyRefProcessor, AssemblyRefOS
    4 + strings + blob,
    8 + 2 * strings + implementation, // File, ExportedType
  ];
  for (let id = 0; id < widths.length; id++) pos += widths[id] * rows[id];
  const width = 8 + strings + implementation;
  return { data: checkedSlice(tables, pos, width * rows[40]), width, strings, implementation };
}

export function readManifestResources(bytes: Uint8Array): Map<string, ResourceRange> {
  if (bytes.length > MAX_ASSEMBLY_BYTES) throw new Error("Assembly exceeds the size limit.");
  const { metadata, resources } = findDirectories(asBuffer(bytes));
  const { tables, strings } = metadataStreams(metadata);
  const rows = manifestRows(tables),
    result = new Map<string, ResourceRange>();
  for (let pos = 0; pos < rows.data.length; pos += rows.width) {
    if (rows.data.readUIntLE(pos + 8 + rows.strings, rows.implementation) !== 0) continue; // External file or assembly.
    const nameStart = rows.data.readUIntLE(pos + 8, rows.strings),
      nameEnd = strings.indexOf(0, nameStart);
    if (nameStart === 0 || nameEnd <= nameStart) throw new Error("Invalid manifest resource name.");
    const name = strings.toString("utf8", nameStart, nameEnd);
    if (result.has(name)) throw new Error("Duplicate manifest resource name.");
    const header = rows.data.readUInt32LE(pos),
      length = resources.bytes.readUInt32LE(header);
    checkedSlice(resources.bytes, header + 4, length);
    result.set(name, { offset: resources.offset + header + 4, length });
  }
  // Manifest rows need not follow their physical order in the resource directory.
  const ranges = [...result.values()].sort((a, b) => a.offset - b.offset);
  for (let i = 1; i < ranges.length; i++) {
    const previous = ranges[i - 1];
    if (previous.offset + previous.length > ranges[i].offset - 4) throw new Error("Overlapping manifest resources.");
  }
  return result;
}
