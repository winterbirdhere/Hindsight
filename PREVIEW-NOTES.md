# Hindsight 0.9.8

This archive contains the source for Hindsight 0.9.8. The desktop build targets Windows x64.

## What's new since 0.9.7

- **Save a Library view.** Give your filters a name and reopen them from the sidebar with the same sort order. In replay details, sort **Plays on this map** and choose a second recording, a replay file or Stable Autoplay to compare with your selected play.
- **See which tap caused the error.** Turn on **Circle missed notes** under **Display → Misses on the playfield**. Rings mark the tap identified by the analysis. **Show numbers** includes early and late timing in milliseconds and marks notes you never tapped. Each side has its own marks in a comparison. Overlay shows A’s marks.
- **Hear clips in sync.** Hindsight now builds clip audio from the song and hit sounds against the video timeline. Speed changes in the viewer use the same song processing. Very slow playback can still make sustained notes waver.
- **Compare results in one frame.** Choose **Client** for a side-by-side export to see a shared map header and each play’s grade, stats and slider errors on one results screen.
- **Find more Stable plays.** Hindsight reads newer score databases when their layout matches. Rewriting scores remains blocked on Stable builds 20261217 and newer. After installing a missing difficulty, use **Sources → Scan now** to reconnect it to a cached play.
- **Recover your Library.** Hindsight keeps two daily database copies and a copy from before a database update. Back up your full profile to keep saved filters, settings and imported replays too.
- **Get a heads-up about updates.** By default the packaged app checks GitHub at startup at most once a day. A dot on **Settings** indicates a newer release. Turn checks off or check manually under **Settings → General → Updates**. Hindsight never downloads or installs an update for you.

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
