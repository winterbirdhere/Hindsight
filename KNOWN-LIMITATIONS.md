# Known limitations

## Platform and setup

The desktop build targets Windows x64. Validation on a clean Windows installation is outstanding. Linux and macOS packages are unverified. Setup accepts osu!stable or osu!lazer. With lazer alone, direct playback requires an enabled lazer source with matching beatmap and media files. Only osu!standard is supported. Missing or inaccessible replay, beatmap or media files can prevent a play from opening.

## Result and FC

**Result** uses saved results and replay evidence. A completed play can count as **Passed** without being a full combo. A stable life bar ending at zero without No Fail can indicate a failed attempt. Review **How results are decided** for details. A full combo confirmed by analysis appears under **FC** and **Passed**. Hindsight keeps uncertain results under **Unknown**.

Analysis reconstructs gameplay under the selected profile; it is not automatically a historical-client verification. Differences from saved score, grade, miss or combo statistics should be reported with their context.

## Library updates

Quick refresh finds new plays after a full scan. Use **Sources → Scan now** for changed or missing files. The Library groups disk writes to reduce waiting. A sudden power loss or operating system crash can lose recent Library changes. See [Data and backup](DATA-AND-BACKUP.md).

Stable databases from version 20150204 can be read if their layout matches. Score rewriting remains blocked on 20261217 and newer. Automatic Library database copies exclude settings, saved filters and imported recordings. Back up the full profile.

## Playback and window isolation

Sustained notes can waver at very slow speeds. Hindsight restricts page scripts to local code, but the interface still has direct file access.

## Performance

Playback performance during background calculations has yet to be fully measured.

The first open of an older library may spend time building its Full Combo lookup index. Filter response times depend on the library and hardware. A replay with a long incident list can still take time to display its first frame.

## Windows distribution

Windows packages that bundle the encoder must include its redistribution materials.

- Distribute all four matching media source downloads with the Windows package that contains the MSYS2 encoder. The package includes the FFmpeg, Rust and LLVM compiler runtime notices. [Filenames, checksums and notices](resources/clip-media/README.md)

The legacy osu! skin and embedded mod artwork carry CC BY-NC 4.0 attribution, license and modification disclosures. Preserve these disclosures and the runtime, native dependency, JavaScript, font and asset notices when distributing a build. The artwork has separate NonCommercial terms.

Hindsight includes Garin’s **YUGEN** skin. Its credits accompany the skin files.
