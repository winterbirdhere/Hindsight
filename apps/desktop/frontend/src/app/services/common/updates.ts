import { JSONSchemaType } from "ajv";
import { BehaviorSubject } from "rxjs";
import { isNewerVersion, UpdateCheckResult } from "../../../../../shared/update-check";
import { frontendAPI } from "../../api";
import { PersistentService } from "../core/service";

export interface UpdateSettings {
  enabled: boolean;
  /** When the last request was sent, whether or not it was answered. */
  lastCheckedAt: number;
  /** The newest version GitHub had, or "" when that was the installed one. */
  newestVersion: string;
  /** The newer version the player has already been shown in Settings. */
  seenVersion: string;
}

/** What the last check in this window came to. A newer version is not a status: it stays known between windows. */
export type UpdateStatus = "idle" | "checking" | "current" | "failed";

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_UPDATE_SETTINGS: UpdateSettings = Object.freeze({
  enabled: true,
  lastCheckedAt: 0,
  newestVersion: "",
  seenVersion: "",
});
const UpdateSettingsSchema: JSONSchemaType<UpdateSettings> = {
  type: "object",
  properties: {
    enabled: { type: "boolean", default: DEFAULT_UPDATE_SETTINGS.enabled },
    lastCheckedAt: { type: "number", default: DEFAULT_UPDATE_SETTINGS.lastCheckedAt },
    newestVersion: { type: "string", default: DEFAULT_UPDATE_SETTINGS.newestVersion },
    seenVersion: { type: "string", default: DEFAULT_UPDATE_SETTINGS.seenVersion },
  },
  required: ["enabled", "lastCheckedAt", "newestVersion", "seenVersion"],
};

/** Knows whether a newer Hindsight exists. It asks when Hindsight starts, at most once a day, and never downloads. */
export class UpdateService extends PersistentService<UpdateSettings> {
  key = "update-settings";
  schema = UpdateSettingsSchema;
  readonly status$ = new BehaviorSubject<UpdateStatus>("idle");
  private appVersion = "";

  constructor(
    private readonly request: (automatic: boolean) => Promise<UpdateCheckResult>,
    private readonly now: () => number = Date.now,
  ) {
    super();
  }

  getDefaultValue(): UpdateSettings {
    return DEFAULT_UPDATE_SETTINGS;
  }

  start(appVersion: string) {
    this.appVersion = appVersion;
    this.init();
    const age = this.now() - this.settings.lastCheckedAt;
    // A negative age means the clock was moved back. Waiting for it to catch up could take years.
    if (this.settings.enabled && (age < 0 || age >= DAY_MS)) void this.check(true);
  }

  /** The newer version, or "" when there is none, or when it has been installed since. */
  get availableVersion(): string {
    const { newestVersion } = this.settings;
    return isNewerVersion(newestVersion, this.appVersion) ? newestVersion : "";
  }

  get unseen(): boolean {
    return this.availableVersion !== "" && this.availableVersion !== this.settings.seenVersion;
  }

  setEnabled(enabled: boolean) {
    this.changeSettings((settings) => (settings.enabled = enabled));
  }

  markSeen() {
    const version = this.availableVersion;
    this.changeSettings((settings) => (settings.seenVersion = version));
  }

  checkNow(): Promise<void> {
    return this.check(false);
  }

  private async check(automatic: boolean): Promise<void> {
    if (this.status$.getValue() === "checking") return;
    this.status$.next("checking");
    this.changeSettings((settings) => (settings.lastCheckedAt = this.now()));
    const result = await this.request(automatic).catch((): UpdateCheckResult => ({ status: "UNAVAILABLE" }));
    if (result.status === "UNAVAILABLE") {
      this.status$.next(automatic ? "idle" : "failed");
      return;
    }
    const version = result.status === "NEWER" ? result.version : "";
    this.changeSettings((settings) => (settings.newestVersion = version));
    this.status$.next(version ? "idle" : "current");
  }
}

/** One for the window. `main.tsx` starts it. */
export const updates = new UpdateService((automatic) => frontendAPI.checkForUpdate(automatic));
