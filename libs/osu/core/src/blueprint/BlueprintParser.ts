import { Blueprint, BlueprintInfo } from "./Blueprint";
import { clamp, floatEqual, Position, Vec2 } from "@osujs/math";
import { PathControlPoint } from "../hitobjects/slider/PathControlPoint";
import { PathType } from "../hitobjects/slider/PathType";
import { TimeSignatures } from "../beatmap/TimeSignatures";
import { LegacyEffectFlags } from "../beatmap/LegacyEffectFlag";
import { ControlPoint } from "../beatmap/ControlPoints/ControlPoint";
import { TimingControlPoint } from "../beatmap/ControlPoints/TimingControlPoint";
import { DifficultyControlPoint } from "../beatmap/ControlPoints/DifficultyControlPoint";
import { EffectControlPoint } from "../beatmap/ControlPoints/EffectControlPoint";
import { SampleControlPoint } from "../beatmap/ControlPoints/SampleControlPoint";
import { HitSampleInfo } from "../audio/HitSampleInfo";
import { LegacySampleBank } from "../audio/LegacySampleBank";
import { HitCircleSettings, HitObjectSettings, SliderSettings, SpinnerSettings } from "./HitObjectSettings";
import { BeatmapDifficulty } from "../beatmap/BeatmapDifficulty";
import { Optional } from "utility-types";
import { ControlPointInfo } from "../beatmap/ControlPoints/ControlPointInfo";
import { parseBeatmapBreakPeriods, parseStoryboardSampleEvents } from "../audio/StoryboardSampleInfo";

const SECTION_REGEX = /^\s*\[(.+?)]\s*$/;
const DEFAULT_LEGACY_TICK_OFFSET = 36;

/**
 *  Will make sure that the comment at the end of line is removed
 *  Given "0, 1, 2 // <- Test"
 *  Returns "0, 1, 2"
 */
function stripComments(line: string): string {
  const index = line.indexOf("//");
  if (index >= 0) {
    return line.substr(0, index);
  } else {
    return line;
  }
}

enum LegacyHitObjectType {
  Circle = 1,
  Slider = 1 << 1,
  NewCombo = 1 << 2,
  Spinner = 1 << 3,
  ComboSkip = (1 << 4) | (1 << 5) | (1 << 6),
  Hold = 1 << 7,
}

enum LegacyHitSoundType {
  None = 0,
  Normal = 1,
  Whistle = 2,
  Finish = 4,
  Clap = 8,
}

export class LegacyHitSampleInfo extends HitSampleInfo {
  constructor(
    name: string,
    bank: string | null = null,
    volume = 0,
    customSampleBank = 0,
    isLayered = false,
    customFilename: string | null = null,
  ) {
    super(
      name,
      bank,
      customSampleBank >= 2 ? customSampleBank.toString() : null,
      volume,
      customFilename,
      customSampleBank,
      isLayered,
    );
  }
}

function hasFlag(bitmask: number, flag: number): boolean {
  return (bitmask & flag) !== 0;
}

function splitKeyVal(line: string, separator = ":"): [string, string] {
  const index = line.indexOf(separator);
  return index < 0 ? [line.trim(), ""] : [line.slice(0, index).trim(), line.slice(index + separator.length).trim()];
}

function convertPathType(value: string): PathType {
  switch (value[0]) {
    // TODO: ???
    default:
    case "C":
      return PathType.Catmull;
    case "B":
      return PathType.Bezier;
    case "L":
      return PathType.Linear;
    case "P":
      return PathType.PerfectCurve;
  }
}

// ???
class LegacyDifficultyControlPoint extends DifficultyControlPoint {
  bpmMultiplier: number;

  constructor(beatLength: number) {
    super();
    this.sourceBeatLength = beatLength;
    // Note: In stable, the division occurs on floats, but with compiler optimisations turned on actually seems to
    // occur on doubles via some .NET black magic (possibly inlining?).
    this.bpmMultiplier = beatLength < 0 ? clamp(-beatLength, 10, 10000) / 100.0 : 1;
  }
}

// https://github.com/ppy/osu/blob/82848a7d70e8bb1dbd7bed2b4a178dfe2ce94bcc/osu.Game/Rulesets/Objects/Legacy/ConvertHitObjectParser.cs#L391
type SampleBankInfo = {
  fileName: string;
  normal: string;
  add: string;
  volume: number;
  customSampleBank: number;
};

function legacySampleBank(value: string | number | undefined): LegacySampleBank {
  if (typeof value === "number") return LegacySampleBank[value] === undefined ? LegacySampleBank.None : value;
  const normalized = (value ?? "").trim().toLowerCase();
  if (/^\d+$/.test(normalized)) return legacySampleBank(parseInt(normalized, 10));
  if (normalized === "normal") return LegacySampleBank.Normal;
  if (normalized === "soft") return LegacySampleBank.Soft;
  if (normalized === "drum") return LegacySampleBank.Drum;
  return LegacySampleBank.None;
}

function sampleBankName(value: LegacySampleBank): string | null {
  if (value === LegacySampleBank.Normal) return "normal";
  if (value === LegacySampleBank.Soft) return "soft";
  if (value === LegacySampleBank.Drum) return "drum";
  return null;
}

function readCustomSampleBanks(value: string | undefined, base?: Partial<SampleBankInfo>): SampleBankInfo {
  const split = (value ?? "").split(":");
  return {
    normal: sampleBankName(legacySampleBank(split[0])) ?? base?.normal ?? "",
    add: sampleBankName(legacySampleBank(split[1])) ?? base?.add ?? "",
    customSampleBank: Number.isFinite(parseInt(split[2], 10)) ? parseInt(split[2], 10) : base?.customSampleBank ?? 0,
    volume: Number.isFinite(parseInt(split[3], 10)) ? parseInt(split[3], 10) : base?.volume ?? 0,
    fileName: (split.slice(4).join(":") || base?.fileName || "").trim(),
  };
}

function hitSamples(soundType: number, bankInfo: SampleBankInfo): LegacyHitSampleInfo[] {
  if (bankInfo.fileName) {
    return [
      new LegacyHitSampleInfo(
        HitSampleInfo.HIT_NORMAL,
        bankInfo.normal || null,
        bankInfo.volume,
        bankInfo.customSampleBank,
        false,
        bankInfo.fileName,
      ),
    ];
  }

  const normalBank = bankInfo.normal || null;
  const additionBank = bankInfo.add || normalBank;
  // The normal hit always plays. It is only layered when the map asked for other sounds without it.
  const implied = soundType !== LegacyHitSoundType.None && !hasFlag(soundType, LegacyHitSoundType.Normal);
  const samples = [
    new LegacyHitSampleInfo(HitSampleInfo.HIT_NORMAL, normalBank, bankInfo.volume, bankInfo.customSampleBank, implied),
  ];
  const additions: Array<[LegacyHitSoundType, string]> = [
    [LegacyHitSoundType.Whistle, HitSampleInfo.HIT_WHISTLE],
    [LegacyHitSoundType.Finish, HitSampleInfo.HIT_FINISH],
    [LegacyHitSoundType.Clap, HitSampleInfo.HIT_CLAP],
  ];
  for (const [flag, name] of additions) {
    if (hasFlag(soundType, flag)) {
      samples.push(new LegacyHitSampleInfo(name, additionBank, bankInfo.volume, bankInfo.customSampleBank));
    }
  }
  return samples;
}

function sliderLoopSamples(soundType: number, bankInfo: SampleBankInfo): LegacyHitSampleInfo[] {
  const normalBank = bankInfo.normal || null;
  const additionBank = bankInfo.add || normalBank;
  const samples = [
    new LegacyHitSampleInfo(HitSampleInfo.SLIDER_SLIDE, normalBank, bankInfo.volume, bankInfo.customSampleBank),
  ];
  if (hasFlag(soundType, LegacyHitSoundType.Whistle)) {
    samples.push(
      new LegacyHitSampleInfo(HitSampleInfo.SLIDER_WHISTLE, additionBank, bankInfo.volume, bankInfo.customSampleBank),
    );
  }
  return samples;
}

/** osu! ignores an object whose coordinates or length exceed this. Larger curves can use all available memory. */
const MAX_COORDINATE_VALUE = 131072;
/** Maps saved by osu!lazer keep fractional coordinates. Earlier formats use whole pixels. */
const FIRST_LAZER_VERSION = 128;

function parseCoordinate(value: string | undefined): number {
  const number = parseFloat(value ?? "");
  if (!(Math.abs(number) <= MAX_COORDINATE_VALUE)) throw new Error(`Invalid coordinate or length: ${value}`);
  return number;
}

function convertPathString(pointString: string, offset: Position, wholePixels: boolean): PathControlPoint[] {
  const pointSplit = pointString.split("|");
  const controlPoints: PathControlPoint[] = [];
  let startIndex = 0;
  let endIndex = 0;
  let first = true;

  while (++endIndex < pointSplit.length) {
    // Keep incrementing endIndex while it's not the start of a new segment (indicated by having a type descriptor of
    // length 1).
    if (pointSplit[endIndex].length > 1) continue;
    // Multi-segmented sliders DON'T contain the end point as part of the current segment as it's assumed to be the
    // start of the next segment. The start of the next segment is the index after the type descriptor.
    const endPoint = endIndex < pointSplit.length - 1 ? pointSplit[endIndex + 1] : null;

    const points = convertPoints(pointSplit.slice(startIndex, endIndex), endPoint, first, offset, wholePixels);
    controlPoints.push(...points);
    startIndex = endIndex;
    first = false;
  }
  if (endIndex > startIndex) {
    controlPoints.push(...convertPoints(pointSplit.slice(startIndex, endIndex), null, first, offset, wholePixels));
  }
  return controlPoints;
}

// reads the relative position from the given `startPos`
function readPoint(value: string, startPos: Position, wholePixels: boolean): PathControlPoint {
  const split = value.split(":");
  const x = parseCoordinate(split[0]),
    y = parseCoordinate(split[1]);
  return { offset: Vec2.sub(wholePixels ? { x: Math.trunc(x), y: Math.trunc(y) } : { x, y }, startPos) };
}

function isLinear(p: Position[]): boolean {
  return floatEqual(0, (p[1].y - p[0].y) * (p[2].x - p[0].x) - (p[1].x - p[0].x) * (p[2].y - p[0].y));
}

function convertPoints(
  points: string[],
  endPoint: string | null,
  first: boolean,
  offset: Position,
  wholePixels: boolean,
): PathControlPoint[] {
  let type: PathType = convertPathType(points[0]);
  const readOffset = first ? 1 : 0;
  const readablePoints = points.length - 1;
  const endPointLength = endPoint !== null ? 1 : 0;

  const vertices: PathControlPoint[] = new Array(readOffset + readablePoints + endPointLength);

  // Fill any non-read points
  for (let i = 0; i < readOffset; i++) vertices[i] = { offset: Vec2.Zero };
  // Parse into control points.
  for (let i = 1; i < points.length; i++) vertices[readOffset + i - 1] = readPoint(points[i], offset, wholePixels);
  if (endPoint !== null) vertices[vertices.length - 1] = readPoint(endPoint, offset, wholePixels);

  if (type === PathType.PerfectCurve) {
    if (vertices.length !== 3) type = PathType.Bezier;
    else if (isLinear(vertices.map((v) => v.offset))) type = PathType.Linear;
  }

  vertices[0].type = type;
  let startIndex = 0;
  let endIndex = 0;

  const result: PathControlPoint[] = [];

  // this is just some logic to not have duplicated positions at the end
  while (++endIndex < vertices.length - endPointLength) {
    if (!Vec2.equal(vertices[endIndex].offset, vertices[endIndex - 1].offset)) {
      continue;
    }

    // The last control point of each segment is not allowed to start a new implicit segment.
    if (endIndex === vertices.length - endPointLength - 1) {
      continue;
    }

    vertices[endIndex - 1].type = type;
    result.push(...vertices.slice(startIndex, endIndex));

    startIndex = endIndex + 1;
  }
  if (endIndex > startIndex) {
    result.push(...vertices.slice(startIndex, endIndex));
  }
  return result;
}

export function parseOsuHitObjectSetting(
  line: string,
  offset = 0,
  formatVersion = 14,
): HitCircleSettings | SliderSettings | SpinnerSettings {
  const split = line.split(",");

  const wholePixels = formatVersion < FIRST_LAZER_VERSION;
  const [x, y] = [split[0], split[1]].map((value) => clamp(parseCoordinate(value), 0, 512));
  const position = wholePixels ? { x: Math.trunc(x), y: Math.trunc(y) } : { x, y };
  const time = parseFloat(split[2]) + offset;

  const _type = parseInt(split[3]); // also has combo information
  const comboSkip = (_type & LegacyHitObjectType.ComboSkip) >> 4;
  const newCombo: boolean = hasFlag(_type, LegacyHitObjectType.NewCombo);

  const typeBitmask = _type & ~LegacyHitObjectType.ComboSkip & ~LegacyHitObjectType.NewCombo;

  const soundType: number = parseInt(split[4]);

  if (hasFlag(typeBitmask, LegacyHitObjectType.Circle)) {
    const bankInfo = readCustomSampleBanks(split[5]);
    return {
      type: "HIT_CIRCLE",
      time,
      position,
      newCombo,
      comboSkip,
      samples: hitSamples(soundType, bankInfo),
    };
  }
  if (hasFlag(typeBitmask, LegacyHitObjectType.Slider)) {
    let length: number | undefined;
    const slides = parseInt(split[6]);
    if (slides > 9000) throw new Error("Slides count is way too high");

    const repeatCount = Math.max(0, slides - 1);

    const pathPoints = convertPathString(split[5], position, wholePixels);

    if (split.length > 7) {
      length = Math.max(0, parseCoordinate(split[7]));
      if (length === 0) length = undefined;
    }

    const bankInfo = readCustomSampleBanks(split[10]);
    // Edges without an entry use the slider's own sound. An unreadable entry means no additions.
    const edgeSounds = split[8] ? split[8].split("|").map((value) => parseInt(value, 10) || LegacyHitSoundType.None) : [];
    const edgeSets = (split[9] ?? "").split("|");
    const nodeSamples = Array.from({ length: slides + 1 }, (_, edgeIndex) => {
      const edgeBankInfo = readCustomSampleBanks(edgeSets[edgeIndex], bankInfo);
      return hitSamples(edgeSounds[edgeIndex] ?? soundType, edgeBankInfo);
    });

    return {
      type: "SLIDER",
      time,
      position,
      repeatCount,
      comboSkip,
      newCombo,
      pathPoints,
      length,
      legacyLastTickOffset: DEFAULT_LEGACY_TICK_OFFSET,
      tickDistanceMultiplier: 1,
      samples: nodeSamples[0],
      nodeSamples,
      loopSamples: sliderLoopSamples(soundType, bankInfo),
    };
  }
  if (hasFlag(typeBitmask, LegacyHitObjectType.Spinner)) {
    const duration = Math.max(0, parseFloat(split[5]) + offset - time);
    const bankInfo = readCustomSampleBanks(split[6]);
    return {
      type: "SPINNER",
      comboSkip,
      newCombo,
      time,
      position,
      duration,
      samples: hitSamples(soundType, bankInfo),
    };
  }
  throw Error("Unknown type");
}

type BlueprintDifficulty = Optional<BeatmapDifficulty, "approachRate">;

const defaultBlueprintInfo = (): BlueprintInfo => ({
  audioLeadIn: 0,
  beatmapVersion: 0,
  stackLeniency: 0.7,
  samplesMatchPlaybackRate: false,
  storyboardSamples: [],
  breakPeriods: [],
  onlineBeatmapId: undefined,
  metadata: {
    artist: "",
    title: "",
    titleUnicode: "",
    audioFile: "",
    artistUnicode: "",
    source: "",
    tags: "",
    previewTime: 0,
    backgroundFile: "",
    backgroundOffset: { x: 0, y: 0 },
  },
});

const defaultBlueprintDifficulty = (): BlueprintDifficulty => ({
  circleSize: 5,
  drainRate: 5,
  overallDifficulty: 5,
  // approachRate omitted because it depends on OD
  sliderMultiplier: 1,
  sliderTickRate: 1,
});

export class BlueprintParser {
  static LATEST_VERSION = 14;

  data: string;
  currentSection: BlueprintSection | null;

  offset: number;

  // Disable for testing purposes
  applyOffsets = true;

  formatVersion: number;

  defaultSampleVolume = 100;
  blueprintInfo: BlueprintInfo;
  blueprintDifficulty: BlueprintDifficulty;
  hitObjectSettings: HitObjectSettings[] = [];
  controlPointInfo: ControlPointInfo = new ControlPointInfo();

  defaultSampleBank: LegacySampleBank = LegacySampleBank.None;

  readonly sectionsToRead: readonly BlueprintSection[];
  readonly sectionsFinishedReading: string[];

  constructor(data: string, options: BlueprintParseOptions = defaultOptions) {
    this.data = data;
    // this.blueprint = new Blueprint();
    this.currentSection = null;
    this.formatVersion = options.formatVersion;
    this.sectionsToRead = options.sectionsToRead;
    this.blueprintInfo = defaultBlueprintInfo();
    this.blueprintInfo.beatmapVersion = this.formatVersion;
    this.blueprintDifficulty = defaultBlueprintDifficulty();
    this.sectionsFinishedReading = [];

    // BeatmapVersion 4 and lower had an incorrect offset (stable has this set as 24ms off)
    this.offset = this.formatVersion <= 4 ? 24 : 0;
    // this.hitObjectParser = new OsuHitObjectParser(this.offset, this.formatVersion);
  }

  isFinishedReading() {
    return this.sectionsToRead.every((section) => this.sectionsFinishedReading.includes(section));
  }

  parseLine(line: string): void {
    // Song names may contain "//". In the metadata only a line that starts with it is a comment.
    const isMetadataValue = this.currentSection === "Metadata" && !/^\s*(\/\/|\[)/.test(line);
    const strippedLine = isMetadataValue ? line : stripComments(line);
    // strippedLine can be empty
    if (!strippedLine) return;
    // Parse the file format
    if (!this.currentSection && strippedLine.includes("osu file format v")) {
      this.blueprintInfo.beatmapVersion = parseInt(strippedLine.split("osu file format v")[1], 10);
      this.formatVersion = this.blueprintInfo.beatmapVersion;
      this.offset = this.formatVersion <= 4 ? 24 : 0;
      return;
    }
    if (SECTION_REGEX.test(strippedLine)) {
      // We only add sections we want to read to the list
      if (this.currentSection !== null && this.sectionsToRead.includes(this.currentSection)) {
        this.sectionsFinishedReading.push(this.currentSection);
      }
      this.currentSection = (SECTION_REGEX.exec(strippedLine) as RegExpExecArray)[1] as BlueprintSection;
      // It will stop when we are done with reading all required sections
      return;
    }

    // We skip reading sections we don't want to read for optimization
    if (this.currentSection === null || this.sectionsToRead.indexOf(this.currentSection) === -1) {
      return;
    }

    switch (this.currentSection) {
      case "General":
        this.handleGeneral(strippedLine);
        break;
      case "Metadata":
        this.handleMetadata(strippedLine);
        break;
      case "Difficulty":
        this.handleDifficulty(strippedLine);
        break;
      case "HitObjects":
        this.handleHitObjects(strippedLine);
        break;
      case "TimingPoints":
        this.handleTimingPoints(strippedLine);
        break;
      // Below are low priority sections
      case "Events":
        this.handleEvents(strippedLine);
        break;
      case "Editor":
        this.handleEditor(strippedLine);
        break;
      case "Colours":
        break;
    }
  }

  handleEvents(line: string) {
    // Like storyboard sample filenames, quoted background filenames may contain
    // commas. Keep that field intact instead of splitting every comma in the line.
    const background = line.match(/^0\s*,[^,]*,\s*(?:"([^"]*)"|([^,]+?))\s*(?:,([^,]*))?(?:,([^,]*))?\s*$/);
    if (!background) return;
    const [, quotedFilename, unquotedFilename, xOffset, yOffset] = background;
    this.blueprintInfo.metadata.backgroundFile = quotedFilename ?? unquotedFilename;
    this.blueprintInfo.metadata.backgroundOffset = {
      // In case they weren't provided: 0,0 should be used according to docs.
      x: parseInt(xOffset ?? "0"),
      y: parseInt(yOffset ?? "0"),
    };
  }

  handleGeneral(line: string): void {
    const [key, value] = splitKeyVal(line);
    const blueprintInfo = this.blueprintInfo;
    const metadata = blueprintInfo.metadata;
    switch (key) {
      case "AudioFilename":
        metadata.audioFile = value; // TODO: toStandardisedPath()
        break;
      case "AudioLeadIn":
        blueprintInfo.audioLeadIn = parseInt(value);
        break;
      case "PreviewTime":
        break;
      case "Countdown":
        break;
      case "SampleSet":
        this.defaultSampleBank = legacySampleBank(value);
        break;
      case "SampleVolume":
        this.defaultSampleVolume = clamp(parseInt(value, 10), 0, 100);
        break;
      case "SamplesMatchPlaybackRate":
        blueprintInfo.samplesMatchPlaybackRate = value === "1";
        break;
      case "StackLeniency":
        blueprintInfo.stackLeniency = Math.fround(parseFloat(value));
        break;
      case "Mode":
        break;
      case "LetterboxInBreaks":
        break;
      case "SpecialStyle":
        break;
      case "WidescreenStoryboard":
        break;
      case "EpilepsyWarning":
        break;
    }
  }

  handleEditor(line: string): void {
    const [key, value] = splitKeyVal(line);
    switch (key) {
      case "Bookmarks":
        break;
      case "DistanceSpacing":
        break;
      case "BeatDivisor":
        break;
      case "GridSize":
        break;
      case "TimelineZoom":
        break;
    }
  }

  handleMetadata(line: string): void {
    const separator = line.indexOf(":");
    if (separator < 0) return;
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    const blueprintInfo = this.blueprintInfo;
    const metaData = blueprintInfo.metadata;
    switch (key) {
      case "Title":
        metaData.title = value;
        break;
      case "TitleUnicode":
        metaData.titleUnicode = value;
        break;
      case "Artist":
        metaData.artist = value;
        break;
      case "ArtistUnicode":
        metaData.artistUnicode = value;
        break;
      case "Creator":
        metaData.creator = value;
        break;
      case "Version":
        metaData.difficultyName = value;
        break;
      case "Source":
        break;
      case "Tags":
        metaData.tags = value;
        break;
      case "BeatmapId":
        break;
      case "BeatmapSetID":
        break;
    }
  }

  handleDifficulty(line: string): void {
    const [key, value] = splitKeyVal(line);
    const difficulty = this.blueprintDifficulty;
    switch (key) {
      case "HPDrainRate":
        difficulty.drainRate = parseFloat(value);
        break;
      case "CircleSize":
        difficulty.circleSize = parseFloat(value);
        break;
      case "OverallDifficulty":
        difficulty.overallDifficulty = parseFloat(value);
        break;
      case "ApproachRate":
        difficulty.approachRate = parseFloat(value);
        break;
      case "SliderMultiplier":
        difficulty.sliderMultiplier = clamp(parseFloat(value), 0.4, 3.6);
        break;
      case "SliderTickRate":
        // Match the legacy decoder/Stable difficulty ranges before dividing
        // by these values during eager checkpoint construction.
        difficulty.sliderTickRate = clamp(parseFloat(value), 0.5, 8);
        break;
    }
  }

  handleHitObjects(line: string): void {
    const obj = parseOsuHitObjectSetting(line, this.applyOffsets ? this.offset : 0, this.formatVersion);
    if (obj) {
      this.hitObjectSettings.push(obj);
    }
  }

  handleTimingPoints(line: string): void {
    const split: string[] = line.split(",");

    const time = this.getOffsetTime(parseFloat(split[0].trim()));
    const beatLength = parseFloat(split[1].trim());
    const speedMultiplier = beatLength < 0 ? 100.0 / -beatLength : 1;

    let timeSignature = TimeSignatures.SimpleQuadruple;
    if (split.length >= 3)
      timeSignature = split[2][0] === "0" ? TimeSignatures.SimpleQuadruple : (parseInt(split[2]) as TimeSignatures);

    let sampleSet: LegacySampleBank = this.defaultSampleBank;
    if (split.length >= 4) {
      const timingSampleSet = legacySampleBank(split[3]);
      if (timingSampleSet !== LegacySampleBank.None) sampleSet = timingSampleSet;
    }

    let customSampleBank = 0;
    if (split.length >= 5) customSampleBank = parseInt(split[4]);

    let sampleVolume = this.defaultSampleVolume;
    if (split.length >= 6) {
      const timingSampleVolume = parseInt(split[5], 10);
      if (Number.isFinite(timingSampleVolume)) sampleVolume = clamp(timingSampleVolume, 0, 100);
    }

    let timingChange = true;
    if (split.length >= 7) timingChange = split[6][0] === "1";

    let kiaiMode = false;
    let omitFirstBarSignature = false;
    if (split.length >= 8) {
      const effectFlags = parseInt(split[7]);
      kiaiMode = hasFlag(effectFlags, LegacyEffectFlags.Kiai);
      omitFirstBarSignature = hasFlag(effectFlags, LegacyEffectFlags.OmitFirstBarLine);
    }

    // This will receive the string value from the enum
    let stringSampleSet = LegacySampleBank[sampleSet].toLowerCase();
    if (stringSampleSet === "none") stringSampleSet = "normal";

    if (timingChange) {
      const controlPoint = this.createTimingControlPoint();
      if (Number.isNaN(beatLength)) throw Error("NaN");
      else controlPoint.beatLength = clamp(beatLength, MIN_BEAT_LENGTH, MAX_BEAT_LENGTH);
      controlPoint.timeSignature = timeSignature;
      this.addControlPoint(time, controlPoint, true);
    }

    {
      const p = new LegacyDifficultyControlPoint(beatLength);
      p.speedMultiplier = bindableNumberNew(speedMultiplier, { min: 0.1, max: 10, precision: 0.01 });
      this.addControlPoint(time, p, timingChange);
    }
    {
      const p = new EffectControlPoint();
      p.kiaiMode = kiaiMode;
      p.omitFirstBarLine = omitFirstBarSignature;
      this.addControlPoint(time, p, timingChange);
    }
    {
      const p = new SampleControlPoint();
      p.sampleBank = stringSampleSet;
      p.sampleVolume = sampleVolume;
      p.customSampleBank = customSampleBank;
      this.addControlPoint(time, p, timingChange);
    }
  }

  pendingControlPoints: ControlPoint[] = [];
  pendingControlPointTypes: { [key: string]: boolean } = {};
  pendingControlPointsTime = 0;

  createTimingControlPoint(): TimingControlPoint {
    return new TimingControlPoint();
  }

  addControlPoint(time: number, point: ControlPoint, timingChange: boolean): void {
    if (!floatEqual(time, this.pendingControlPointsTime)) {
      this.flushPendingPoints();
    }
    if (timingChange) {
      this.pendingControlPoints.splice(0, 0, point);
    } else {
      this.pendingControlPoints.push(point);
    }
    this.pendingControlPointsTime = time;
  }

  flushPendingPoints(): void {
    // Changes from non-timing-points are added to the end of the list (see addControlPoint()) and should override any
    // changes from timing-points (added to the start of the list).
    for (let i = this.pendingControlPoints.length - 1; i >= 0; i--) {
      const type: string = this.pendingControlPoints[i].type;
      if (this.pendingControlPointTypes[type]) continue;
      this.pendingControlPointTypes[type] = true;
      this.controlPointInfo.add(this.pendingControlPointsTime, this.pendingControlPoints[i]);
    }
    this.pendingControlPoints = [];
    this.pendingControlPointTypes = {};
  }

  getOffsetTime(time: number): number {
    return time + (this.applyOffsets ? this.offset : 0);
  }

  parse(): Blueprint {
    if (!this.data) throw new Error("No data given");
    const lines = this.data.split("\n").map((v) => v.trim());
    for (const line of lines) {
      try {
        this.parseLine(line);
      } catch (err) {
        console.error(`Failed to parse line ${line} due to: `, err);
      }
      if (this.isFinishedReading()) {
        break;
      }
    }
    this.flushPendingPoints();
    if (this.controlPointInfo.samplePoints.length === 0) {
      const samplePoint = new SampleControlPoint();
      samplePoint.sampleBank = sampleBankName(this.defaultSampleBank) ?? SampleControlPoint.DEFAULT_BANK;
      samplePoint.sampleVolume = this.defaultSampleVolume;
      this.controlPointInfo.add(0, samplePoint);
    }
    return {
      blueprintInfo: this.blueprintInfo,
      defaultDifficulty: {
        ...this.blueprintDifficulty,
        // Reasoning:
        // https://github.com/ppy/osu/blob/b1fcb840a9ff4d866aac262ace7f54fa88b5e0ce/osu.Game/Beatmaps/BeatmapDifficulty.cs#L35
        approachRate: this.blueprintDifficulty.approachRate ?? this.blueprintDifficulty.overallDifficulty,
      },
      hitObjectSettings: this.hitObjectSettings,
      controlPointInfo: this.controlPointInfo,
    };
  }
}

const MIN_BEAT_LENGTH = 6;
const MAX_BEAT_LENGTH = 60000;

// So precision is only used when not initializing?
// The BindableNumber has a precision value but is not used when initialized
function bindableNumberNew(val: number, { min, max, precision }: { min: number; max: number; precision: number }) {
  return clamp(val, min, max);
  // return Math.round(val / precision) * precision;
}

export const BlueprintSections = [
  "General",
  "Metadata",
  "Difficulty",
  "HitObjects",
  "TimingPoints",
  "Events",
  "Editor",
  "Colours",
] as const;
export type BlueprintSection = typeof BlueprintSections[number];

interface BlueprintParseOptions {
  formatVersion: number;
  sectionsToRead: readonly BlueprintSection[];
}

const defaultOptions: BlueprintParseOptions = {
  // TODO: Format version should actually be parsed
  formatVersion: BlueprintParser.LATEST_VERSION,
  sectionsToRead: BlueprintSections,
};

/**
 * Parses the blueprint that is given in the legacy `.osu` format.
 * @param data the .osu file string
 * @param {BlueprintParseOptions} options config options
 * @param {BlueprintParseOptions} options.sectionsToRead list of sections that should be read
 */
export function parseBlueprint(data: string, options?: Partial<BlueprintParseOptions>) {
  const allOptions = Object.assign({ ...defaultOptions }, options);
  const parser = new BlueprintParser(data, allOptions);
  const blueprint = parser.parse();
  if (allOptions.sectionsToRead.includes("Events")) {
    blueprint.blueprintInfo.storyboardSamples = parseStoryboardSampleEvents(data);
    blueprint.blueprintInfo.breakPeriods = parseBeatmapBreakPeriods(data);
  }
  return blueprint;
}
