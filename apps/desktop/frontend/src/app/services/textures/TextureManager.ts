import { injectable } from "inversify";
import { BaseTexture, Texture } from "pixi.js";

@injectable()
export class TextureManager {
  /**
   * Every call gives its caller a texture of its own, outside Pixi's shared cache: the caller releases it, and a
   * replay that is closing must never release the image a newer one has just loaded from the same file.
   */
  async loadTexture(url: string) {
    const base = new BaseTexture(url, { resolution: 1, resourceOptions: { autoLoad: false } });
    try {
      await base.resource.load();
      return new Texture(base);
    } catch (err) {
      base.destroy();
      return Texture.EMPTY;
    }
  }
}
