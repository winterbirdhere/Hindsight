/** One worker server per job inside a reused Library analysis helper (warm engines step 2, owner 2026-12-16).
 * Each job's client numbers its run and controls from 1, so a reused helper needs a fresh server per job. The helper's
 * native bridge and kept engine persist; only the server is replaced, and only when nothing from the last job is left:
 * no run without its result, no control without its reply, and no open native lease. A late reply from a replaced
 * server could otherwise match the next job's control or run with the same number. */
export interface LibraryAnalysisJobServer { receive(value: unknown): Promise<void> }
type Message = { version?: unknown; type?: unknown };
const message = (value: unknown): Message | undefined => !!value && typeof value === "object" && !Array.isArray(value) && (value as Message).version === 1 ? value as Message : undefined;

export class LibraryAnalysisUtilityJobs {
  private server!: LibraryAnalysisJobServer;
  private owner = {};
  /** Runs received without their result, and controls received without their reply, for the current server. */
  private runs = 0;
  private controls = 0;
  constructor(private readonly send: (value: unknown) => void,
    private readonly createServer: (send: (value: unknown) => void) => LibraryAnalysisJobServer,
    private readonly native: { readonly busy?: boolean },
    private readonly recycled?: () => void) { this.replace(); }
  receive(value: unknown): Promise<void> {
    const received = message(value);
    if (received?.type === "recycle") { this.recycle(); return Promise.resolve(); }
    if (received?.type === "run") this.runs++;
    else if (received?.type === "control") this.controls++;
    return this.server.receive(value);
  }
  private recycle(): void {
    const ok = this.runs === 0 && this.controls === 0 && !this.native.busy;
    if (ok) { this.replace(); this.recycled?.(); }
    this.send({ version: 1, type: "recycled", ok });
  }
  private replace(): void {
    const owner = this.owner = {};
    this.runs = 0; this.controls = 0;
    this.server = this.createServer(value => {
      // A replaced server had nothing outstanding, so it has nothing legitimate to send: drop anything late.
      if (this.owner !== owner) return;
      const sent = message(value);
      if (sent?.type === "result") this.runs = Math.max(0, this.runs - 1);
      else if (sent?.type === "control") this.controls = Math.max(0, this.controls - 1);
      this.send(value);
    });
  }
}
