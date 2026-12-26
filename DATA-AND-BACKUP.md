# Data locations and backups

The packaged Hindsight default profile is **`%APPDATA%\Hindsight`**. Ordinary source development retains the legacy **`%APPDATA%\rewind`** profile. An explicit custom or trial profile can use a different location. These profiles remain separate; Hindsight does not automatically merge or migrate them. Moving the application folder does not move a profile stored under AppData.

The profile contains application preferences and browser storage, window state, the replay-library database, collections/review metadata, caches and app-owned imported replay files. Copying only a database file does not back up all of this data.

By default, the packaged app keeps its application data (`userData`) and browser/session data (`sessionData`) in the same profile folder. Custom or trial setups can configure them separately. When they are separate, back up **both complete directories**; the application-data directory alone may omit browser preferences and session storage. Keep a record of both configured locations.

## What leaves your computer

Hindsight has no accounts, analytics or uploads. It makes two kinds of request on its own:

- **Missing beatmaps.** When you open a replay whose beatmap isn’t installed, it asks **osu.direct** which beatmap it is, so it can offer a download link. That request contains the beatmap’s checksum and Hindsight’s version. Without a connection the replay still says that its beatmap is missing.
- **Updates.** When Hindsight starts, at most once a day, it asks **GitHub** for the list of Hindsight releases. That request contains Hindsight’s version. If a newer one exists, **Settings** shows a dot and **Settings → General** links to it. Hindsight never downloads or installs an update. To stop the daily check, turn off **Check for updates** there. **Check now** still asks when you press it.

Like any web request, both show your IP address to that site. Neither includes a replay, your player name or any score.

Links such as **Find beatmap on osu! web** open in your browser only when you click them.

## Before using a preview

1. Close Hindsight normally and wait for it to exit completely.
2. Copy the **entire profile directory** to a separate backup location. If `sessionData` is configured separately from `userData`, copy that entire directory too. Preserve all subdirectories, including browser storage and the library/import data.
3. Keep an independent backup of your original osu! data, replays, beatmaps, audio and skins. External source files are not included merely because the library indexes them.

## Automatic Library copies

Favourites, collections and review marks exist only in Hindsight’s Library. Hindsight copies that database into the profile’s `library\backups` folder once a day while it is open, and before an update changes its format. It keeps the two newest daily copies and the newest copy from before an update. Each copy is checked before an older one is removed, and each needs as much space as the Library itself.

To go back to a copy:

1. Close Hindsight and wait for it to exit completely.
2. In the profile’s `library` folder, move `library.sqlite` somewhere safe. If `library.sqlite-wal` and `library.sqlite-shm` are there, move them with it.
3. Copy the backup you want out of `backups` and rename the copy to `library.sqlite`.

Anything you marked after that copy was made is lost, and plays added since then come back with the next scan. These copies are on the same drive and don’t include settings, saved filters or imported replay files, so they don’t replace a full profile backup. Saved filters are in `library\saved-filters.json`, with the previous version beside it as `saved-filters.previous.json`.

## Deleting a replay

In the replay details, **Delete replay…** shows which local scores or replay files the action will remove. Check the listed sources before confirming, especially when the same play appears in both Stable and lazer. This can change the local scores in osu!. Online scores stay unchanged. A Hindsight profile backup covers its own imported copies and library data. Restoring a deleted osu! score or external replay requires a backup of that source.

Keep the original backup until the preview and its data are working. Do not copy or restore an active profile: database sidecars and browser storage can be inconsistent while the app is running.

## Restoring

Close Hindsight completely. Preserve the current profile separately before restoring a complete backup to the same profile location. For a split setup, preserve and restore both `userData` and `sessionData` to their respective configured locations. Restore with the application version used for that backup where possible; cross-version downgrade compatibility is not established.

Reindexing or rebuilding can recover some derived information from available source files. It is not a substitute for a full backup: collections, review metadata, preferences and imported files may have no recoverable external source. Do not delete a profile or original osu! data as a troubleshooting shortcut.

Profiles and diagnostics may contain player names, personal filesystem paths and replay history. Review them before sharing and follow [bug-report guidance](BUG-REPORTING.md).
