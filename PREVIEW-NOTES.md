# Hindsight 0.9.4

This archive contains the source for Hindsight 0.9.4. The desktop build targets Windows x64.

## What's new since 0.9.3

- **Recent** shows scores from the last seven days, newest first. It now remembers its own sort order, so you can change it without affecting the rest of your Library.
- **Mods** explains which combinations are incompatible. Choose **Any selected mod** to find plays with either option. If you enter conflicting requirements in the text editor, your last results stay visible while you correct them.
- **Activity** and **Sources** explain failed calculations. Choose **Show affected replays** to investigate, then **Back to previous results** to restore your search and filters.
- Partial scores now show **Peak PP** when available. Sorting and filtering by earned PP still use earned values.
- Some lazer replays with oversized media sets can now open using an exact beatmap match from osu!stable.
- **Full Map Analysis** now counts **Extra tap** under **Tapping**. This changes the summary only. Individual diagnoses and scoring stay the same.

The Library may refresh its index the first time you open this version. Large libraries can take time to show results.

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

First setup still requires an osu!stable installation. Lazer sources are configured separately in the library. Only osu!standard is supported.

**Result → FC** finds full combos supported by the recording or confirmed by complete replay analysis. These also appear under **Passed**. Choosing a filter uses the results already available. Plays without enough evidence stay under **Unknown**.

For build prerequisites and project checks, see [the contribution guide](CONTRIBUTION.md).

Hindsight includes “YUGEN” by Garin and supports installed osu! skins. Windows builds use MSYS2 FFmpeg for MP4 export. Distribute the matching media source downloads with any Windows package that includes the encoder. See the [media guide](resources/clip-media/README.md), [known limitations](KNOWN-LIMITATIONS.md), [backup guidance](DATA-AND-BACKUP.md) and [bug-report instructions](BUG-REPORTING.md).

Based on [Rewind](https://github.com/abstrakt8/rewind) by abstrakt; **Copyright (c) 2021 abstrakt** is retained under [MIT](LICENSE.md). Third-party components retain their separate terms.
