/** Reuses Library pp resource helpers between jobs, so the compact engine each helper keeps stays warm
 * (warm engines, owner 2026-12-16). A helper returns to the pool only after its job released every session and the
 * helper confirmed, through `recycle`, that nothing from that job is left. Every other ending closes it for real. */
export interface LibraryWarmPoolClient<Operation extends string> {
  request(method: Operation, args?: Record<string, unknown>): Promise<unknown>;
  close(): Promise<void>;
}
export interface LibraryWarmResourceLease<Operation extends string> {
  request(method: Operation, args?: Record<string, unknown>): Promise<unknown>;
  /** Close the helper for real. A job that failed, or was cancelled, ends this way. */
  close(): Promise<void>;
  /** Return the helper for the next job. A refused or failed recycle closes it instead. */
  recycle(): Promise<void>;
}
export interface LibraryWarmResourcePoolOptions { maxIdle?: number; maxJobs?: number; idleMs?: number }
interface Entry<Operation extends string> { client: LibraryWarmPoolClient<Operation>; jobs: number; timer?: ReturnType<typeof setTimeout> }

export class LibraryWarmResourcePool<Operation extends string> {
  private readonly idle: Entry<Operation>[] = [];
  private readonly leased = new Set<Entry<Operation>>();
  private closed = false;
  /** Analysis paused or on battery (step 3, 17 December 2026): nothing returns to the pool while held. */
  private held = false;
  private readonly maxIdle: number;
  private readonly maxJobs: number;
  private readonly idleMs: number;
  constructor(private readonly create: () => LibraryWarmPoolClient<Operation>, options: LibraryWarmResourcePoolOptions = {}) {
    this.maxIdle = options.maxIdle ?? 4;
    this.maxJobs = options.maxJobs ?? 64;
    this.idleMs = options.idleMs ?? 30_000;
  }
  size(): { idle: number; leased: number } { return { idle: this.idle.length, leased: this.leased.size }; }
  /** The most recently recycled helper, or a new one. */
  lease(): LibraryWarmResourceLease<Operation> {
    if (this.closed) throw new Error("Warm resource pool is closed");
    const entry = this.idle.pop() ?? { client: this.create(), jobs: 0 };
    clearTimeout(entry.timer); entry.timer = undefined;
    this.leased.add(entry);
    let ending: Promise<void> | undefined;
    return {
      request: (method, args = {}) => entry.client.request(method, args),
      close: () => ending ??= this.end(entry, false),
      recycle: () => ending ??= this.end(entry, true),
    };
  }
  /** Close every idle helper; each one retires its kept engine and confirms the exit. Leased helpers are untouched. */
  async retireAll(): Promise<void> {
    const entries = this.idle.splice(0);
    for (const entry of entries) { clearTimeout(entry.timer); entry.timer = undefined; }
    const results = await Promise.allSettled(entries.map(entry => entry.client.close()));
    const failure = results.find(result => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
  }
  /** While held, a returning helper closes instead of pooling; holding closes the idle helpers now, so no kept engine
   * outlives a pause or battery hold. */
  setHeld(held: boolean): Promise<void> { this.held = held; return held ? this.retireAll() : Promise.resolve(); }
  /** No further leases. Idle helpers close now; leased helpers close when their jobs end. */
  close(): Promise<void> { this.closed = true; return this.retireAll(); }
  private reusable(entry: Entry<Operation>): boolean {
    return !this.closed && !this.held && entry.jobs < this.maxJobs && this.idle.length < this.maxIdle;
  }
  private async end(entry: Entry<Operation>, recycle: boolean): Promise<void> {
    this.leased.delete(entry);
    entry.jobs++;
    let reuse = recycle && this.reusable(entry);
    if (reuse) {
      try { await entry.client.request("recycle" as Operation, {}); }
      catch { reuse = false; }
    }
    // The pool may have closed, filled or been held while the recycle answer was pending.
    if (reuse && this.reusable(entry)) {
      entry.timer = setTimeout(() => this.expire(entry), this.idleMs);
      entry.timer.unref?.();
      this.idle.push(entry);
      return;
    }
    await entry.client.close();
  }
  private expire(entry: Entry<Operation>): void {
    entry.timer = undefined;
    const index = this.idle.indexOf(entry);
    if (index < 0) return;
    this.idle.splice(index, 1);
    // An unconfirmed engine exit reaches the broker on its own (a failed retirement or a disconnect while keeping
    // poisons the latch), so nothing more is owed here.
    void entry.client.close().catch(() => undefined);
  }
}
