# Hindsight 0.9.5

This archive contains the source for Hindsight 0.9.5. The desktop build targets Windows x64.

## What's new since 0.9.4

- **Lazer-only setup.** You can start with osu!lazer alone. Open a replay with **F2** or drag it into Hindsight. An enabled lazer source can supply the matching beatmap and media without a local score for that play.
- **Library results.** More completed plays now appear under **Passed**, even without a full combo. Hindsight uses saved results and available replay evidence, explains its decision and keeps uncertain results under **Unknown**. Failed plays can show **Peak PP** separately from earned PP.
- **Quick refresh** looks for new scores and recordings in sources that have completed a full scan, including older plays you just added. Use **Sources → Scan now** to recheck existing files, maps or removals.
- **Faster Library updates.** Search and date filters stay available while results load. Indexing does less work per score and batches disk writes. A sudden power loss can undo recent Library changes. Keep a backup of your profile.
- **Replay mods.** Flashlight follows the recorded cursor. Hidden respects the approach-only setting. Analysis reads saved lazer settings for Easy, Sudden Death and Perfect. Spun Out reconstruction uses recorded spinner evidence for osu!stable scores.

After upgrading, let the Library check your sources. If you use manual updates, choose **Sources → Scan now** so Hindsight can read available life bars and refine older results.

## Changes since 0.1.1

- First setup can find an installed osu!stable folder. You can also select it manually.
- The Library welcome screen can show backgrounds from maps on your own computer. The replay library adds more filtering and same-map comparisons.
- MP4 export offers end screens. Some styles use resources from your own osu! installation.

Back up your Hindsight profile with the app closed before upgrading an existing library. Independent clean-machine installation and a full source-to-package build have not been verified.

## Earlier changes since 0.1.0

- Imported replays can use a matching beatmap installed in osu!lazer, including maps with no local lazer score.
- Opening an older library can build an index that speeds up the Full Combo filter and its count. The first open can take longer while the index is created.
- The viewer keeps unchanged incident rows in place when analysis starts.
- In Settings → General → About, the Rewind credit opens the original project in your browser.


Hindsight includes Hindsight branding, a replay library with Stable local scores, the Replays folder, native lazer scores and explicit imports, plus search, 20 filter fields, 12 sorts, collections, favourites and review states. The replay viewer retains F2 and drop-to-open, playback/seeking, timing and incident inspection, same-map comparison, PP/SR calculations and MP4 clip export.

First setup supports osu!stable, osu!lazer or both. With lazer alone, Hindsight opens the Library. Only osu!standard is supported.

**Result → FC** finds full combos supported by the recording or confirmed by complete replay analysis. These also appear under **Passed**. Choosing a filter uses the results already available. Plays without enough evidence stay under **Unknown**.

For build prerequisites and project checks, see [the contribution guide](CONTRIBUTION.md).

Hindsight includes “YUGEN” by Garin and supports installed osu! skins. Windows builds use MSYS2 FFmpeg for MP4 export. Distribute the matching media source downloads with any Windows package that includes the encoder. See the [media guide](resources/clip-media/README.md), [known limitations](KNOWN-LIMITATIONS.md), [backup guidance](DATA-AND-BACKUP.md) and [bug-report instructions](BUG-REPORTING.md).

Based on [Rewind](https://github.com/abstrakt8/rewind) by abstrakt; **Copyright (c) 2021 abstrakt** is retained under [MIT](LICENSE.md). Third-party components retain their separate terms.
