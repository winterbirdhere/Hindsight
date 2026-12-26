import { BrowserWindow, dialog, OpenDialogOptions } from "electron";

let picking = false;

// Each selection belongs only to the action that opened the dialog. Never
// queue another picker or forward an Open selection to Compare or Import.
async function pick(parent: BrowserWindow | null, options: OpenDialogOptions) {
  if (picking || !parent || parent.isDestroyed()) return null;
  picking = true;
  try {
    const { canceled, filePaths } = await dialog.showOpenDialog(parent, options);
    return canceled || !filePaths.length || parent.isDestroyed() ? null : filePaths;
  } finally {
    picking = false;
  }
}

export async function pickReplayFile(parent: BrowserWindow | null, defaultPath?: string) {
  const paths = await pick(parent, {
    ...(defaultPath ? { defaultPath } : {}),
    properties: ["openFile"],
    filters: [
      { name: "osu! Replay", extensions: ["osr"] },
      { name: "All Files", extensions: ["*"] },
    ],
  });
  return paths?.[0] ?? null;
}

export function pickReplayImports(parent: BrowserWindow) {
  return pick(parent, {
    title: "Import replays",
    properties: ["openFile", "multiSelections"],
    filters: [{ name: "osu! Replay", extensions: ["osr"] }],
  });
}
