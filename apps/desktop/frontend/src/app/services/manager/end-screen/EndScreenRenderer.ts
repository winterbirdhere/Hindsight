import type { OsuClientAssetBundle } from "../../../../../../shared/osu-client-assets";
import type { ClipExportWidth } from "../clip-export-types";
import { loadClientFonts, type ClientFonts } from "./end-screen-assets";
import { overlayAt } from "./end-screen-motion";
import { LZ_MOD_TEX } from "./end-screen-format";
import type { EndScreenKind } from "./end-screen-plan";
import type { EndScreenScore } from "./end-screen-score";
import { loadStableSkinImages } from "./end-screen-skin";
import { createCardFontMeasure, drawHindsightCard, layoutHindsightCard } from "./hindsight-card";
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
  logo: boolean;
  clientAssets?: OsuClientAssetBundle;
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
    private paint?: Paint,
    private fonts?: ClientFonts,
  ) {}

  static async prepare({
    kind,
    score,
    width,
    logo,
    clientAssets,
    skinFolders,
  }: PrepareInput): Promise<EndScreenRenderer> {
    if (kind === "hindsight") {
      const options = { logo, ...(await prepareCardAssets(score.mods)) };
      const layout = layoutHindsightCard(score, options, fontMeasure());
      return new EndScreenRenderer(kind, width, (ctx, u) => drawHindsightCard(ctx, layout, score, u, options));
    }
    if (clientAssets?.client !== kind) throw new Error("The selected client's end screen assets are unavailable.");
    const fonts = await loadClientFonts(clientAssets);
    try {
      if (kind === "stable") {
        if (!skinFolders) throw new Error("The stable results skin is unavailable.");
        const images = await loadStableSkinImages(
          skinFolders.skin,
          skinFolders.fallback,
          stableSkinNames(score),
          loadImage,
        );
        if (!hasRequiredStableSkinImages(score, images)) throw new Error("The stable results skin is incomplete.");
        const layout = layoutStableRanking(score, images, fontMeasure());
        return new EndScreenRenderer(
          kind,
          width,
          (ctx, u) => drawStableRanking(ctx, layout, score, u, images, fonts),
          fonts,
        );
      }
      for (const mod of score.mods) {
        const texture = LZ_MOD_TEX[mod === "V2" ? "SV2" : mod];
        if (texture && !fonts.lazer?.textures.has(`mods/mod-${texture}.png`))
          throw new Error("The lazer results mod artwork is unavailable.");
      }
      const layout = layoutLazerResults(score, fonts);
      return new EndScreenRenderer(kind, width, (ctx, u) => drawLazerResults(ctx, layout, score, u, fonts), fonts);
    } catch (error) {
      fonts.dispose();
      throw error;
    }
  }

  /** The caller preserves the last replay frame, including its stats, on a separate canvas. */
  compose(ctx: CanvasRenderingContext2D, replay: CanvasImageSource | undefined, u: number): void {
    if (!this.paint) throw new Error("The end screen renderer has been disposed.");
    const { replayOpacity, dipOpacity, fadeOpacity } = overlayAt(this.kind, u);
    const scale = this.width / WIDTH;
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
    this.fonts?.dispose();
    this.fonts = undefined;
  }
}
