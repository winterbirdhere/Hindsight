// Library welcome reads. Kept out of library-query.ts so the query algorithm source revision
// (tools/library/incident-semantic-identity.cjs) is unchanged by these type-only additions.
/** "count" ranks Player values by replay count (welcome suggestions); it returns one page with no cursor. */
export type LibraryFacetOrder = "value" | "count";
/** One map ranked by how many shown replays it has; represented by its latest-played replay. */
export interface LibraryMostReplayedMap { replayId: string; mapIdentity: string; title: string | null; artist: string | null; difficulty: string | null; replayCount: number }
export interface LibraryMostReplayedMapPage { items: LibraryMostReplayedMap[]; revision?: string }
