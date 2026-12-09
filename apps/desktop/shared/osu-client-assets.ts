export type OsuClientName = "stable" | "lazer";
export interface OsuClientAssetProbe {
  stable: boolean;
  lazer: boolean;
}
export interface OsuClientAssetBundle {
  client: OsuClientName;
  files: Record<string, ArrayBuffer>;
}
