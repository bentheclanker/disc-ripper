# Spindle

A Windows desktop app for **movie DVDs** and **game discs you already own**. It finds the main movie on a DVD and saves it as an MKV with **every audio track, every subtitle track and the chapter marks**, and can **make the file smaller** with your NVIDIA GPU (NVENC). A **Games** section can rip unprotected PC, PlayStation and PlayStation 2 discs, or import dumps you made on your own console, verify them against a Redump DAT you provide, compress to CHD (and RVZ if you have Dolphin), and launch a user-installed emulator.

Spindle is a **front end**. It contains **no decryption or circumvention code**, downloads none, and does not ship or handle console keys, BIOS files, emulators, or Redump DAT files.

| Tool | Bundled? | Used for |
| --- | --- | --- |
| **HandBrakeCLI** 1.11.2 (official Windows x64, GPL) | Yes, used by default. You can still pick a copy you installed. | Making a movie smaller, from the disc or from an existing MKV |
| **chdman** from MAME 0.289 (GPL, with BSD-licensed source) | Yes | Compressing CD/DVD game images to CHD |
| MakeMKV (`makemkvcon64.exe`) | No — install from [makemkv.com](https://www.makemkv.com/download/) | Reading a movie DVD |
| DolphinTool, DuckStation, PCSX2, Dolphin, xemu, Xenia, RPCS3 | No — install from each project's official site | RVZ conversion (DolphinTool) and launching games |

Licence texts and a source offer for the bundled GPL tools are in the `licenses` folder (and in the installed app under `resources/licenses`).

> **Legal note.** Copy-protection laws differ by country. In the UK, getting around a disc's copy protection is not allowed even for personal copies, and most commercial DVDs have it. Spindle does not decide what is legal for you. Check your local rules before ripping a disc. Protected or encrypted media is not decrypted; the rip will fail cleanly.

## Movies

### From a disc
- Finds MakeMKV (Program Files, PATH, or "find it…") and uses the **bundled HandBrakeCLI** unless you turn that off in Options.
- Detects DVD drives and the disc in them, reads every title with its length, chapters, size, audio and subtitle tracks.
- **Auto-picks the main movie.** Longest title first. If several titles are almost the same length (playlist-obfuscation decoys), it scores them and reports high, medium or low confidence. Manual override is always available.
- Output folder, movie name (from the disc label, editable), never overwrites an existing file.
- **Shrink after ripping** is on by default, with an option to also keep the lossless copy.

### Movie details and poster (optional, off by default)
- Look up title, year, overview and poster with a **free TMDb API key you enter**. The key is stored with the operating system's encryption (Windows DPAPI via Electron `safeStorage`) and is never bundled.
- Search and override by hand. Runtime is compared with the title on the disc.
- When details are applied, files are saved in a Plex/Jellyfin folder: `Title (Year)/Title (Year).mkv` with `poster.jpg` beside the movie. This HandBrakeCLI cannot embed a title tag or cover art in the MKV itself.

### Make smaller (from an existing MKV)
- A separate **Make smaller** tab: add one or more MKV files with the file picker or by dragging them onto the window.
- Files are queued and processed one after another, with per-file and overall progress.
- Output is saved beside the original as `Name (smaller).mkv`, or in a folder you choose, or in a `Title (Year)` folder if movie details are applied. Existing files are never overwritten.
- Optional **Delete the original after a successful shrink**, off by default. The original is only deleted after the new file is saved and its tracks have been checked. If tracks are missing, it is kept.

### Size and quality
- Size presets with an estimated output size: **Small** (~1 GB), **Balanced** (~2 GB) and **High quality** (~3–4 GB) for a typical 2-hour movie, plus **Custom**.
- Estimates scale with the title's length, resolution and number of audio tracks, and are shown before you start.
- H.265 NVENC by default, with H.264, AV1 (RTX 40/50) and a CPU H.265 fallback.
- Advanced quality (CQ/RF) slider, or an optional target size in GB (uses an average bitrate).
- Audio is copied untouched by default. Optionally re-encode every soundtrack to AAC or Opus stereo to save more. Subtitles stay as separate tracks (not burned in) and chapters are kept.
- After a shrink, Spindle shows before/after sizes and the percentage saved, and double-checks track counts with HandBrakeCLI.

## Games

- **Rip from a PC drive:** PC game discs (ISO), PlayStation (raw BIN/CUE, 2352-byte sectors, with subchannel data if the drive allows it) and PlayStation 2 (ISO from a DVD or CD). No DRM or encryption circumvention.
- **Import only** for GameCube, Wii, Xbox, Xbox 360, PlayStation 3, PlayStation 4 and newer: add a dump you already made on the original console (for example with CleanRip). The UI explains this. Spindle will not decrypt those discs or handle keys.
- **Verify** against Redump DAT files **you import** (CRC32, MD5, SHA-1). DAT files are never bundled.
- **Compress** to CHD with the bundled chdman for PS1/PS2/CD-based images. Convert GameCube/Wii dumps to RVZ only if DolphinTool is installed (detected; link to the official Dolphin site).
- **Library** grid with box art and details. Optional metadata via a free user-supplied API key (IGDB through Twitch credentials; stored with `safeStorage`, off by default).
- **Launch** in user-installed emulators (DuckStation, PCSX2, Dolphin, xemu, Xenia, RPCS3), with configurable paths and auto-detection. Emulators and BIOS files are not bundled.

## Always
- Progress bar with fps and ETA (movies), Cancel, a live log, and a disk space check.
- Eject the disc when a movie rip is done.
- MakeMKV's track rule is checked, with a one-click fix (and a backup of `settings.conf`) so every audio and subtitle track is kept.

## First run (Windows)

1. Run `Spindle-Setup-0.3.0-x64.exe`, or use the portable `Spindle-Portable-0.3.0-x64.exe`. Windows will warn because the installer is unsigned: click **More info**, then **Run anyway**.
2. Open Spindle. Accept the notice. HandBrakeCLI is already included.
3. To rip a **movie** DVD: install **MakeMKV** from makemkv.com and run it once so it has its beta key (see the MakeMKV forum for the current free key). If a tool is missing, use the buttons to get it, then **Check again**.
4. If you see "MakeMKV is set to skip some audio or subtitle languages", press **Keep all tracks**. Close the MakeMKV window first, otherwise it can overwrite the change when it exits.
5. **Movies → From a disc:** insert a DVD, press **Read disc** (this can take a minute or two), check the pick, optionally look up details with a TMDb key, choose a size, then press **Rip and shrink**.
6. **Movies → Make smaller:** add MKV files, choose a size, then press **Make smaller**.
7. **Games:** rip a PC/PS1/PS2 disc, or import a dump for later consoles. Optionally import a Redump DAT to verify, and install an official emulator if you want to launch the game.

## Development

```
npm install
npm test            # unit tests (parsers, naming, DAT matching, game jobs, secrets, TMDb mocks)
npm run smoke       # end-to-end run of the real app under Xvfb with fake makemkvcon/HandBrakeCLI
npm run screenshots # UI screenshots in demo mode under Xvfb
npm run bundle:tools # download and verify official HandBrakeCLI and chdman (checksums in vendor/manifest.json)
npm run dist:win    # unsigned NSIS installer and portable exe (needs wine on Linux)
```

Demo mode (`--demo-scenario=ready|missing|decoys|nogpu|shrink|shrink-done|movie-details|games|games-rip|games-import`) shows the UI with fake tools, a fake disc, fake MKVs or a fake game library.

No auto-update: `publish: null`, and no `latest.yml` is produced.
