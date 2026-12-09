const WIDTH = 1920,
  HEIGHT = 1080;

export function imageSize(image: CanvasImageSource) {
  if ("naturalWidth" in image) return [image.naturalWidth, image.naturalHeight];
  if ("videoWidth" in image) return [image.videoWidth, image.videoHeight];
  if ("displayWidth" in image) return [image.displayWidth, image.displayHeight];
  const w = image.width,
    h = image.height;
  return [typeof w === "number" ? w : w.baseVal.value, typeof h === "number" ? h : h.baseVal.value];
}

export function radial(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  rx: number,
  ry: number,
  stops: Array<[number, string]>,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(rx, ry);
  const fill = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  stops.forEach(([at, colour]) => fill.addColorStop(at, colour));
  ctx.fillStyle = fill;
  ctx.fillRect(-x / rx, -y / ry, WIDTH / rx, HEIGHT / ry);
  ctx.restore();
}

/** Draw the map at CSS background-size: cover, or its stand-in when no image was decoded. */
export function drawEndScreenBackground(ctx: CanvasRenderingContext2D, image?: CanvasImageSource) {
  const [w, h] = image ? imageSize(image) : [0, 0];
  if (image && w > 0 && h > 0) {
    const scale = Math.max(WIDTH / w, HEIGHT / h);
    ctx.drawImage(image, (WIDTH - w * scale) / 2, (HEIGHT - h * scale) / 2, w * scale, h * scale);
  } else {
    const angle = (160 * Math.PI) / 180;
    const length = WIDTH * Math.abs(Math.sin(angle)) + HEIGHT * Math.abs(Math.cos(angle));
    const dx = (Math.sin(angle) * length) / 2,
      dy = (-Math.cos(angle) * length) / 2;
    const base = ctx.createLinearGradient(WIDTH / 2 - dx, HEIGHT / 2 - dy, WIDTH / 2 + dx, HEIGHT / 2 + dy);
    base.addColorStop(0, "#2a3350");
    base.addColorStop(0.6, "#151827");
    base.addColorStop(1, "#0f1117");
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
    radial(ctx, 0.55 * WIDTH, 0.6 * HEIGHT, 0.4 * WIDTH, 0.5 * HEIGHT, [
      [0, "rgba(199,179,255,.4)"],
      [0.7, "transparent"],
    ]);
    radial(ctx, 0.2 * WIDTH, 0.8 * HEIGHT, 0.5 * WIDTH, 0.6 * HEIGHT, [
      [0, "rgba(255,122,160,.45)"],
      [0.65, "transparent"],
    ]);
    radial(ctx, 0.78 * WIDTH, 0.3 * HEIGHT, 0.6 * WIDTH, 0.8 * HEIGHT, [
      [0, "rgba(124,196,245,.55)"],
      [0.6, "transparent"],
    ]);
  }
}
