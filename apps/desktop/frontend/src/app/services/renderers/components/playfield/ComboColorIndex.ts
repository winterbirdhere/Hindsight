import { type Beatmap, HitCircle, isHitCircle, isSlider } from "@osujs/core";

const indexesByMap = new WeakMap<Beatmap, ReadonlyMap<string, number>>();

/**
 * Which of the skin's combo colours an object uses. osu! moves to the next colour before drawing a combo, so a map opens
 * on Combo2, and a skin's own colours ignore the map's colour skips and spinners. `comboSetIndex` counts both, and hit
 * sounds rely on it, so combos are counted here from the objects that carry number 1.
 */
export function comboColorIndex(beatmap: Beatmap | undefined, target: HitCircle): number {
  if (!beatmap) return target.comboSetIndex + 1;
  let indexes = indexesByMap.get(beatmap);
  if (!indexes) {
    const counted = new Map<string, number>();
    let combo = 0;
    for (const object of beatmap.hitObjects) {
      const head = isHitCircle(object) ? object : isSlider(object) ? object.head : undefined;
      if (!head) continue;
      if (head.withinComboSetIndex === 0) combo++;
      counted.set(head.id, combo);
    }
    indexesByMap.set(beatmap, (indexes = counted));
  }
  return indexes.get(target.id) ?? target.comboSetIndex + 1;
}
