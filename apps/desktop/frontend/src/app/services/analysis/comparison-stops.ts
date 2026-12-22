import type { ReplayAnalysisEvent } from "@osujs/core";
import type { ReplayError } from "./replay-events";

/** Both indices refer to the original per-play error lists, even when a stop is shared. */
export interface ComparisonStop {
  key: string;
  time: number;
  aIndex?: number;
  bIndex?: number;
  inB: boolean;
}

export const aStopKey = (error: ReplayError): string => `A:${error.id}`;

/** Resolve local event IDs only within their own play. Component IDs belong to the shared chart. */
function occurrences(errors: readonly ReplayError[], events: readonly ReplayAnalysisEvent[], duration: number) {
  const components = new Map<string, { componentId: string; componentType: string; sliderId: string }>();
  for (const event of events) {
    if (event.type === "SliderBreak" || event.type === "SliderComponentMiss") components.set(event.eventId, event);
  }
  return errors.flatMap((error, index) => {
    if (!(error.time >= 0 && error.time <= duration)) return [];
    const slider = error.sliderId;
    const component = slider ? components.get(error.id) : undefined;
    const kind = component?.componentType ?? error.sliderComponentType;
    const object = slider ?? error.hitObjectId;
    // Old summaries can lack the raw component. Never join a known tick to a parent
    // or use a timestamp alone to pair two different or ambiguous components.
    const key = !object ? undefined : !slider ? ["object", object] :
      component && component.sliderId === slider ? ["component", slider, kind, component.componentId] :
      kind ? ["legacy", slider, kind, error.time] : ["break", slider, error.hitObjectId];
    const headOrParent = !slider || kind === "HEAD" || (!kind && error.type === "SLIDER_BREAK");
    return [{ index, error, exact: key && JSON.stringify(key), parent: headOrParent ? object : undefined }];
  });
}

export function comparisonStops(
  aErrors: readonly ReplayError[], bErrors: readonly ReplayError[], durationMs: number,
  aEvents: readonly ReplayAnalysisEvent[] = [], bEvents: readonly ReplayAnalysisEvent[] = [],
): ComparisonStop[] {
  const a = occurrences(aErrors, aEvents, durationMs);
  const b = occurrences(bErrors, bEvents, durationMs);
  const stops: ComparisonStop[] = a.map(({ index, error }) =>
    ({ key: aStopKey(error), time: error.time, aIndex: index, inB: false }));
  const pairedB = new Set<number>();
  // First match identical components. Only then can a spare head share a parent miss.
  // Classic can report both on one slider. Consume each side at most once.
  for (const field of ["exact", "parent"] as const) {
    const byKey = new Map<string, ComparisonStop | null>();
    const frequencies = new Map<string, number>();
    a.forEach((item, i) => {
      const key = item[field];
      if (key && !stops[i].inB) byKey.set(key, byKey.has(key) ? null : stops[i]);
    });
    for (const item of b) {
      const key = item[field];
      if (key && !pairedB.has(item.index)) frequencies.set(key, (frequencies.get(key) ?? 0) + 1);
    }
    for (const item of b) {
      const key = item[field];
      if (!key || pairedB.has(item.index) || frequencies.get(key) !== 1) continue;
      const stop = byKey.get(key);
      if (!stop || stop.aIndex === undefined) continue;
      if (field === "parent" && !!aErrors[stop.aIndex].sliderId === !!item.error.sliderId) continue;
      stop.inB = true;
      stop.bIndex = item.index;
      pairedB.add(item.index);
    }
  }
  for (const { error, index } of b) {
    if (!pairedB.has(index)) stops.push({ key: `B:${error.id}`, time: error.time, bIndex: index, inB: true });
  }
  return stops.sort((x, y) => x.time - y.time);
}

/**
 * The stop one step from here. Parked on the remembered stop, it steps by identity, so stops that share a time are all
 * visited. Otherwise Next is the first stop at or after the playhead and Previous the last at or before it; both wrap.
 */
export function stepStop(stops: readonly ComparisonStop[], now: number, current: number, step: -1 | 1): number {
  const n = stops.length;
  if (!n) return -1;
  if (current >= 0 && current < n && stops[current].time === now) return (current + step + n) % n;
  if (step === 1) {
    const next = stops.findIndex(stop => stop.time >= now);
    return next < 0 ? 0 : next;
  }
  const after = stops.findIndex(stop => stop.time > now);
  return after <= 0 ? n - 1 : after - 1;
}

/** The dock counter's text. */
export function stopsLabel(count: number, index: number): string {
  if (count === 0) return "No errors";
  if (index >= 0) return `${index + 1} / ${count}`;
  return count === 1 ? "1 error" : `${count} errors`;
}
