# Hindsight 0.9.6

This archive contains the source for Hindsight 0.9.6. The desktop build targets Windows x64.

## What's new since 0.9.5

- **Faster Library calculations.** Hindsight reuses calculation engines between replays. Library calculation was about **1.6× faster** in our tests on a large library. Scanning and choosing the next replay to calculate are also faster.
- **Higher memory use while calculating.** With four threads, Hindsight used about **3.5 GiB** during calculation, dropping to about **0.7 GiB** roughly 30 seconds after the work finished. Speed and memory use vary with your computer and library.
- **Results stay visible.** While Hindsight recalculates a play, its previous PP, Peak PP, If FC and map values stay visible until the new results are ready. Replay cards still flag failed analysis and plays that haven’t been analysed.
- **Steadier scrolling.** The jump bar and group counts stay visible as results update, including the **Failed** and **No PP gained** groups.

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
