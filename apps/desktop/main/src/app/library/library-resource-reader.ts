import { lstat, open, realpath } from "fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "path";
import { createHash } from "crypto";
import { setImmediate } from "timers/promises";
import { assertSourceUnchanged, sameSourceStamp, sourceStamp } from "./sources/source-file";
import type { LibraryOpenMap } from "./library-store";
import { LibraryAssetUnavailableError } from "./library-resource-errors";

export interface LibraryResourceExpectation { maxBytes: number; sha256?: string; md5?: string; omitIfOversized?: boolean }

const digest = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
export function isLocalLibraryResourcePath(path: string): boolean {
  return isAbsolute(path) && !/^[\\/]{2}/.test(path) && !path.split(/[\\/]/).includes("..") &&
    (process.platform !== "win32" || /^[a-z]:[\\/]/i.test(path) && !path.slice(2).includes(":"));
}
function managedLocator(directory: string, locator: string, sha256: string): boolean {
  return digest(sha256) && isLocalLibraryResourcePath(directory) && isLocalLibraryResourcePath(locator) &&
    relative(join(directory,"files",sha256[0],sha256.slice(0,2),sha256),locator) === "";
}
export function isIndependentLazerMap(candidate: LibraryOpenMap): candidate is LibraryOpenMap & {
  kind:"lazer"; metadata:LibraryOpenMap["metadata"] & {nativeMapSha256:string;nativeMapToken:string};
} {
  const sha = candidate.metadata.nativeMapSha256;
  return candidate.kind === "lazer" && typeof candidate.sourceId === "string" && candidate.sourceId.length > 0 && candidate.sourceId.length <= 128 &&
    Number.isSafeInteger(candidate.sourceConfigRevision) && candidate.sourceConfigRevision >= 0 && digest(sha) && digest(candidate.metadata.nativeMapToken) &&
    digest(candidate.generation) && /^[0-9a-f]{32}$/.test(candidate.md5) && candidate.sourceKey === `map:${candidate.md5}:${sha}` &&
    managedLocator(candidate.directory,candidate.locator,sha);
}

async function assertManagedPath(path: string): Promise<void> {
  const absolute = resolve(path);
  if (relative(absolute, await realpath(absolute)) !== "") throw Error("Managed resource path was redirected");
  for (let part = absolute; ; part = dirname(part)) {
    if ((await lstat(part)).isSymbolicLink()) throw Error("Managed resource path contains a link");
    if (part === dirname(part)) return;
  }
}
/** Read the same bounded bytes that match the catalogued digest, inside the selected lazer root. */
export async function readManagedLibraryResource(directory: string, locator: string, expected: LibraryResourceExpectation & {sha256:string},
  signal?: AbortSignal, checkpoint?: () => Promise<void>) {
  signal?.throwIfAborted();
  if (!managedLocator(directory, locator, expected.sha256)) throw Error("Invalid managed resource locator");
  await assertManagedPath(locator);
  const result = await readVerifiedLibraryResource(locator, expected, signal, checkpoint);
  await assertManagedPath(locator); signal?.throwIfAborted();
  return result;
}

/** Explicit resource consumption only, never invoked by queries/previews/sorts. The returned buffer
 * is the same bounded byte stream that was hashed; callers must consume it, never reopen the path. */
export async function readVerifiedLibraryResource(path: string, expected: LibraryResourceExpectation, signal?: AbortSignal,
  checkpoint: () => Promise<void> = () => setImmediate()) {
  if (!Number.isSafeInteger(expected.maxBytes) || expected.maxBytes < 1 || expected.maxBytes > 512 * 1024 * 1024)
    throw new Error("Invalid library resource size limit");
  if ((expected.sha256 !== undefined && !/^[a-f0-9]{64}$/.test(expected.sha256)) ||
      (expected.md5 !== undefined && !/^[a-f0-9]{32}$/.test(expected.md5))) throw new Error("Invalid resource digest");
  signal?.throwIfAborted();
  const handle = await open(path, "r");
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile()) throw new Error("Library resource is not a regular file");
    if (before.size > BigInt(expected.maxBytes)) {
      if (expected.omitIfOversized) throw new LibraryAssetUnavailableError("Optional asset exceeds size limit");
      throw new Error("Library resource exceeds size limit");
    }
    const stamp = sourceStamp(before), bytes = Buffer.alloc(stamp.bytes);
    const sha = createHash("sha256"), mapHash = createHash("md5");
    let position = 0;
    while (position < bytes.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(bytes, position, Math.min(1024 * 1024, bytes.length - position), position);
      if (!bytesRead) throw new Error("Library resource truncated during reading");
      const chunk = bytes.subarray(position, position + bytesRead); sha.update(chunk); mapHash.update(chunk);
      position += bytesRead; await checkpoint();
    }
    signal?.throwIfAborted();
    const after = await handle.stat({ bigint: true });
    if (!after.isFile() || !sameSourceStamp(stamp, sourceStamp(after))) throw new Error("Library resource changed during reading");
    await assertSourceUnchanged(path, stamp);
    const sha256 = sha.digest("hex"), md5 = mapHash.digest("hex");
    if ((expected.sha256 !== undefined && expected.sha256 !== sha256) || (expected.md5 !== undefined && expected.md5 !== md5))
      throw new Error("Library resource digest disagrees with selected source evidence");
    signal?.throwIfAborted();
    return { bytes, sha256, md5, stamp };
  } finally { await handle.close(); }
}
