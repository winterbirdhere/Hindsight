import { PersistentService } from "../core/service";
import { injectable } from "inversify";
import { JSONSchemaType } from "ajv";
import { BehaviorSubject, Subject } from "rxjs";
import { SkinLoader } from "./local/SkinLoader";
import { SkinId, skinIdToString, stringToSkinId } from "../../model/SkinId";
import { Skin } from "../../model/Skin";

export interface SkinSettings {
  // fallbackSkinId is rewind:OsuDefaultSkin
  preferredSkinId: string;
}

export const DEFAULT_SKIN_SETTINGS: SkinSettings = Object.freeze({
  preferredSkinId: "rewind:RewindDefaultSkin",
});
export const SkinSettingsSchema: JSONSchemaType<SkinSettings> = {
  type: "object",
  properties: {
    preferredSkinId: { type: "string", default: DEFAULT_SKIN_SETTINGS.preferredSkinId },
  },
  required: ["preferredSkinId"],
};

@injectable()
export class SkinSettingsStore extends PersistentService<SkinSettings> {
  key = "Skin";
  schema = SkinSettingsSchema;

  getDefaultValue(): SkinSettings {
    return DEFAULT_SKIN_SETTINGS;
  }

  setPreferredSkinId(preferredSkinId: string) {
    this.changeSettings((s) => (s.preferredSkinId = preferredSkinId));
  }
}

@injectable()
export class SkinHolder {
  private skin: Skin;
  readonly changed$ = new Subject<void>();

  constructor() {
    this.skin = Skin.EMPTY;
  }

  getSkin(): Skin {
    return this.skin;
  }

  setSkin(skin: Skin) {
    this.skin = skin;
    this.changed$.next();
  }
}

@injectable()
export class SkinManager {
  skinList$: BehaviorSubject<string[]>;
  private skinLoadSequence = 0;
  private scanSequence = 0;
  private loading = false;

  constructor(
    private readonly skinLoader: SkinLoader,
    private readonly skinSettingsStore: SkinSettingsStore,
    private readonly skinHolder: SkinHolder,
  ) {
    this.skinList$ = new BehaviorSubject<string[]>([]);
  }

  async loadSkin(skinId: SkinId) {
    const sequence = ++this.skinLoadSequence;
    this.loading = true;
    let skin: Skin;
    try {
      skin = await this.skinLoader.loadSkin(skinId);
    } catch (error) {
      // An obsolete request must not display an error or trigger startup's
      // default-skin fallback after the user has chosen another skin.
      if (sequence !== this.skinLoadSequence) return;
      throw error;
    } finally {
      if (sequence === this.skinLoadSequence) this.loading = false;
    }
    if (sequence !== this.skinLoadSequence) return;
    this.skinSettingsStore.setPreferredSkinId(skinIdToString(skinId));
    this.skinHolder.setSkin(skin);
  }

  async loadPreferredSkin() {
    const { preferredSkinId } = this.skinSettingsStore.settings;
    let sequence = this.skinLoadSequence;

    try {
      console.log(`Loading preferred skin from preferences: ${preferredSkinId}`);
      const skinId = stringToSkinId(preferredSkinId);
      // Parsing can fail before loadSkin allocates its request number.
      sequence = this.skinLoadSequence + 1;
      await this.loadSkin(skinId);
    } catch (e) {
      if (sequence !== this.skinLoadSequence) return;
      console.error(`Could not load preferred skin '${preferredSkinId}' so falling back to default`);
      await this.loadSkin(stringToSkinId(DEFAULT_SKIN_SETTINGS.preferredSkinId));
    }
  }

  /** The skin the viewer is using now; the Library welcome draws with it. */
  currentSkin(): Skin {
    return this.skinHolder.getSkin();
  }

  async loadSkinList(refreshCurrent = false): Promise<string | undefined> {
    const scan = ++this.scanSequence;
    const selection = this.skinLoadSequence;
    let names: string[];
    try {
      names = await this.skinLoader.loadSkinList();
    } catch (error) {
      if (scan !== this.scanSequence) return;
      this.skinList$.next([]);
      throw error;
    }
    if (scan !== this.scanSequence) return;
    this.skinList$.next(names);
    if (!refreshCurrent || selection !== this.skinLoadSequence || this.loading) return;
    const preferred = this.skinSettingsStore.settings.preferredSkinId;
    if (!preferred.startsWith("osu:")) return;
    const id = stringToSkinId(preferred);
    if (!names.some(name => name.toLowerCase() === id.name.toLowerCase())) return id.name;
    try {
      await this.loadSkin(id);
    } catch {
      if (scan === this.scanSequence) return id.name;
    }
    return undefined;
  }
}
