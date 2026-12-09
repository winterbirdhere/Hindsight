import { BaseImageResource, Container, Rectangle, Sprite, Texture } from "pixi.js";
import { OsuClassicNumber } from "./OsuClassicNumber";
import { calculateAccuracyDigits } from "../utils/numbers";

interface OsuClassicAccuracySettings {
  // Number between 0 and 1
  accuracy: number;
  overlap: number;
  digitTextures: Texture[];
  dotTexture: Texture;
  percentageTexture: Texture;
  maxWidth?: number;
  maxHeight?: number;
}

/** Some skins place their accuracy by padding the percent sign to the width of the entire osu! screen. */
function compactPercent(texture: Texture, digitWidth: number, digitHeight: number): Texture {
  const { baseTexture, frame } = texture;
  const { resolution, resource } = baseTexture;
  // If pixels are inaccessible, keep the area where a normal percent glyph follows the digits.
  let crop = new Rectangle(
    frame.x,
    frame.y,
    Math.min(frame.width, 2 * digitWidth),
    Math.min(frame.height, 2 * digitHeight),
  );
  if (resource instanceof BaseImageResource) {
    const canvas = document.createElement("canvas");
    // Bound readback memory even for 4K skin canvases. Texture coordinates below are in logical (@1x) units.
    const sampleScale = Math.min(resolution, 1024 / Math.max(frame.width, frame.height));
    canvas.width = Math.max(1, Math.ceil(frame.width * sampleScale));
    canvas.height = Math.max(1, Math.ceil(frame.height * sampleScale));
    const ctx = canvas.getContext("2d");
    if (ctx) {
      try {
        ctx.drawImage(
          resource.source,
          frame.x * resolution,
          frame.y * resolution,
          frame.width * resolution,
          frame.height * resolution,
          0,
          0,
          canvas.width,
          canvas.height,
        );
        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let left = canvas.width,
          top = canvas.height,
          right = 0,
          bottom = 0;
        for (let y = 0; y < canvas.height; y++) {
          for (let x = 0; x < canvas.width; x++) {
            // Alpha 1/255 is also used for deliberately invisible placement spacers.
            if (pixels[(y * canvas.width + x) * 4 + 3] <= 1) continue;
            left = Math.min(left, x);
            top = Math.min(top, y);
            right = Math.max(right, x + 1);
            bottom = Math.max(bottom, y + 1);
          }
        }
        if (!right) return Texture.EMPTY;
        const unitX = frame.width / canvas.width,
          unitY = frame.height / canvas.height;
        // Preserve the usual leading inset and baseline while discarding screen-sized offsets.
        const x = Math.max(0, Math.floor(left * unitX) - digitWidth);
        const y = Math.max(0, Math.floor(top * unitY) - digitHeight);
        crop = new Rectangle(
          frame.x + x,
          frame.y + y,
          Math.min(frame.width, Math.ceil(right * unitX)) - x,
          Math.min(frame.height, Math.ceil(bottom * unitY)) - y,
        );
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "SecurityError")) throw error;
      }
    }
  }
  return new Texture(baseTexture, crop);
}

export class OsuClassicAccuracy {
  container: Container;
  beforeNumber: OsuClassicNumber;
  afterNumber: OsuClassicNumber;
  dotSprite: Sprite;
  percentageSprite: Sprite;
  private compactPercentTextures = new WeakMap<
    Texture,
    { digitWidth: number; digitHeight: number; texture: Texture }
  >();

  constructor() {
    this.beforeNumber = new OsuClassicNumber();
    this.afterNumber = new OsuClassicNumber();
    this.dotSprite = new Sprite();
    this.percentageSprite = new Sprite();
    this.container = new Container();
    this.container.addChild(this.beforeNumber, this.dotSprite, this.afterNumber, this.percentageSprite);
  }

  prepare(settings: OsuClassicAccuracySettings) {
    const {
      accuracy,
      digitTextures,
      percentageTexture,
      dotTexture,
      maxWidth = Infinity,
      maxHeight = Infinity,
    } = settings;
    const digitWidths = digitTextures.map((t) => t.width);
    const digitWidth = Math.max(...digitWidths);
    const digitHeight = Math.max(...digitTextures.map((t) => t.height));
    let percent = percentageTexture;
    if (percent.width > 2 * digitWidth || percent.height > 2 * digitHeight) {
      let cached = this.compactPercentTextures.get(percentageTexture);
      if (!cached || cached.digitWidth !== digitWidth || cached.digitHeight !== digitHeight) {
        cached = { digitWidth, digitHeight, texture: compactPercent(percentageTexture, digitWidth, digitHeight) };
        this.compactPercentTextures.set(percentageTexture, cached);
      }
      percent = cached.texture;
    }
    // Guard against a skin's overlap advancing backwards past a glyph.
    const overlap = Math.min(
      settings.overlap,
      dotTexture.width,
      ...digitWidths,
      percent === Texture.EMPTY ? Infinity : percent.width,
    );
    const [beforeDigits, afterDigits] = calculateAccuracyDigits(accuracy);
    this.beforeNumber.prepare({ digits: beforeDigits, overlap, textures: digitTextures });
    this.afterNumber.prepare({ digits: afterDigits, overlap, textures: digitTextures });
    this.dotSprite.texture = dotTexture;
    this.percentageSprite.texture = percent;
    this.percentageSprite.visible = percent !== Texture.EMPTY;

    // All visible pieces, including the dot and percent sign, use the score font's overlap.
    let right = 0;
    for (let i = this.container.children.length - 1; i >= 0; i--) {
      const child = this.container.children[i] as Container;
      if (!child.visible) continue;
      child.position.set(right - child.width, 0);
      right = child.x + overlap;
    }

    // Only 100.00 has five digits. Reserve its width or the widest four digits so playback never resizes the font.
    const hasPercent = this.percentageSprite.visible;
    const digitsWidth = Math.max(digitWidths[1] + 4 * digitWidths[0] - 4 * overlap, 4 * digitWidth - 3 * overlap);
    const widest = digitsWidth + dotTexture.width - overlap + (hasPercent ? percent.width - overlap : 0);
    const tallest = Math.max(digitHeight, dotTexture.height, hasPercent ? percent.height : 0);
    this.container.scale.set(Math.min(1, maxWidth / Math.max(1, widest), maxHeight / Math.max(1, tallest)));
  }
}
