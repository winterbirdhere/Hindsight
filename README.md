# Hindsight

Hindsight is a desktop replay library and analyzer for osu!standard, based on **[Rewind](https://github.com/abstrakt8/rewind) by abstrakt**.

This source tree contains **Hindsight 0.9.8**. Its desktop build targets Windows x64. See [version notes](PREVIEW-NOTES.md) and [known limitations](KNOWN-LIMITATIONS.md).

## What it does

- Browse Stable local scores, the Stable Replays folder, native lazer scores and explicitly imported replay files in one library.
- Search, use 20 filter fields and 12 sort options, and organize plays with favourites, collections and review states.
- Open replays with **F2** or drop a replay onto Hindsight; navigate between the viewer and library.
- Play, pause, seek, step through frames, change speed and loop a selected range.
- Inspect hit timing, UR, gameplay events and available miss-cause evidence; compare same-map replays and view PP/SR calculations.
- Customize the viewer and skins, take screenshots and export replay clips to MP4.

Only osu!standard is supported. To find your highest difficulty full combo, choose **Result → FC** and sort by **Replay SR** from high to low. The filter includes recorded full combos and plays that complete replay analysis confirms as full combos. Plays with unresolved outcomes appear under **Unknown**. [How Result works](KNOWN-LIMITATIONS.md#result-and-fc)

## Library and playback

Save filters with their sort order, compare two plays from the same map and turn on **Circle missed notes** to see the tap behind a miss. Export both playfields with a shared results screen.

## Connections and backups

Hindsight can request a missing beatmap link from osu.direct. By default, a packaged copy asks GitHub for release information at startup at most once a day. Use **Settings → General → Updates** to turn this off. [Data, connections and backups](DATA-AND-BACKUP.md).

## First setup

Choose the osu! installation you use. Hindsight can detect osu!stable or osu!lazer. For a custom location, use **Browse** to select the installation or data folder. The stable folder contains `osu!.db` and `scores.db`.

Choose **Let's go**. Open **Library** with **Ctrl+L** to choose your player names. You can return to this step later.

Press **F2** to open a replay or drag it into Hindsight. Playback needs the matching beatmap and media. If you only use lazer, keep its source enabled in the Library.

## Help and development

Read [bug-report guidance](BUG-REPORTING.md) before sharing diagnostics. A public support destination has not yet been confirmed. Build prerequisites and supported checks are in [CONTRIBUTION.md](CONTRIBUTION.md).

## Credits and licensing

Hindsight is based on **[Rewind](https://github.com/abstrakt8/rewind) by abstrakt**. The original **Copyright (c) 2021 abstrakt** and MIT terms are preserved in [LICENSE.md](LICENSE.md). Bundled runtimes, libraries, fonts, media tools and skins have their own licenses and notices; the application's MIT license does not cover every bundled asset.

See the [source licensing and artwork credits](ASSET-LICENSING.md) for the embedded images, fonts, native libraries and build inputs.
