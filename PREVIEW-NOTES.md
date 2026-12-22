# Hindsight 0.9.7

This archive contains the source for Hindsight 0.9.7. The desktop build targets Windows x64.

## What's new since 0.9.6

- **Compare two plays side by side.** Pick another replay of the same map or use Autoplay as a perfect reference. Swap sides and step through either player's mistakes. Each recording keeps its own Stable or lazer scoring rules.
- **Export a comparison.** Put both playfields in one MP4 using the first replay's audio and playback rate. When both recorded plays finish, choose **Client** to show each player's Stable or lazer results side by side, or **Hindsight** for one shared card. Swapping sides also swaps the results. Failed plays or missing artwork use the shared card. Autoplay supports the shared card only. Solo and paired Hindsight cards no longer show a logo. Exports keep your music and effects balance even when Hindsight is muted or turned down.
- **Find recent Stable plays sooner.** The Library can show recent replay files before Stable saves their scores. Quick refresh retries files that were still being written. Compare can open while indexing continues, and returning to the Library preserves your place. If an osu! folder is unavailable, the Library keeps the saved path and identifies the missing folder.
- **Review plays more accurately.** Native lazer slider-end tracking is closer to recorded results. Accuracy, timing and bias displays are more consistent, and Full-map analysis selects the intended miss. Reconstructed results can still differ from the recording.
- **Playback and controls.** Arrow keys work after a timeline click. The bracket keys step through incidents, and Next, Previous and Esc respond more reliably. Skin hit images, combo colours and spinners render more consistently.

Stable score database version 20261217 is supported for reading only. Hindsight blocks deletion when it cannot safely check every score source, which can also affect replays from other sources.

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
