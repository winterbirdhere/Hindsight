import { promises as fs } from "fs";
import { isAbsolute, join } from "path";
import type { OsuClientAssetBundle, OsuClientAssetProbe, OsuClientName } from "../../../../shared/osu-client-assets";
import { checkedSlice, MAX_ASSEMBLY_BYTES } from "./binary";
import { readResourceByteArrays } from "./dotnet-resources";
import { readManifestResources } from "./pe-metadata";

const modTextures = [
  "hidden",
  "hard-rock",
  "double-time",
  "nightcore",
  "half-time",
  "daycore",
  "easy",
  "no-fail",
  "sudden-death",
  "perfect",
  "flashlight",
  "spun-out",
  "relax",
  "autopilot",
  "touch-device",
  "classic",
  "mirror",
  "difficulty-adjust",
  "blinds",
  "strict-tracking",
  "accuracy-challenge",
  "target-practice",
  "traceable",
  "fade-in",
  "cinema",
  "autoplay",
  "score-v2",
];

function gameResources(): Map<string, string> {
  const entries = new Map<string, string>();
  function add(manifest: string, key: string) {
    entries.set("osu.Game.Resources." + manifest, "lazer/" + key);
  }
  for (const font of ["Torus-Regular", "Torus-Light", "Torus-SemiBold", "Torus-Bold", "Venera-Bold"]) {
    for (const suffix of [".bin", "_0.png"]) {
      const file = font + suffix;
      add("Fonts." + font.split("-")[0] + "." + file, "fonts/" + file);
    }
  }
  for (const icon of ["LeftCircle", "RulesetOsu"]) add("Textures.Icons." + icon + ".png", "icons/" + icon + ".png");
  add("Textures.Icons.BeatmapDetails.mod-icon.png", "icons/mod-icon.png");
  add("Textures.Online.avatar-guest.png", "icons/avatar-guest.png");
  for (const texture of modTextures) {
    const file = "mod-" + texture + ".png";
    add("Textures.Icons.Mods." + file, "mods/" + file);
  }
  return entries;
}
const gameWhitelist = gameResources();

/** Page names are declared in block 3 of binary BMFont v3. Only that font's numbered pages qualify. */
function requiredPages(descriptor: Buffer, font: string): string[] {
  if (descriptor.toString("ascii", 0, 3) !== "BMF" || descriptor.readUInt8(3) !== 3)
    throw new Error("Invalid atlas descriptor.");
  let pos = 4;
  while (pos < descriptor.length) {
    const kind = descriptor.readUInt8(pos),
      block = checkedSlice(descriptor, pos + 5, descriptor.readUInt32LE(pos + 1));
    if (kind === 3) {
      const names = block.toString("utf8").split("\0");
      if (names.pop() !== "" || !names.length || !names.every((name, i) => name === font + "_" + i + ".png"))
        throw new Error("Invalid atlas page list.");
      return names;
    }
    pos += 5 + block.length;
  }
  throw new Error("Missing atlas page list.");
}

interface InstalledFile {
  path: string;
  size: number;
  mtimeMs: number;
}
type SelectedFiles = Record<string, ArrayBuffer>;
async function fileIdentity(path: string): Promise<InstalledFile> {
  const stamp = await fs.stat(path);
  if (!stamp.isFile() || !stamp.size || stamp.size > MAX_ASSEMBLY_BYTES)
    throw new Error("Unavailable client assembly.");
  return { path, size: stamp.size, mtimeMs: stamp.mtimeMs };
}
async function readInstalled(file: InstalledFile) {
  const bytes = await fs.readFile(file.path);
  const after = await fileIdentity(file.path);
  if (bytes.length !== file.size || after.size !== file.size || after.mtimeMs !== file.mtimeMs)
    throw new Error("Client assembly changed during reading.");
  return bytes;
}

/** Probe only indexes and checks the directories. Copying happens here only when building an IPC bundle. */
function selectFile(files: SelectedFiles | undefined, key: string, bytes: Uint8Array) {
  if (!bytes.length) throw new Error("Empty client asset.");
  if (files) files[key] = new Uint8Array(bytes).buffer;
}
function readStable(buffer: Buffer, files?: SelectedFiles) {
  const resources = readManifestResources(buffer);
  const [entry] = resources;
  if (resources.size !== 1 || !entry[0].endsWith(".resources")) throw new Error("Missing stable resource store.");
  const { offset, length } = entry[1];
  const aller = readResourceByteArrays(checkedSlice(buffer, offset, length), new Set(["Aller"])).get("Aller");
  if (!aller) throw new Error("Missing stable UI font.");
  selectFile(files, "stable/Aller.ttf", aller);
}
function readLazer(buffer: Buffer, assembly: "game" | "framework", files?: SelectedFiles) {
  const resources = readManifestResources(buffer);
  function resource(name: string) {
    const range = resources.get(name);
    if (!range) throw new Error("Missing required client resource.");
    return checkedSlice(buffer, range.offset, range.length);
  }
  if (assembly === "game") {
    for (const [name, key] of gameWhitelist) selectFile(files, key, resource(name));
    return;
  }
  const prefix = "osu.Framework.Resources.Fonts.FontAwesome5.";
  for (const font of ["FontAwesome-Solid", "FontAwesome-Regular"]) {
    const descriptor = resource(prefix + font + ".fnt");
    selectFile(files, "lazer/fonts/" + font + ".fnt", descriptor);
    for (const name of requiredPages(descriptor, font))
      selectFile(files, "lazer/fonts/" + name, resource(prefix + name));
  }
}

interface CachedClient {
  key: string;
  probe?: Promise<boolean>;
  load?: Promise<OsuClientAssetBundle | undefined>;
}
export class OsuClientAssets {
  private readonly cache = new Map<OsuClientName, CachedClient>();
  constructor(
    private readonly stableFolder: () => string | null,
    private readonly localAppData = process.env.LOCALAPPDATA,
  ) {}

  async probe(): Promise<OsuClientAssetProbe> {
    const [stable, lazer] = await Promise.all([this.available("stable"), this.available("lazer")]);
    return { stable, lazer };
  }

  private async installed(client: OsuClientName) {
    const root = client === "stable" ? this.stableFolder() : this.localAppData;
    if (typeof root !== "string" || !isAbsolute(root)) throw new Error("Client folder is unavailable.");
    const paths =
      client === "stable"
        ? [join(root, "osu!ui.dll")]
        : ["osu.Game.Resources.dll", "osu.Framework.dll"].map((name) => join(root, "osulazer", "current", name));
    const files = await Promise.all(paths.map(fileIdentity));
    const key = JSON.stringify(files);
    let cached = this.cache.get(client);
    if (cached?.key !== key) {
      cached = { key };
      this.cache.set(client, cached);
    }
    return { cached, files };
  }
  private async collect(client: OsuClientName, installed: InstalledFile[], files?: SelectedFiles) {
    if (client === "stable") {
      readStable(await readInstalled(installed[0]), files);
      return;
    }
    readLazer(await readInstalled(installed[0]), "game", files);
    readLazer(await readInstalled(installed[1]), "framework", files);
  }
  private async available(client: OsuClientName): Promise<boolean> {
    try {
      const { cached, files } = await this.installed(client);
      if (cached.load) return Boolean(await cached.load);
      if (!cached.probe)
        cached.probe = this.collect(client, files)
          .then(() => true)
          .catch(() => {
            cached.probe = undefined;
            return false;
          });
      return await cached.probe;
    } catch {
      return false;
    }
  }
  async load(client: OsuClientName): Promise<OsuClientAssetBundle | undefined> {
    if (client !== "stable" && client !== "lazer") throw new Error("Invalid osu! client.");
    try {
      const { cached, files: installed } = await this.installed(client);
      if (!cached.load) {
        const files: SelectedFiles = {};
        cached.load = this.collect(client, installed, files)
          .then(() => ({ client, files }))
          .catch(() => {
            cached.load = undefined;
            cached.probe = undefined;
            return undefined;
          });
      }
      return await cached.load;
    } catch {
      return undefined;
    }
  }
}
