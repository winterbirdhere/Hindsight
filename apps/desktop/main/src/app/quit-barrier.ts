/**
 * Every quit remains prevented until every owned asynchronous cleanup has settled, or the time limit has passed.
 * The window is already gone by then while the app still blocks a new start, so a stuck cleanup must not hold it forever.
 * The Library helper has its own shorter limit and finishes an interrupted deletion at the next start.
 */
export function createQuitBarrier(immediate: () => void, drain: () => Promise<unknown>[], quit: () => void,
  failed: (error: unknown) => void, limitMs = 20_000) {
  let done = false, running = false;
  return (event: { preventDefault(): void }): void => {
    if (done) return;
    event.preventDefault(); if (running) return; running = true;
    try { immediate(); } catch (error) { failed(error); }
    let tasks: Promise<unknown>[];
    try { tasks = drain(); } catch (error) { failed(error); tasks = []; }
    const finish = () => { if (done) return; done = true; clearTimeout(limit); quit(); };
    const limit = setTimeout(() => {
      failed(new Error(`Cleanup did not finish within ${limitMs / 1000} seconds`));
      finish();
    }, limitMs);
    void Promise.allSettled(tasks).then(results => {
      for (const result of results) if (result.status === "rejected") failed(result.reason);
      finish();
    });
  };
}
