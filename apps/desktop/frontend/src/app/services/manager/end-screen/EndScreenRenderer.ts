import type { OsuClientAssetBundle } from "../../../../../../shared/osu-client-assets";
import type { ClipExportWidth } from "../clip-export-types";
import { pairedSkinNames, preparePairedResults } from "./paired-results";
import { loadClientFonts, type ClientFonts } from "./end-screen-assets";
import { overlayAt } from "./end-screen-motion";
import { LZ_MOD_TEX } from "./end-screen-format";
import type { EndScreenKind } from "./end-screen-plan";
import type { EndScreenScore } from "./end-screen-score";
import { loadStableSkinImages } from "./end-screen-skin";
import { createCardFontMeasure, drawHindsightCard, layoutHindsightCard, type CardOptions } from "./hindsight-card";
import { prepareCardAssets } from "./hindsight-card-assets";
import { drawLazerResults, layoutLazerResults } from "./lazer-results";
import { drawStableRanking, hasRequiredStableSkinImages, layoutStableRanking, stableSkinNames } from "./stable-ranking";

const WIDTH = 1920,
  HEIGHT = 1080;
type Paint = (ctx: CanvasRenderingContext2D, u: number) => void;
interface PrepareInput {
  kind: EndScreenKind;
  score: EndScreenScore;
  width: ClipExportWidth;
  comparison?: CardOptions["comparison"];
  clientAssets?: OsuClientAssetBundle;
  secondaryAssets?: OsuClientAssetBundle;
  skinFolders?: { skin: string; fallback: string };
}

function fontMeasure() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("The end screen measurement canvas is unavailable.");
  return createCardFontMeasure(ctx);
}

async function loadImage(url: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = url;
  await image.decode();
  return image;
}

export class EndScreenRenderer {
  private constructor(
    readonly kind: EndScreenKind,
    private readonly width: ClipExportWidth,
    private paint: Paint | undefined,
    private readonly fonts: ClientFonts[] = [],
    private readonly paired = false,
  ) {}

  static async prepare({
    kind,
    score,
    width,
    comparison,
    clientAssets,
    secondaryAssets,
    skinFolders,
  }: PrepareInput): Promise<EndScreenRenderer> {
    if (kind === "hindsight") {
      const other = comparison?.secondary;
      const mods = other && "mods" in other ? [...new Set([...score.mods, ...other.mods])] : score.mods;
      const options = { comparison, ...(await prepareCardAssets(mods)) };
      const layout = layoutHindsightCard(score, options, fontMeasure());
      return new EndScreenRenderer(kind, width, (ctx, u) => drawHindsightCard(ctx, layout, score, u, options));
    }
    if (clientAssets?.client !== kind) throw new Error("The selected client's end screen assets are unavailable.");
    const other = comparison?.secondary;
    if (other && "perfect" in other) throw new Error("Autoplay has no recorded client result.");
    const scores = other ? [score, other] : [score];
    const loaded = new Map<EndScreenScore["client"], ClientFonts>();
    try {
      // Decode large font atlases only once for a same-client pair.
      for (const play of scores) {
        if (loaded.has(play.client)) continue;
        const bundle = play.client === kind ? clientAssets : secondaryAssets;
        if (bundle?.client !== play.client) throw new Error("Missing client assets.");
        loaded.set(play.client, await loadClientFonts(bundle));
      }
      const stable = scores.filter(play => play.client === "stable");
      let images: Awaited<ReturnType<typeof loadStableSkinImages>> | undefined;
      if (stable.length) {
        if (!skinFolders) throw new Error("The stable results skin is unavailable.");
        images = await loadStableSkinImages(
          skinFolders.skin,
          skinFolders.fallback,
          stable.flatMap(play => other ? pairedSkinNames(play) : stableSkinNames(play)),
          loadImage,
        );
      }
      if (other && comparison) {
        const paint = preparePairedResults(score, other, comparison, images, loaded.get("lazer"), width);
        return new EndScreenRenderer(kind, width, paint, [...loaded.values()], true);
      }
      const fonts = loaded.get(kind);
      if (!fonts) throw new Error("Missing client fonts.");
      let paint: Paint;
      if (kind === "stable") {
        const skin = images;
        if (!skin || !hasRequiredStableSkinImages(score, skin)) throw new Error("The stable results skin is incomplete.");
        const layout = layoutStableRanking(score, skin, fontMeasure());
        paint = (ctx, u) => drawStableRanking(ctx, layout, score, u, skin, fonts);
      } else {
        for (const mod of score.mods) {
          const texture = LZ_MOD_TEX[mod === "V2" ? "SV2" : mod];
          if (texture && !fonts.lazer?.textures.has(`mods/mod-${texture}.png`))
            throw new Error("The lazer results mod artwork is unavailable.");
        }
        const layout = layoutLazerResults(score, fonts);
        paint = (ctx, u) => drawLazerResults(ctx, layout, score, u, fonts);
      }
      return new EndScreenRenderer(kind, width, paint, [...loaded.values()]);
    } catch (error) {
      loaded.forEach(fonts => fonts.dispose());
      throw error;
    }
  }

  /** The caller preserves the last replay frame, including its stats, on a separate canvas. */
  compose(ctx: CanvasRenderingContext2D, replay: CanvasImageSource | undefined, u: number): void {
    if (!this.paint) throw new Error("The end screen renderer has been disposed.");
    const scale = this.width / WIDTH;
    const { replayOpacity, dipOpacity, fadeOpacity } = overlayAt(this.kind, u, this.paired);
    ctx.save();
    try {
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
      this.paint(ctx, u);
      if (replay && replayOpacity > 0) {
        ctx.globalAlpha = replayOpacity;
        ctx.drawImage(replay, 0, 0, WIDTH, HEIGHT);
      }
      ctx.fillStyle = "#000";
      if (dipOpacity > 0) {
        ctx.globalAlpha = dipOpacity;
        ctx.fillRect(0, 0, WIDTH, HEIGHT);
      }
      if (fadeOpacity > 0) {
        ctx.globalAlpha = fadeOpacity;
        ctx.fillRect(0, 0, WIDTH, HEIGHT);
      }
    } finally {
      ctx.restore();
    }
  }

  dispose(): void {
    this.paint = undefined;
    for (const fonts of this.fonts.splice(0)) fonts.dispose();
  }
}
