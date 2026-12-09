import type { OsuClientAssetBundle } from "../../../../../../shared/osu-client-assets";
import { fallbackFont, parseBmFont, type BmFont, type MeasureFallback } from "./bmfont";
import { LZ_MOD_TEX } from "./end-screen-format";

export const LAZER_FONT_FILES: Readonly<Record<string, string>> = {
  "Torus-Regular": "Torus-Regular.bin",
  "Torus-Light": "Torus-Light.bin",
  "Torus-SemiBold": "Torus-SemiBold.bin",
  "Torus-Bold": "Torus-Bold.bin",
  "Venera-Bold": "Venera-Bold.bin",
  "FA-Solid": "FontAwesome-Solid.fnt",
  "FA-Regular": "FontAwesome-Regular.fnt",
};
export const LAZER_ICONS = [
  "icons/avatar-guest.png",
  "icons/RulesetOsu.png",
  "icons/LeftCircle.png",
  "icons/mod-icon.png",
];
export interface LazerClientFonts {
  bmfonts: Map<string, BmFont>;
  textures: Map<string, CanvasImageSource>;
  measureFallback?: MeasureFallback;
}

export interface ClientFonts {
  stable?: { aller: string };
  lazer?: LazerClientFonts;
  dispose(): void;
}

export async function loadClientFonts(
  bundle: OsuClientAssetBundle,
  registry: FontFaceSet = document.fonts,
  createFace: (name: string, bytes: ArrayBuffer) => FontFace = (name, bytes) => new FontFace(name, bytes),
  decode: (bytes: ArrayBuffer) => Promise<ImageBitmap> = (bytes) =>
    createImageBitmap(new Blob([bytes], { type: "image/png" })),
): Promise<ClientFonts> {
  if (bundle.client === "lazer") return loadLazerFonts(bundle, decode);
  const bytes = bundle.files["stable/Aller.ttf"];
  if (bundle.client !== "stable" || !bytes?.byteLength) throw new Error("The stable results font is unavailable.");
  const face = createFace("Aller", bytes);
  await face.load();
  const faces = registry as FontFaceSet & { add(face: FontFace): void; delete(face: FontFace): boolean };
  faces.add(face);
  let registered = true;
  return {
    stable: { aller: face.family || "Aller" },
    dispose() {
      if (registered) faces.delete(face);
      registered = false;
    },
  };
}

async function loadLazerFonts(
  bundle: OsuClientAssetBundle,
  decode: (bytes: ArrayBuffer) => Promise<ImageBitmap>,
): Promise<ClientFonts> {
  const bmfonts = new Map<string, BmFont>(),
    textures = new Map<string, CanvasImageSource>(),
    owned = new Map<string, ImageBitmap>();
  const bytes = (name: string) => {
    const data = bundle.files["lazer/" + name];
    if (!data?.byteLength) throw Error("Missing lazer resource: " + name);
    return data;
  };
  const load = async (name: string) => {
    let image = owned.get(name);
    if (!image) {
      image = await decode(bytes(name));
      owned.set(name, image);
    }
    return image;
  };
  const dispose = () => {
    owned.forEach((image) => image.close());
    owned.clear();
    bmfonts.clear();
    textures.clear();
  };
  try {
    for (const [key, name] of Object.entries(LAZER_FONT_FILES)) {
      const font = parseBmFont(bytes("fonts/" + name)),
        pages: ImageBitmap[] = [];
      for (const page of font.pageNames) {
        if (!/^[\w-]+\.png$/i.test(page)) throw Error("Invalid atlas page name.");
        pages.push(await load("fonts/" + page));
      }
      for (const g of font.chars.values()) {
        const image = pages[g.page];
        if (g.w > 0 && g.h > 0 && (g.x + g.w > image.width || g.y + g.h > image.height))
          throw Error("Glyph lies outside its decoded atlas.");
      }
      bmfonts.set(key, { ...font, pages });
    }
    for (const name of LAZER_ICONS) textures.set(name, await load(name));
    for (const mod of Object.values(LZ_MOD_TEX)) {
      const name = "mods/mod-" + mod + ".png";
      if (bundle.files["lazer/" + name]) textures.set(name, await load(name));
    }
    let ctx: CanvasRenderingContext2D | null = null;
    const measureFallback: MeasureFallback = (text, size) => {
      ctx ??= document.createElement("canvas").getContext("2d");
      if (!ctx) throw Error("Missing canvas for font measurement.");
      ctx.font = fallbackFont(size);
      return ctx.measureText(text).width;
    };
    return { lazer: { bmfonts, textures, measureFallback }, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
