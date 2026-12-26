import { promises as fsPromises } from "fs";
import { Blueprint, BlueprintSection, parseBlueprint } from "@osujs/core";
import { join } from "path";
import { createHash } from "crypto";
import { filterFilenamesInDirectory } from "@rewind/osu-local/utils";
import { injectable } from "inversify";
import { OsuFolderService } from "./OsuFolderService";
import { BlueprintInfo } from "../../../model/BlueprintInfo";
import { OsuDBDao } from "./OsuDBDao";

const { stat, readFile } = fsPromises;

const METADATA_SECTIONS_TO_READ: BlueprintSection[] = ["General", "Difficulty", "Events", "Metadata"];

function mapToLocalBlueprint(
  blueprint: Blueprint,
  osuFileName: string,
  folderName: string,
  md5Hash: string,
): BlueprintInfo {
  const { metadata } = blueprint.blueprintInfo;
  return {
    creator: "",
    title: metadata.title,
    osuFileName,
    folderName,
    bgFileName: metadata.backgroundFile,
    md5Hash,
    audioFileName: metadata.audioFile,
    artist: metadata.artist,
    lastPlayed: new Date(),
  };
}

// Basically just the identifier of the blueprint
type BlueprintMD5 = string;

/** A .osu file that was read before. `info` is missing when the file could not be understood. */
interface ReadFile {
  mtimeMs: number;
  size: number;
  info?: BlueprintInfo;
}

const pathKey = (path: string) => (process.platform === "win32" ? path.toLowerCase() : path);

/**
 * Service responsible for locating the blueprints.
 *
 * It mainly uses the `osu!.db` to get the majority of the blueprints. However, once the user imports new beatmaps,
 * the `osu!.db` doesn't get immediately updated (no flushing), thus we have to find out which ones were added by
 * manually looking for new files.
 */
@injectable()
export class BlueprintLocatorService {
  private blueprints: Record<BlueprintMD5, BlueprintInfo> = {};
  private lastRead?: { osuFolder: string; songsFolder: string; dbTime: number; songsTime: number };
  private readInFlight?: Promise<Record<BlueprintMD5, BlueprintInfo>>;
  private refreshInFlight?: Promise<Record<BlueprintMD5, BlueprintInfo>>;
  private readonly filesRead = new Map<string, ReadFile>();

  constructor(private readonly osuDbDao: OsuDBDao, private readonly osuFolderService: OsuFolderService) {}

  private get songsFolder() {
    return this.osuFolderService.songsFolder$.getValue();
  }

  /**
   * Reading a large Songs folder takes about a minute. A file is therefore only read when its time differs from the
   * one osu!.db or an earlier read recorded with its checksum. `trustTimes` turns that off.
   */
  private async completeRead(refresh = false, trustTimes = true): Promise<Record<BlueprintMD5, BlueprintInfo>> {
    for (;;) {
      const songsFolder = await this.osuFolderService.whenReady();
      const osuFolder = this.osuFolderService.getOsuFolder();
      const isCurrentFolder = () =>
        songsFolder === this.songsFolder && osuFolder === this.osuFolderService.getOsuFolder();
      try {
        const databaseBlueprints = await this.osuDbDao.getAllBlueprints();
        const dbTime = this.osuDbDao.cachedTime;
        const songsTime = (await stat(songsFolder)).mtimeMs;
        if (!isCurrentFolder()) continue;
        const previous = this.lastRead;
        if (
          !refresh &&
          previous?.osuFolder === osuFolder &&
          previous.songsFolder === songsFolder &&
          previous.dbTime === dbTime &&
          previous.songsTime === songsTime
        )
          return this.blueprints;

        // Never append filesystem discoveries into the DAO's cached snapshot.
        console.log(`Reading the osu!/Songs folder: ${songsFolder}`);
        // A miss may be an in-place edit: neither ancestor directory timestamp
        // necessarily changes, so this explicit retry inspects all mapsets.
        const candidates = await getNewFolderCandidates(songsFolder, new Date(refresh ? -8640000000000000 : dbTime));
        const rescanned = new Set(candidates.map(pathKey));
        const recorded = new Map(
          databaseBlueprints.map((map) => [pathKey(join(map.folderName, map.osuFileName)), map] as const),
        );
        const freshBlueprints = refresh
          ? []
          : databaseBlueprints.filter((map) => !rescanned.has(pathKey(map.folderName)));
        const readFolder = async (songFolder: string): Promise<BlueprintInfo[]> => {
          const discovered: BlueprintInfo[] = [];
          let osuFiles: string[];
          try {
            osuFiles = await listOsuFiles(join(songsFolder, songFolder));
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return discovered;
            throw error;
          }
          for (const osuFile of osuFiles) {
            if (!isCurrentFolder()) break;
            const fileName = join(songsFolder, songFolder, osuFile);
            let data: Buffer;
            let file: ReadFile;
            try {
              const { mtimeMs, size } = await stat(fileName);
              file = { mtimeMs, size };
              if (trustTimes) {
                const map = recorded.get(pathKey(join(songFolder, osuFile)));
                if (map?.md5Hash && Math.abs((map.osuFileModifiedMs ?? NaN) - mtimeMs) < 2) {
                  discovered.push(map);
                  continue;
                }
                const earlier = this.filesRead.get(pathKey(fileName));
                if (earlier?.mtimeMs === mtimeMs && earlier.size === size) {
                  if (earlier.info) discovered.push(earlier.info);
                  continue;
                }
              }
              data = await readFile(fileName);
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
              throw error;
            }
            const md5Hash = createHash("md5").update(data).digest("hex");
            let blueprint: Blueprint;
            try {
              blueprint = parseBlueprint(data.toString("utf-8"), { sectionsToRead: METADATA_SECTIONS_TO_READ });
            } catch (error) {
              // A partial import or corrupt unrelated file must not hide valid maps.
              console.warn(`Could not index beatmap '${fileName}'`, error);
              this.filesRead.set(pathKey(fileName), file);
              continue;
            }
            file.info = mapToLocalBlueprint(blueprint, osuFile, songFolder, md5Hash);
            this.filesRead.set(pathKey(fileName), file);
            discovered.push(file.info);
          }
          return discovered;
        };
        // Limit concurrent disk reads. Preserve directory order when duplicate
        // checksums exist, regardless of the order in which reads finish.
        const batch = 4;
        for (let start = 0; start < candidates.length && isCurrentFolder(); start += batch) {
          const groups = await Promise.all(candidates.slice(start, start + batch).map(readFolder));
          for (const group of groups) for (const entry of group) freshBlueprints.push(entry);
        }
        if (!isCurrentFolder()) continue;
        const blueprints: Record<BlueprintMD5, BlueprintInfo> = {};
        for (const blueprint of freshBlueprints) blueprints[blueprint.md5Hash] = blueprint;
        this.blueprints = blueprints;
        this.lastRead = { osuFolder, songsFolder, dbTime, songsTime };
        return blueprints;
      } catch (error) {
        if (!isCurrentFolder()) continue;
        throw error;
      }
    }
  }

  getAllBlueprints(): Promise<Record<string, BlueprintInfo>> {
    if (this.refreshInFlight) return this.refreshInFlight;
    if (this.readInFlight) return this.readInFlight;
    const pending = this.completeRead();
    this.readInFlight = pending;
    const clear = () => {
      if (this.readInFlight === pending) this.readInFlight = undefined;
    };
    void pending.then(clear, clear);
    return pending;
  }

  private refreshBlueprints(trustTimes = true): Promise<Record<string, BlueprintInfo>> {
    if (this.refreshInFlight) return this.refreshInFlight;
    const pending = (async () => {
      // Never let an older normal scan overwrite a newer refreshed index.
      await this.readInFlight;
      return this.completeRead(true, trustTimes);
    })();
    this.refreshInFlight = pending;
    const clear = () => {
      if (this.refreshInFlight === pending) this.refreshInFlight = undefined;
    };
    void pending.then(clear, clear);
    return pending;
  }

  async getBlueprintByMD5(md5: string, refresh = false): Promise<BlueprintInfo | undefined> {
    if (this.refreshInFlight) {
      const prior = this.lastRead;
      // A new foreground replay may already have a locator. ScenarioManager
      // verifies the bytes and joins the refresh on mismatch or disappearance.
      if (!refresh && prior && prior.osuFolder === this.osuFolderService.getOsuFolder() &&
          prior.songsFolder === this.songsFolder && this.blueprints[md5]) {
        return this.blueprints[md5];
      }
      return (await this.refreshInFlight)[md5];
    }
    if (refresh) {
      const refused = this.blueprints[md5];
      const found = (await this.refreshBlueprints())[md5];
      // The caller already opened that file and it held something else, so its recorded time can't be trusted.
      if (found && refused && found.folderName === refused.folderName && found.osuFileName === refused.osuFileName)
        return (await this.refreshBlueprints(false))[md5];
      return found;
    }
    const maps = await this.getAllBlueprints();
    return maps[md5] ?? (await this.refreshBlueprints())[md5];
  }

  public async blueprintBg(md5: string): Promise<string | undefined> {
    const blueprintMetaData = await this.getBlueprintByMD5(md5);
    if (!blueprintMetaData) return undefined;
    const { osuFileName, folderName } = blueprintMetaData;
    const data = await readFile(join(this.songsFolder, folderName, osuFileName), { encoding: "utf-8" });
    const parsedBlueprint = parseBlueprint(data, { sectionsToRead: ["Events"] });
    // There is also an offset but let's ignore for now
    return parsedBlueprint.blueprintInfo.metadata.backgroundFile;
  }
}

// This might be a very expensive operation and should be done only once at startup. The new ones should be watched
// ~250ms at my Songs folder
export async function getNewFolderCandidates(songsFolder: string, importedLaterThan: Date): Promise<string[]> {
  return filterFilenamesInDirectory(songsFolder, async (fileName) => {
    try {
      const s = await stat(join(songsFolder, fileName));
      return s.mtime.getTime() > importedLaterThan.getTime() && s.isDirectory();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  });
}

export async function listOsuFiles(songFolder: string): Promise<string[]> {
  return filterFilenamesInDirectory(songFolder, async (fileName) => /\.osu$/i.test(fileName));
}
