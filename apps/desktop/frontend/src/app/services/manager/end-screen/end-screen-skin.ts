import { promises as fs } from "fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "path";
import { pathToFileURL } from "url";
import { generateDefaultSkinConfig, parseSkinIni } from "@rewind/osu/skin";

export interface StableSkinSprite {
  image: CanvasImageSource;
  hd: boolean;
}

export interface StableSkinImages {
  skinName: string;
  scoreOverlap?: number;
  get(name: string): StableSkinSprite | undefined;
}

/** List each requested directory once and retain its real filename (including case). */
async function skinDirectory(folder: string) {
  interface DirectoryListing {
    files: Map<string, string>;
    directories: Map<string, string>;
  }
  const empty: DirectoryListing = { files: new Map(), directories: new Map() };
  const listings = new Map<string, Promise<DirectoryListing>>();
  const root = resolve(folder);
  const realRoot = await fs.realpath(root).catch(() => undefined);
  function list(directory: string): Promise<DirectoryListing> {
    let listing = listings.get(directory);
    if (!listing) {
      listing = (async () => {
        if (!realRoot) return empty;
        const realDirectory = await fs.realpath(directory);
        const child = relative(realRoot, realDirectory);
        if (child === ".." || child.startsWith(".." + sep) || isAbsolute(child)) return empty;
        const files = new Map<string, string>();
        const directories = new Map<string, string>();
        for (const item of await fs.readdir(realDirectory, { withFileTypes: true })) {
          const key = item.name.toLowerCase();
          const path = join(realDirectory, item.name);
          if (item.isFile()) files.set(key, path);
          else if (item.isDirectory() || item.isSymbolicLink()) directories.set(key, path);
        }
        return { files, directories };
      })().catch(() => empty);
      listings.set(directory, listing);
    }
    return listing;
  }
  const rootListing = await list(root);
  const ini = rootListing.files.get("skin.ini");
  const config = ini
    ? await fs
        .readFile(ini, "utf8")
        .then(parseSkinIni)
        .catch(() => generateDefaultSkinConfig(false))
    : generateDefaultSkinConfig(false);
  return {
    config,
    folder,
    available: rootListing !== empty,
    async find(name: string) {
      if (!/^[a-zA-Z0-9-]+$/.test(name)) return [];
      const prefix = config.fonts.scorePrefix.replace(/\\/g, "/");
      const stem = name.startsWith("score-") ? prefix + name.slice(5) : name;
      if (isAbsolute(stem) || stem.split("/").includes("..")) return [];
      const components = stem.split("/").filter((part) => part && part !== ".");
      const key = components.pop()?.toLowerCase();
      if (!key) return [];
      let listing = rootListing;
      for (const component of components) {
        const child = listing.directories.get(component.toLowerCase());
        if (!child) return [];
        listing = await list(child);
      }
      // The still-texture resolver uses animation frame zero when a judgement has no static sprite.
      const stems = /^(hit0|hit50|hit100|hit100k|hit300|hit300g)$/.test(name) ? [key, key + "-0"] : [key];
      return stems.flatMap((candidate) =>
        [true, false].flatMap((hd) => {
          const actual = listing.files.get(candidate + (hd ? "@2x.png" : ".png"));
          return actual ? [{ url: pathToFileURL(actual).href, hd }] : [];
        }),
      );
    },
  };
}

export async function loadStableSkinImages(
  skinFolder: string,
  fallbackFolder: string,
  names: readonly string[],
  loadImage: (url: string) => Promise<CanvasImageSource>,
): Promise<StableSkinImages> {
  const folders = await Promise.all([...new Set([resolve(skinFolder), resolve(fallbackFolder)])].map(skinDirectory));
  const sprites = new Map<string, StableSkinSprite>();
  await Promise.all(
    [...new Set(names)].map(async (name) => {
      for (const folder of folders) {
        for (const { url, hd } of await folder.find(name)) {
          try {
            const image = await loadImage(url);
            sprites.set(name, { image, hd });
            return;
          } catch {
            // A corrupt custom PNG can still have a usable SD or fallback counterpart.
          }
        }
      }
    }),
  );
  const metadata = folders.find((folder) => folder.available) ?? folders[0];
  const { general, fonts } = metadata.config;
  return {
    skinName: general.name || basename(metadata.folder),
    scoreOverlap: Number.isFinite(fonts.scoreOverlap)
      ? fonts.scoreOverlap
      : generateDefaultSkinConfig(false).fonts.scoreOverlap,
    get: (name) => sprites.get(name),
  };
}
