import { createHash } from "crypto";
import { open, stat } from "fs/promises";
import type { BigIntStats } from "fs";
import { setImmediate } from "timers/promises";
import { parseReplayHeader } from "@rewind/osu-local/osr-reader/header";
import type { ReplayHeader } from "@rewind/osu-local/osr-reader/header";
import type { ReplayBlockDecoder } from "@rewind/osu-local/osr-reader";
import { validatedContentIdentity } from "../library-content-identity";
import type { LibraryContentIdentityCertificate } from "../library-content-identity";
import { closeSourceHandle } from "../library-source-state";
import { LibraryNativeDrainError } from "../library-native-admission";
import { decodeReplaySubmissionTail, MAX_SUBMISSION_TAIL_BYTES } from "./replay-submission";
import { sameSourceStamp, sourceStamp } from "./source-file";

const MAX_REPLAY_BYTES = 512 * 1024 * 1024;
const MAX_HEADER_BYTES = 256 * 1024;
const CHUNK_BYTES = 1024 * 1024;

export class ReplayFileLimitError extends Error {
  constructor(readonly maximumBytes: number) { super("Replay exceeds inspection byte limit"); }
}

export interface ReplayFileStamp {
  bytes: number;
  device: string;
  inode: string;
  modifiedNs: string;
  changedNs: string;
}

export interface ReplayFileInspection {
  sha256: string; header: ReplayHeader; stamp: ReplayFileStamp;
  replaySubmission: ReplaySubmission;
  contentIdentity?: LibraryContentIdentityCertificate;
  /** A hash-bound examination disposition, including inputs that cannot be certified. */
  contentIdentityInspection: { version: "stable-play-v1"; replaySha256: string };
}

/** Cached metadata may retain its examination disposition, but is never fresh byte proof. */
export function withoutFreshContentIdentity(metadata: Record<string, unknown>): Record<string, unknown> {
  const retained = { ...metadata }; delete retained.contentIdentity; return retained;
}

/** Publish only directly from this completed inspection, never from a cached metadata envelope. */
export function freshContentIdentityMetadata(inspection: ReplayFileInspection) {
  return { contentIdentityInspection: inspection.contentIdentityInspection, replaySubmission: inspection.replaySubmission,
    ...(inspection.contentIdentity ? { contentIdentity: inspection.contentIdentity } : {}) };
}

interface ReplaySubmission {
  version: 1; replaySha256: string; format: ReplayHeader["sourceFormat"];
  legacyOnlineScoreId?: string; onlineScoreId?: string; scoreInfoPending?: true;
}

export function fatalReplayInspectionError(error: unknown): boolean {
  return error instanceof LibraryNativeDrainError || (error as { name?: string } | null)?.name === "AbortError";
}

async function submission(header: ReplayHeader, sha256: string, tail: Buffer, decode?: ReplayBlockDecoder,
  signal?: AbortSignal): Promise<ReplaySubmission> {
  signal?.throwIfAborted();
  const base = { version: 1 as const, replaySha256: sha256, format: header.sourceFormat };
  const pending = header.nativeScoreInfo && !decode;
  try {
    const ids = await decodeReplaySubmissionTail(header, tail, decode, signal);
    return { ...base, ...ids, ...(pending ? { scoreInfoPending: true } : {}) };
  } catch (error) {
    if (signal?.aborted || fatalReplayInspectionError(error)) throw error;
    // A transient metadata helper failure leaves the file usable and its fixed ID intact.
    const fixed = await decodeReplaySubmissionTail(header, tail, undefined, signal);
    return { ...base, ...fixed, scoreInfoPending: true };
  }
}

function tailExtent(header: ReplayHeader, size: number) {
  const start = header.compressedFrames.offset + (header.compressedFrames.length ?? 0);
  const length = size - start;
  // A large native score-info extension does not move its preceding, fixed-width legacy ID.
  return { start, length: length <= MAX_SUBMISSION_TAIL_BYTES ? length : header.sourceFormat === "lazer" ? 8 : 0 };
}

/** Upgrade an existing hash only while the same file identity, size and change times hold. */
export async function cachedReplayMetadata(path: string, sha256: string, stamp: ReplayFileStamp,
  metadata: Record<string, unknown>, signal?: AbortSignal, decode?: ReplayBlockDecoder): Promise<Record<string, unknown>> {
  const retained = withoutFreshContentIdentity(metadata);
  const previous = retained.replaySubmission as ReplaySubmission | undefined;
  if (previous?.version === 1 && previous.replaySha256 === sha256 &&
      (previous.format === "stable" || previous.format === "lazer") && (!previous.scoreInfoPending || !decode)) return retained;
  signal?.throwIfAborted();
  const file = await open(path, "r");
  let header: ReplayHeader, tail: Buffer;
  try {
    const before = await file.stat({ bigint: true });
    if (!before.isFile() || before.size > BigInt(MAX_REPLAY_BYTES) || !sameSourceStamp(stamp, sourceStamp(before)))
      throw new Error("Cached replay changed before reading its score ID");
    const size = Number(before.size), prefixLimit = Math.min(size, MAX_HEADER_BYTES);
    let prefix = Buffer.alloc(Math.min(prefixLimit, 1024)), filled = 0;
    for (;;) {
      signal?.throwIfAborted();
      const { bytesRead } = await file.read(prefix, filled, prefix.length - filled, filled);
      filled += bytesRead;
      try { header = parseReplayHeader(prefix.subarray(0, filled), size); break; }
      catch (error) {
        if (!(error as { needsMoreHeader?: boolean }).needsMoreHeader || !bytesRead || filled === prefixLimit) throw error;
        if (filled === prefix.length) {
          const next = Buffer.alloc(Math.min(prefixLimit, prefix.length * 2)); prefix.copy(next); prefix = next;
        }
      }
    }
    const extent = tailExtent(header, size);
    tail = Buffer.alloc(extent.length);
    for (let done = 0; done < tail.length;) {
      signal?.throwIfAborted();
      const { bytesRead } = await file.read(tail, done, tail.length - done, extent.start + done);
      if (!bytesRead) throw new Error("Replay trailer truncated during inspection");
      done += bytesRead;
    }
    if (!unchanged(before, await file.stat({ bigint: true })) || !unchanged(before, await stat(path, { bigint: true })))
      throw new Error("Cached replay changed while reading its score ID");
  } finally { await closeSourceHandle(file, signal); }
  return { ...retained, replaySubmission: await submission(header, sha256, tail, decode, signal) };
}

function unchanged(before: BigIntStats, after: BigIntStats): boolean {
  return after.isFile() && before.dev === after.dev && before.ino === after.ino && before.size === after.size &&
    before.mtimeNs === after.mtimeNs && before.ctimeNs === after.ctimeNs;
}

/** Binds metadata and identity to one byte stream. This does not prove replay-frame decodability. */
export async function inspectReplayFile(path: string, signal?: AbortSignal,
  checkpoint: () => Promise<void> = () => setImmediate(), maximumBytes = MAX_REPLAY_BYTES, decodeSubmission?: ReplayBlockDecoder): Promise<ReplayFileInspection> {
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 1 || maximumBytes > MAX_REPLAY_BYTES) throw new Error("Invalid replay inspection byte limit");
  signal?.throwIfAborted();
  const file = await open(path, "r");
  let snapshot: Omit<ReplayFileInspection, "replaySubmission">;
  let tail: Buffer = Buffer.alloc(0), tailStart = 0;
  try {
    const before = await file.stat({ bigint: true });
    if (!before.isFile() || before.size > BigInt(MAX_REPLAY_BYTES)) throw new Error("Invalid replay size");
    if (before.size > BigInt(maximumBytes)) throw new ReplayFileLimitError(maximumBytes);
    const size = Number(before.size);
    const prefix = Buffer.alloc(Math.min(size, MAX_HEADER_BYTES));
    const buffer = Buffer.alloc(Math.min(size, CHUNK_BYTES));
    const digest = createHash("sha256");
    let header: ReplayHeader | undefined;
    let frameDigest: ReturnType<typeof createHash> | undefined;
    let payloadBytes = 0, trailerBytes = 0;
    const trailer = Buffer.alloc(8);
    let position = 0;
    while (position < size) {
      signal?.throwIfAborted();
      const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, size - position, maximumBytes - position), position);
      if (bytesRead === 0) throw new Error("Replay truncated while hashing");
      if (position + bytesRead > maximumBytes) throw new ReplayFileLimitError(maximumBytes);
      digest.update(buffer.subarray(0, bytesRead));
      if (position < prefix.length) buffer.copy(prefix, position, 0, Math.min(bytesRead, prefix.length - position));
      if (!header) {
        const filled = Math.min(position + bytesRead, prefix.length);
        try {
          header = parseReplayHeader(prefix.subarray(0, filled), size);
          const extent = tailExtent(header, size);
          tailStart = extent.start; tail = Buffer.alloc(extent.length);
          const frames = header.compressedFrames;
          if (header.mode === 0 && header.sourceFormat === "stable" && !header.nativeScoreInfo &&
              frames.length !== null && frames.length >= 13 && frames.offset + frames.length + 8 === size)
            frameDigest = createHash("sha256");
        } catch (error) {
          if (!(error as { needsMoreHeader?: boolean }).needsMoreHeader || filled === prefix.length) throw error;
        }
      }
      if (tail.length) {
        const start = Math.max(position, tailStart), end = Math.min(position + bytesRead, tailStart + tail.length);
        if (end > start) buffer.copy(tail, start - tailStart, start - position, end - position);
      }
      if (frameDigest && header) {
        const frames = header.compressedFrames, end = frames.offset + Number(frames.length);
        const payloadStart = Math.max(position, frames.offset), payloadEnd = Math.min(position + bytesRead, end);
        if (payloadEnd > payloadStart) {
          frameDigest.update(buffer.subarray(payloadStart - position, payloadEnd - position)); payloadBytes += payloadEnd - payloadStart;
        }
        const trailerStart = Math.max(position, end), trailerEnd = Math.min(position + bytesRead, end + 8);
        if (trailerEnd > trailerStart) {
          buffer.copy(trailer, trailerStart - end, trailerStart - position, trailerEnd - position); trailerBytes += trailerEnd - trailerStart;
        }
      }
      position += bytesRead;
      await checkpoint();
    }
    signal?.throwIfAborted();
    const after = await file.stat({ bigint: true });
    const current = await stat(path, { bigint: true });
    if (!unchanged(before, after) || !unchanged(before, current)) throw new Error("Replay changed while hashing");
    header ??= parseReplayHeader(prefix, size);
    signal?.throwIfAborted();
    const sha256 = digest.digest("hex");
    let contentIdentity: LibraryContentIdentityCertificate | undefined;
    if (frameDigest && payloadBytes === header.compressedFrames.length && trailerBytes === 8) {
      const { great, ok, meh, miss } = header.counts;
      contentIdentity = validatedContentIdentity({ header, contentIdentity: {
        version: "stable-play-v1", replaySha256: sha256, compressedSha256: frameDigest.digest("hex"), compressedBytes: payloadBytes,
        onlineScoreId: trailer.readBigInt64LE().toString(), mode: 0, replayVersion: header.version, beatmapMD5: header.beatmapMD5,
        player: header.player, modsBitmask: header.modsBitmask, score: header.score, maxCombo: header.maxCombo,
        perfectComboFlag: header.perfectComboFlag, counts: { great, ok, meh, miss },
      } }, sha256);
    }
    snapshot = { sha256, header, ...(contentIdentity ? { contentIdentity } : {}),
      contentIdentityInspection: { version: "stable-play-v1", replaySha256: sha256 }, stamp: {
      bytes: size, device: before.dev.toString(), inode: before.ino.toString(),
      modifiedNs: before.mtimeNs.toString(), changedNs: before.ctimeNs.toString(),
    } };
  } finally { await closeSourceHandle(file, signal); }
  return { ...snapshot, replaySubmission: await submission(snapshot.header, snapshot.sha256, tail, decodeSubmission, signal) };
}
