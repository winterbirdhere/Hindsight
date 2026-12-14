import { stat } from "fs/promises";
import { setImmediate } from "timers/promises";
import type { LazerSource } from "./lazer-source";
import { LibrarySourceScanError } from "../library-source-state";
import { inspectReplayFile, freshContentIdentityMetadata, cachedReplayMetadata, fatalReplayInspectionError } from "./replay-file";
import { sameSourceStamp, sourceStamp } from "./source-file";
import type { FileSourceObservation, ReplayFolderScanOptions } from "./replays-folder-source";

type NativeReader = Pick<LazerSource, "page"> & Partial<Pick<LazerSource, "keyPage">>;
interface NativeKeys { token: string; start: number; end: number; total: number; ids: string[] }

/** Keep one bounded, same-snapshot page of GUIDs. Realm scores are not ordered by date.
 * Any unknown key needs an ordinary score page at its exact offset, even between known keys. */
export async function* scanLazerSource(source: NativeReader, directory: string,
  options: ReplayFolderScanOptions = {}): AsyncGenerator<FileSourceObservation> {
  const { signal } = options;
  const checkpoint = async () => { signal?.throwIfAborted(); await (options.checkpoint?.() ?? setImmediate()); signal?.throwIfAborted(); };
  let cursor: { token: string; offset: number } | undefined;
  let keys: NativeKeys | undefined;
  let finalValidation = false;
  let progressStarted = false;
  for (;;) {
    await checkpoint();
    if (!finalValidation && options.skipKnown && source.keyPage) {
      const start: number = cursor?.offset ?? 0;
      if (!keys || start >= keys.end) {
        const request = source.keyPage(directory, cursor, signal);
        const result = await (options.waitForNative ? options.waitForNative(request) : request);
        signal?.throwIfAborted();
        if (!result.ok) throw new LibrarySourceScanError(result.status);
        if (result.sampleOnly !== false || !result.ids || !result.cursorToken || result.total === undefined ||
            result.nextOffset !== start + result.ids.length || result.nextOffset > result.total ||
            (!result.ids.length && start !== result.total) ||
            (keys && (keys.token !== result.cursorToken || keys.total !== result.total)))
          throw new Error("Native source changed while reading score IDs");
        keys = { start, end: result.nextOffset, total: result.total, ids: result.ids, token: result.cursorToken };
        options.onProgress?.({ phase: "checking-replays", completed: start, total: keys.total, unit: "source-records" });
        progressStarted = true;
      }
      let offset = start;
      while (offset < keys.end && options.skipKnown(keys.ids[offset - keys.start])) {
        if (++offset % 64 === 0) await checkpoint();
      }
      cursor = { token: keys.token, offset };
      if (offset !== start) options.onProgress?.({ phase: "checking-replays", completed: offset, total: keys.total, unit: "source-records" });
      if (offset === keys.end && offset < keys.total) continue;
      finalValidation = offset === keys.total;
      await checkpoint();
    }
    const pending=source.page(directory,cursor,signal);
    const page = await (options.waitForNative?options.waitForNative(pending):pending);
    signal?.throwIfAborted();
    if (!page.ok) throw new LibrarySourceScanError(page.status);
    if (page.sampleOnly !== false || !page.cursorToken || page.nextOffset === undefined || page.total === undefined || !page.scores)
      throw new Error("Native source returned an inspection instead of an exhaustive page");
    if (keys && cursor) {
      // Metadata pages can end early at the byte limit or extend past the key page. Native
      // errors are returned separately from scores, so compare membership within the overlap.
      const ids = new Set([...page.scores, ...(page.errors ?? [])].map(row => row.id));
      if (keys.token !== page.cursorToken || keys.total !== page.total || ids.size !== page.nextOffset - cursor.offset ||
          (!finalValidation && !ids.size) ||
          keys.ids.slice(cursor.offset - keys.start, page.nextOffset - keys.start).some(id => !ids.has(id)))
        throw new Error("Native source changed while reading score metadata");
    }
    if (finalValidation) {
      if (!page.complete || page.scores.length || page.errors?.length || page.nextOffset !== cursor?.offset) throw new Error("Native source changed at EOF");
      return;
    }
    if (!progressStarted) {
      options.onProgress?.({ phase: "checking-replays", completed: cursor?.offset ?? 0, total: page.total, unit: "source-records" });
      progressStarted = true;
    }
    for (const error of page.errors ?? []) {
      await checkpoint();
      if (options.skipKnown?.(error.id)) continue;
      yield { sourceKey: error.id, locator: "lazer-score:" + error.id, sha256: null, available: false,
        metadata: { fileState: "error", reason: error.status, schemaFingerprint: page.schemaFingerprint } };
    }
    for (const nativeScore of page.scores) {
      await checkpoint();
      if (options.skipKnown?.(nativeScore.id)) continue;
      const locator = nativeScore.replay.path ?? ("lazer-score:" + nativeScore.id);
      const base = { sourceKey: nativeScore.id, locator };
      const metadata = { nativeScore, schemaFingerprint: page.schemaFingerprint, assetManifestState: "not-enumerated" };
      try {
        const resource = nativeScore.replay;
        if (!resource.path || !resource.sha256 || !["available", "unverified"].includes(resource.status)) {
          yield { ...base, sha256: null, available: false, metadata: { ...metadata, fileState: resource.status } };
          continue;
        }
        const cached = await options.cached?.(base.sourceKey);
        if (cached?.available && cached.sha256 === resource.sha256 && cached.locator === locator) {
          const info = await stat(locator, { bigint: true });
          const cachedHeader = cached.metadata.header as { beatmapMD5?: string } | undefined;
          if (cachedHeader?.beatmapMD5 && info.isFile() && sameSourceStamp(cached.metadata.stamp, sourceStamp(info))) {
            if (nativeScore.beatmap.md5 && cachedHeader.beatmapMD5 !== nativeScore.beatmap.md5)
              throw new Error("Native replay header disagrees with its source beatmap");
            const replayMetadata = await cachedReplayMetadata(locator, cached.sha256, sourceStamp(info), cached.metadata, signal, options.decodeSubmission);
            yield { ...cached, metadata: { ...replayMetadata, ...metadata } };
            continue;
          }
        }
        yield { ...base, sha256: null, available: false, metadata: { ...metadata, fileState: "indexing" } };
        await checkpoint();
        const replay = await inspectReplayFile(locator, signal, checkpoint, undefined, options.decodeSubmission);
        if (replay.sha256 !== resource.sha256) throw new Error("Native replay blob digest disagrees with its source record");
        if (nativeScore.beatmap.md5 && replay.header.beatmapMD5 !== nativeScore.beatmap.md5)
          throw new Error("Native replay header disagrees with its source beatmap");
        yield { ...base, sha256: replay.sha256, available: true,
          metadata: { ...metadata, header: replay.header, stamp: replay.stamp, ...freshContentIdentityMetadata(replay), fileState: "readable", validation: "header-only" } };
      } catch (error) {
        if (signal?.aborted || fatalReplayInspectionError(error)) throw error;
        yield { ...base, sha256: null, available: false, metadata: { ...metadata,
          fileState: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "error",
          reason: typeof (error as Error).message === "string" ? (error as Error).message : "Native replay read failed" } };
      }
    }
    cursor = { token: page.cursorToken, offset: page.nextOffset };
    options.onProgress?.({ phase: "checking-replays", completed: page.nextOffset, total: page.total, unit: "source-records" });
    // Recheck the database after the last replay I/O. A metadata page's earlier EOF cannot prove
    // the source stayed unchanged while those blobs were being verified or the scan was suspended.
    finalValidation = page.complete === true;
  }
}
