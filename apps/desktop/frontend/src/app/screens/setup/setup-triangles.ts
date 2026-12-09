/** One faint triangle behind the setup screen. */
export interface SetupTriangle {
  /** Centre, as a fraction of the page width. */
  x: number;
  /** Top of the shape, as a fraction of the page height. */
  y: number;
  /** Base width in CSS pixels. */
  size: number;
  /** Rise speed, in page heights per second. */
  speed: number;
  alpha: number;
  pink: boolean;
}

export const TRIANGLE_COUNT = 38;

const SIZE = [18, 88] as const;
const SPEED = [0.006, 0.018] as const;
const ALPHA = [0.012, 0.038] as const;
const PINK_SHARE = 0.3;
const WHITE_ALPHA = 0.7;
/** A triangle fully above the page (at most 88 px tall on a ~786 px page) re-enters below it. */
const WRAP_ABOVE = -0.12;
const WRAP_TO = 1.12;
const HEIGHT_RATIO = 0.866;

/** Accent pink (`REWIND_COLORS.accent`, #ff7aa0) as RGB, for alpha fills. */
const PINK_RGB = "255, 122, 160";

const between = (random: () => number, [low, high]: readonly [number, number]) => low + random() * (high - low);

/** Draws, per triangle in this order: x, y, size, speed, alpha, pink. */
export function createTriangles(random: () => number, count: number = TRIANGLE_COUNT): SetupTriangle[] {
  return Array.from({ length: count }, () => ({
    x: random(),
    y: random(),
    size: between(random, SIZE),
    speed: between(random, SPEED),
    alpha: between(random, ALPHA),
    pink: random() < PINK_SHARE,
  }));
}

export function advanceTriangles(triangles: SetupTriangle[], seconds: number): SetupTriangle[] {
  return triangles.map((triangle) => {
    const y = triangle.y - triangle.speed * seconds;
    return { ...triangle, y: y < WRAP_ABOVE ? WRAP_TO : y };
  });
}

/** Clears the canvas and fills each triangle upright: base `size`, height `size × 0.866`. */
export function drawTriangles(
  ctx: CanvasRenderingContext2D,
  triangles: SetupTriangle[],
  width: number,
  height: number,
): void {
  ctx.clearRect(0, 0, width, height);
  for (const { x, y, size, alpha, pink } of triangles) {
    const cx = x * width;
    const top = y * height;
    const bottom = top + size * HEIGHT_RATIO;
    ctx.fillStyle = pink ? `rgba(${PINK_RGB}, ${alpha})` : `rgba(255, 255, 255, ${+(alpha * WHITE_ALPHA).toFixed(4)})`;
    ctx.beginPath();
    ctx.moveTo(cx, top);
    ctx.lineTo(cx + size / 2, bottom);
    ctx.lineTo(cx - size / 2, bottom);
    ctx.closePath();
    ctx.fill();
  }
}
