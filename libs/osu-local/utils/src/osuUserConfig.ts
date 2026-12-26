export function osuUserConfigParse(data: string) {
  const lines = data.split(/\r?\n/);
  const records: Record<string, string> = {};

  for (const line of lines) {
    if (line.startsWith("#")) continue;
    // After osu! closes it will always flush the config file with a valid format (spaces included)
    // Only the first separator counts: a skin or folder may be named "a = b".
    const at = line.indexOf(" = ");
    if (at !== -1) {
      records[line.slice(0, at)] = line.slice(at + 3);
    }
  }
  return records;
}
