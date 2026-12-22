import type { OsuClientAssetBundle } from "../../../../../../shared/osu-client-assets";
import type { ClipExportWidth } from "../clip-export-types";
import { REWIND_COLORS, REWIND_FONTS } from "../../../styles/tokens";
import { loadClientFonts, type ClientFonts } from "./end-screen-assets";
import { overlayAt } from "./end-screen-motion";
import { LZ_MOD_TEX, niceDate } from "./end-screen-format";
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
    private layers: { kind: EndScreenKind; paint: Paint }[],
    private readonly fonts: ClientFonts[] = [],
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
      return new EndScreenRenderer(kind, width, [{ kind, paint: (ctx, u) => drawHindsightCard(ctx, layout, score, u, options) }]);
    }
    if (clientAssets?.client !== kind) throw new Error("The selected client's end screen assets are unavailable.");
    const other = comparison?.secondary;
    if (other && "perfect" in other) throw new Error("Autoplay has no recorded client result.");
    const scores = other ? [score, other] : [score];
    const loaded = new Map<EndScreenScore["client"], ClientFonts>();
    try {
      // Decode large font atlases only once for a same-client pair. Both
      // Stable plays can require different grades, mod icons and score digits.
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
          stable.flatMap(play => stableSkinNames(play)),
          loadImage,
        );
      }
      const layers = scores.map((play, index) => {
        const fonts = loaded.get(play.client);
        if (!fonts) throw new Error("Missing client fonts.");
        let paint: Paint;
        if (play.client === "stable") {
          const skin = images;
          if (!skin || !hasRequiredStableSkinImages(play, skin)) throw new Error("The stable results skin is incomplete.");
          const layout = layoutStableRanking(play, skin, fontMeasure(), !!comparison);
          paint = (ctx, u) => drawStableRanking(ctx, layout, play, u, skin, fonts);
        } else {
          for (const mod of play.mods) {
            const texture = LZ_MOD_TEX[mod === "V2" ? "SV2" : mod];
            if (texture && !fonts.lazer?.textures.has(`mods/mod-${texture}.png`))
              throw new Error("The lazer results mod artwork is unavailable.");
          }
          const layout = layoutLazerResults(play, fonts);
          paint = (ctx, u) => drawLazerResults(ctx, layout, play, u, fonts);
        }
        if (comparison) paint = comparisonPaint(paint, play, index === 0 ? "A" : "B", comparison.rates[index]);
        return { kind: play.client, paint };
      });
      if (comparison?.swapped) layers.reverse();
      return new EndScreenRenderer(kind, width, layers, [...loaded.values()]);
    } catch (error) {
      loaded.forEach(fonts => fonts.dispose());
      throw error;
    }
  }

  /** The caller preserves the last replay frame, including its stats, on a separate canvas. */
  compose(ctx: CanvasRenderingContext2D, replay: CanvasImageSource | undefined, u: number): void {
    if (!this.layers.length) throw new Error("The end screen renderer has been disposed.");
    const scale = this.width / WIDTH;
    for (const [index, layer] of this.layers.entries()) {
      const { replayOpacity, dipOpacity, fadeOpacity } = overlayAt(layer.kind, u);
      ctx.save();
      try {
        ctx.setTransform(scale, 0, 0, scale, 0, 0);
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = "source-over";
        if (this.layers.length === 2) {
          const left = index * WIDTH / 2;
          ctx.beginPath();
          ctx.rect(left, 0, WIDTH / 2, HEIGHT);
          ctx.clip();
          ctx.translate(left - WIDTH / 4, 0);
        }
        layer.paint(ctx, u);
        // The replay canvas is already split and swapped. Sample it in
        // full-frame coordinates, restricted by this lane's clip.
        if (this.layers.length === 2) ctx.setTransform(scale, 0, 0, scale, 0, 0);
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
  }

  dispose(): void {
    this.layers.length = 0;
    for (const fonts of this.fonts.splice(0)) fonts.dispose();
  }
}

function comparisonPaint(draw: Paint, play: EndScreenScore, side: "A" | "B", rate: number): Paint {
  const date = play.playedAt !== undefined && Number.isFinite(new Date(play.playedAt).getTime())
    ? niceDate(play.playedAt) : "";
  const details = [`osu!${play.client}`, rate !== 1 ? `${rate}×` : "", date].filter(Boolean).join("  ·  ");
  return (ctx, u) => {
    draw(ctx, u);
    ctx.fillStyle = REWIND_COLORS.bg;
    ctx.fillRect(480, 0, 960, 54);
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    ctx.font = `600 19px ${REWIND_FONTS.ui}`;
    ctx.beginPath();
    ctx.roundRect(500, 11, 32, 32, 6);
    if (side === "A") {
      ctx.fillStyle = REWIND_COLORS.controlActive;
      ctx.fill();
    } else {
      ctx.strokeStyle = "rgba(255,255,255,.35)";
      ctx.stroke();
    }
    ctx.fillStyle = REWIND_COLORS.textPrimary;
    ctx.fillText(side, 516, 27);
    ctx.textAlign = "left";
    ctx.font = `600 23px ${REWIND_FONTS.ui}`;
    ctx.fillText(play.player || "Unknown player", 544, 27, 410);
    ctx.textAlign = "right";
    ctx.font = `400 19px ${REWIND_FONTS.mono}`;
    ctx.fillStyle = REWIND_COLORS.textSecondary;
    ctx.fillText(details, 1418, 27, 450);
    ctx.fillStyle = REWIND_COLORS.statDivider;
    ctx.fillRect(480, 0, 1, HEIGHT);
  };
}
