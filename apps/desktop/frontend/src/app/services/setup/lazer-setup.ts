import { frontendAPI } from "../../api";

export interface LazerCheck {
  directory?: string;
  status: string;
}

/** The main process uses the same saved or automatic source as Library, even before indexing finishes. */
export async function inspectLazer(): Promise<LazerCheck> {
  try {
    const result = await frontendAPI.library.request({ method: "inspect-lazer" });
    if (result && typeof result === "object" && "status" in result && typeof result.status === "string") {
      if (result.status !== "ready") return { status: result.status };
      if ("directory" in result && typeof result.directory === "string" && result.directory.trim()) {
        return { status: "ready", directory: result.directory };
      }
    }
  } catch {
    // Setup can still use stable or repair a missing Library preference with the native picker.
  }
  return { status: "unavailable" };
}

export function lazerIssue(status: string): string {
  if (status === "source-busy") return "Close osu!lazer, then try again.";
  if (status === "unsupported-schema") return "This version of the osu!lazer database isn’t supported.";
  if (status === "invalid-source" || status === "source-missing") return "Choose the osu!lazer data folder containing client.realm.";
  return "Couldn’t check osu!lazer. Try again or choose its data folder.";
}
