import { TextDecoder } from "util";
import type { ReplayBlockDecoder } from "@rewind/osu-local/osr-reader";
import type { ReplayHeader } from "@rewind/osu-local/osr-reader/header";

const MAX_BLOCK_BYTES = 256 * 1024;
const MAX_EXPANDED_BYTES = 256 * 1024;
const MAX_DICTIONARY_BYTES = 8 * 1024 * 1024;
export const MAX_SUBMISSION_TAIL_BYTES = MAX_BLOCK_BYTES + 20;
const MAX_SIGNED_ID = "9223372036854775807";
const UNKNOWN_LENGTH = BigInt("18446744073709551615");
const utf8 = new TextDecoder("utf-8", { fatal: true });

interface ScoreTail {
  legacyOnlineScoreId?: string;
  onlineScoreId?: string;
  rank?: string;
}

// JSON.parse validates the whole document, but converts numbers to doubles and collapses duplicate
// keys. Validate the two independent top-level fields separately. Nested fields and quoted JSON
// cannot supply either the ID or rank, and a bad ID must not suppress a usable recorded rank.
function modernScore(text: string): ScoreTail {
  const info: unknown = JSON.parse(text);
  if (!info || typeof info !== "object" || Array.isArray(info)) return {};
  const tokens = /[[\]{}]|"(?:[^"\\]|\\.)*"(\s*:)?/g;
  const integer = /\s*(-1|0|[1-9][0-9]{0,18})\s*(?=[,}])/y;
  let depth = 0;
  let id: string | undefined;
  let ids = 0, ranks = 0;
  for (let token = tokens.exec(text); token; token = tokens.exec(text)) {
    const first = token[0][0];
    if (first === "[" || first === "{") depth++;
    else if (first === "]" || first === "}") depth--;
    else if (depth === 1 && token[1]) {
      const key = JSON.parse(token[0].slice(0, -token[1].length));
      if (key === "rank") ranks++;
      if (key !== "online_id") continue;
      ids++;
      integer.lastIndex = tokens.lastIndex;
      id = integer.exec(text)?.[1];
    }
  }
  const fields: ScoreTail = {};
  if (ids === 1 && id && (id.length < MAX_SIGNED_ID.length || id <= MAX_SIGNED_ID)) fields.onlineScoreId = id;
  const rank = (info as Record<string, unknown>).rank;
  if (ranks === 1 && typeof rank === "string" && /^(?:XH?|SSH?|SH?|[ABCDF])$/i.test(rank)) fields.rank = rank.toUpperCase();
  return fields;
}

/** Input starts at the end of the declared frame block. Only the injected, cancellable score-info
 * decoder may expand bytes; stable scores need no helper. A failed helper is retryable by its owner. */
export async function decodeReplaySubmissionTail(
  header: ReplayHeader,
  tail: Buffer,
  decode?: ReplayBlockDecoder,
  signal?: AbortSignal,
): Promise<ScoreTail> {
  signal?.throwIfAborted();
  const { version } = header;
  if (version < 20121008 || tail.length > MAX_SUBMISSION_TAIL_BYTES) return {};

  const width = version >= 20140721 ? 8 : 4;
  const stableTargetPractice = version < 30_000_000 && (header.modsBitmask & (1 << 23)) !== 0;
  if (tail.length < width + (stableTargetPractice ? 8 : 0)) return {};
  const legacyId = width === 8 ? tail.readBigInt64LE() : BigInt(tail.readInt32LE());
  const ids: ScoreTail = legacyId >= BigInt(-1) ? { legacyOnlineScoreId: legacyId.toString() } : {};

  // LegacyScoreDecoder reads the signed legacy ID at a fixed offset regardless of later extensions.
  // In the lazer encoder, writeModSpecificData is empty and the byte-array length follows the ID.
  if (version < 30_000_001 || !decode || tail.length < 12) return ids;
  const length = tail.readInt32LE(8);
  if (length < 18 || length > MAX_BLOCK_BYTES || length > tail.length - 12) return ids;
  const block = tail.subarray(12, 12 + length);
  if (block[0] >= 225 || block.readUInt32LE(1) > MAX_DICTIONARY_BYTES) return ids;
  const declared = block.readBigUInt64LE(5);
  const streaming = declared === BigInt(0) || declared === UNKNOWN_LENGTH;
  if (!streaming && declared > BigInt(MAX_EXPANDED_BYTES)) return ids;

  const bytes = await decode(block, { role: "score-info", maxOutputBytes: MAX_EXPANDED_BYTES, signal });
  signal?.throwIfAborted();
  if (
    !(bytes instanceof Uint8Array) ||
    bytes.byteLength > MAX_EXPANDED_BYTES ||
    (!streaming && bytes.byteLength !== Number(declared))
  )
    return ids;
  try {
    return { ...ids, ...modernScore(utf8.decode(bytes)) };
  } catch (error) {
    // A malformed JSON document or invalid UTF-8 has no usable modern ID.
    if (
      !(error instanceof SyntaxError) &&
      (error as NodeJS.ErrnoException).code !== "ERR_ENCODING_INVALID_ENCODED_DATA"
    )
      throw error;
  }
  return ids;
}
