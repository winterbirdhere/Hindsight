/** Webpack owns the asset URL; kept outside the CommonJS test import graph. */
export function createSongStreamWorker(): Worker {
  return new Worker(new URL("./song-stream.worker.ts", import.meta.url), { name: "song-stream" });
}
