/** Latest plausible millisecond timestamp (the ECMAScript Date limit). */
const MAX_TIMESTAMP_MS = 8.64e15;

/**
 * A play's date and time on two lines, in the same local format as a Library row. Undefined when the replay
 * carries no usable timestamp.
 */
export function playedDateLines(timestamp: number | undefined): readonly [date: string, time: string] | undefined {
  if (timestamp === undefined || !Number.isFinite(timestamp) || timestamp <= 0 || timestamp > MAX_TIMESTAMP_MS) return undefined;
  const played = new Date(timestamp);
  return [played.toLocaleDateString(), played.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })];
}
