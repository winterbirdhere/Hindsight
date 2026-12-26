import { isNewerVersion, parseVersion, UpdateCheckResult } from "../../../shared/update-check";

// Not "releases/latest": GitHub leaves previews out of it, and every release before 1.0.0 is one.
const RELEASES_URL = "https://api.github.com/repos/winterbirdhere/Hindsight/releases?per_page=10";
const TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 1024 * 1024;

/** A failure whose text is ours, so it can be logged. */
class CheckFailure extends Error {}

async function readText(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) throw new CheckFailure("empty response");
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    bytes += value.byteLength;
    if (bytes > MAX_RESPONSE_BYTES) throw new CheckFailure("response exceeded size limit");
    text += decoder.decode(value, { stream: true });
  }
}

function newestVersion(releases: unknown, includePreviews: boolean): string {
  if (!Array.isArray(releases)) throw new CheckFailure("invalid release list");
  let newest: string | undefined;
  for (const release of releases) {
    const { tag_name: tag, draft, prerelease } = (release ?? {}) as Record<string, unknown>;
    if (typeof tag !== "string" || !tag.startsWith("v") || draft === true) continue;
    if (prerelease === true && !includePreviews) continue;
    const version = tag.slice(1);
    if (parseVersion(version) && (newest === undefined || isNewerVersion(version, newest))) newest = version;
  }
  if (newest === undefined) throw new CheckFailure("no release found");
  return newest;
}

/** Asks GitHub for Hindsight's public releases. The caller decides when: this always sends one request. */
export async function checkForUpdate(
  appVersion: string,
  fetchReleases: (url: string, init: RequestInit) => Promise<Response>,
): Promise<UpdateCheckResult> {
  const stop = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  try {
    const current = parseVersion(appVersion);
    if (!current) throw new CheckFailure("unknown app version");
    const read = async () => {
      const response = await fetchReleases(RELEASES_URL, {
        headers: { "User-Agent": `Hindsight/${appVersion}`, Accept: "application/vnd.github+json" },
        credentials: "omit",
        signal: stop.signal,
      });
      if (response.status !== 200) throw new CheckFailure(`HTTP ${response.status}`);
      return JSON.parse(await readText(response)) as unknown;
    };
    // One deadline for everything, including a response body that stops arriving.
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new CheckFailure("request timed out after 10 seconds")), TIMEOUT_MS);
    });
    const newest = newestVersion(await Promise.race([read(), deadline]), current.numbers[0] < 1);
    return isNewerVersion(newest, appVersion) ? { status: "NEWER", version: newest } : { status: "CURRENT" };
  } catch (error) {
    stop.abort();
    // Do not log the response or arbitrary remote error text.
    const code = /\bERR_[A-Z_]+/.exec(error instanceof Error ? error.message : "")?.[0];
    console.warn(`Update check unavailable: ${error instanceof CheckFailure ? error.message : code ?? "request failed"}`);
    return { status: "UNAVAILABLE" };
  } finally {
    clearTimeout(timer);
  }
}
