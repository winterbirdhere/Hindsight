import { parentPort } from "worker_threads";
import { read, OsrReplay } from "@rewind/osu-local/osr-reader";
import { parseReplayHeader, type ReplayHeader } from "@rewind/osu-local/osr-reader/header";

type Request = { id: number; bytes: Uint8Array };
type Reply = { id: number; ok: true; replay: OsrReplay } | { id: number; ok: false; error: unknown };

const MiB = 1024 * 1024;

/** An LZMA block states its unpacked size after 5 bytes. Some tools write -1 (unknown), which only the thread's memory limit bounds. */
function unpacksBeyond(block: Buffer, limit: number): boolean {
  return block.length >= 13 && block.readBigInt64LE(5) > BigInt(limit);
}

/** The Library's limits. The reader unpacks a whole replay in memory, so an absurd size is refused before it starts. */
function assertReasonableSize(bytes: Buffer): void {
  let header: ReplayHeader;
  // The reader accepts more than this strict header check does, and reports its own errors.
  try { header = parseReplayHeader(bytes); } catch { return; }
  const { offset, length } = header.compressedFrames, end = offset + (length ?? 0), trailer = end + 12;
  if (unpacksBeyond(bytes.subarray(offset, end), 256 * MiB) ||
    (header.nativeScoreInfo && unpacksBeyond(bytes.subarray(trailer), 8 * MiB))) throw new Error("This replay is too large to open.");
}

/** Same parser, on an owned thread. Structured clone retains Date and native score fields. */
export async function handleReplayRead(value: Request, reader: (bytes: Buffer) => Promise<OsrReplay> = read): Promise<Reply> {
  try {
    if (!Number.isSafeInteger(value?.id) || !(value.bytes instanceof Uint8Array)) throw new Error("Invalid replay worker request");
    const bytes = Buffer.from(value.bytes);
    assertReasonableSize(bytes);
    return { id: value.id, ok: true, replay: await reader(bytes) };
  } catch (error) { return { id: value?.id, ok: false, error }; }
}

if (parentPort) {
  const port = parentPort;
  port.once("message", (value: Request) => {
    void handleReplayRead(value).then(result => { port.postMessage(result); port.close(); });
  });
}
