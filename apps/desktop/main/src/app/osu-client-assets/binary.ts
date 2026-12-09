export const MAX_ASSEMBLY_BYTES = 256 * 1024 * 1024;

export function asBuffer(bytes: Uint8Array): Buffer {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** Buffer.subarray normally clips invalid ranges, which would hide corrupt offsets. */
export function checkedSlice(bytes: Buffer, start: number, length: number): Buffer {
  if (start < 0 || length < 0 || length > bytes.length - start)
    throw new Error("Resource range is outside its container.");
  return bytes.subarray(start, start + length);
}
