# Hindsight

Hindsight is a desktop replay library and analyzer for osu!standard, based on **[Rewind](https://github.com/abstrakt8/rewind) by abstrakt**.

**Hindsight 0.9.8 is a public preview for Windows x64.** Watch a replay frame by frame, export a clip, inspect aim and timing across a map, or find a play in your local library.

[Download the Windows x64 installer](https://github.com/winterbirdhere/Hindsight/releases/download/v0.9.8/Hindsight-0.9.8-Setup-x64.exe) · [Release notes, source and checksums](https://github.com/winterbirdhere/Hindsight/releases/tag/v0.9.8) · [Known limitations](KNOWN-LIMITATIONS.md)

The installer is unsigned and installs for the current Windows user. If you already use Hindsight, close the app and [back up your profile](DATA-AND-BACKUP.md) before upgrading.

## What it does

- Browse Stable local scores, the Stable Replays folder, native lazer scores and explicitly imported replay files in one library.
- Search and filter plays by source, mods or result. Save filters with a sort order, revisit them in the sidebar and organize plays with favourites, collections and review states.
- Open a replay with **F2** or drop it onto Hindsight. Switch between the viewer and the library.
- Play, pause, seek, step through frames, change speed and loop a selected range.
- Turn on **Display → Misses on the playfield → Circle missed notes** to mark missed notes and slider breaks. Inspect timing, unstable rate and possible miss causes. Compare two plays of the same map side by side or use Autoplay as a reference. Inspect either player's errors and view performance points and star ratings.
- Customize the viewer and skins, take screenshots and export replay clips to MP4.

Only osu!standard is supported. To find your highest difficulty full combo, choose **Result → FC** and sort by **Replay SR** from high to low. The filter includes recorded full combos and plays that complete replay analysis confirms as full combos. Plays with unresolved outcomes appear under **Unknown**. [How Result works](KNOWN-LIMITATIONS.md#result-and-fc)

## Feature tour

### Replay playback

Pause on a pattern to compare the cursor with the K1 and K2 input history. The incident inspector shows the timing of the selected tap and the misses grouped with it.

![Paused Wing my Way replay with the K1 and K2 input timeline and a late tap selected in the incident inspector.](apps/desktop/docs/screenshots/replay-playback.png)

### Export an MP4 clip

Open More replay actions and choose Export clip. Set the start and end, then choose the resolution, frame rate, speed and whether to include audio. For two recorded plays, select **Side by side** and choose **Client** for a shared map header with each player’s results. Hindsight mixes the song and hit sounds against the clip timeline. Some styles use resources from your own osu! installation.

![MP4 export settings for the replay, with 1440p, 60 FPS, audio and a client end screen selected.](apps/desktop/docs/screenshots/clip-export.png)

### Full-map analysis

See where your aim landed and whether your taps were early or late. Compare judgements and error causes across the map, then click the graph to open the replay at that point.

![Wing my Way full-map analysis with judgements, error causes, aim scatter, timing distribution and unstable rate over time.](apps/desktop/docs/screenshots/full-map-analysis.png)

### Replay library

Search your library, filter by source or mods, and sort by PP. Each card puts grade, accuracy, combo and misses together.

![Replay Library grid showing filtered plays grouped by PP, with cover art, grade, accuracy and combo on each card.](apps/desktop/docs/screenshots/replay-library-grid.png)

Switch to list view to compare mods, accuracy, combo, misses, unstable rate and PP across plays.

![Replay Library list comparing the same plays by mods, difficulty, accuracy, combo, misses, unstable rate and PP.](apps/desktop/docs/screenshots/replay-library-list.png)

## Updates and backups

Hindsight can ask osu.direct for a missing beatmap link. At startup, the packaged app checks GitHub for new releases at most once a day. A dot on **Settings** means an update is available. **Settings → General → Updates** lets you turn off automatic checks. Updates are never installed automatically.

The Library keeps two daily database copies. Saved filters, imported replays and settings need a [full profile backup](DATA-AND-BACKUP.md).

## First setup

1. Run the Windows installer and open Hindsight. The app includes its Node.js and .NET runtimes.
2. Choose the osu! installation you use. Hindsight can detect osu!stable or osu!lazer. For a custom location, use **Browse** to select the installation or data folder. The stable folder contains `osu!.db` and `scores.db`.
3. Choose **Let's go**. Open **Library** with **Ctrl+L** to choose your player names. You can return to this step later.
4. Press **F2** to open a replay or drag it into Hindsight. Playback needs the matching beatmap and media. If you only use lazer, keep its source enabled in the Library.

## Help and development

Read the [bug-report guidance](BUG-REPORTING.md) before sharing diagnostics. Keep replay files, scores databases, player names and local paths out of public reports. See the [contribution guide](CONTRIBUTION.md) for build prerequisites, omitted inputs and supported checks. A full independent source build on a clean Windows machine remains unverified.

## Credits and licensing

Hindsight is based on **[Rewind](https://github.com/abstrakt8/rewind) by abstrakt**. The original **Copyright (c) 2021 abstrakt** and MIT terms are preserved in [LICENSE.md](LICENSE.md). Bundled runtimes, libraries, fonts, media tools and skins have their own licenses and notices; the application's MIT license does not cover every bundled asset.

See the [source licensing and artwork credits](ASSET-LICENSING.md) for the embedded images, fonts, native libraries and build inputs.
