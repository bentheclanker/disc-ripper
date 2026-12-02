# Spindle

A Windows desktop app that finds the main movie on a DVD and saves it as an MKV with **every audio track, every subtitle track and the chapter marks**. It can then **make the file smaller**, either right after ripping the disc or from an MKV you already have, using your NVIDIA GPU (NVENC). For personal use.

Spindle is a **front end**. It contains **no decryption code** and downloads none. It drives two programs that you install yourself:

| Tool | Used for | Get it |
| --- | --- | --- |
| MakeMKV (`makemkvcon64.exe`) | Reading the disc and saving the movie as MKV (needed to rip) | https://www.makemkv.com/download/ |
| HandBrakeCLI (`HandBrakeCLI.exe`) | Making a movie smaller, from the disc or from an existing MKV | https://handbrake.fr/downloads2.php (Command Line Version) |

> **Legal note.** Copy-protection laws differ by country. In the UK, getting around a disc's copy protection is not allowed even for personal copies, and most commercial DVDs have it. Spindle does not decide what is legal for you. Check your local rules before ripping a disc.

## Features

### From a disc
- Finds MakeMKV and HandBrakeCLI (Program Files, PATH, or "find it…"), shows their versions, and links to the official download pages when missing.
- Detects DVD drives and the disc in them, reads every title with its length, chapters, size, audio and subtitle tracks.
- **Auto-picks the main movie.** Longest title first. If several titles are almost the same length (playlist-obfuscation decoys), it scores them and reports high, medium or low confidence.
- Manual override: pick any other title from the list.
- Output folder, movie name (from the disc label, editable), never overwrites an existing file.
- **Shrink after ripping** is on by default, with an option to also keep the lossless copy.

### Make smaller (from an existing MKV)
- A separate **Make smaller** tab: add one or more MKV files with the file picker or by dragging them onto the window.
- Files are queued and processed one after another, with per-file and overall progress.
- Output is saved beside the original as `Name (smaller).mkv`, or in a folder you choose. Existing files are never overwritten.
- Optional **Delete the original after a successful shrink**, off by default. The original is only deleted after the new file is saved and its tracks have been checked. If tracks are missing, it is kept.

### Size and quality
- Size presets with an estimated output size: **Small** (~1 GB), **Balanced** (~2 GB) and **High quality** (~3–4 GB) for a typical 2-hour movie, plus **Custom**.
- Estimates scale with the title's length, resolution and number of audio tracks, and are shown before you start.
- H.265 NVENC by default, with H.264, AV1 (RTX 40/50) and a CPU H.265 fallback.
- Advanced quality (CQ/RF) slider, or an optional target size in GB (uses an average bitrate).
- Audio is copied untouched by default. Optionally re-encode every soundtrack to AAC or Opus stereo to save more. Subtitles stay as separate tracks (not burned in) and chapters are kept.
- After a shrink, Spindle shows before/after sizes and the percentage saved, and double-checks track counts with HandBrakeCLI.

### Always
- Progress bar with fps and ETA, Cancel (kills the tool and removes temporary files), a live log, and a disk space check.
- Eject the disc when a rip is done.
- MakeMKV's track rule is checked, with a one-click fix (and a backup of `settings.conf`) so every audio and subtitle track is kept.

## First run (Windows)

1. To rip a disc: install **MakeMKV** from makemkv.com and run it once so it has its beta key (see the MakeMKV forum for the current free key).
2. To shrink a movie (from a disc or an existing MKV): download **HandBrakeCLI** (Command Line Version, Windows) from handbrake.fr. Put `HandBrakeCLI.exe` somewhere permanent, for example `C:\Program Files\HandBrake\`.
3. Run `Spindle-Setup-0.2.0-x64.exe`. Windows will warn because the installer is unsigned: click **More info**, then **Run anyway**.
4. Open Spindle. Accept the notice. If a tool is missing, use the buttons to get it, then **Check again**.
5. If you see "MakeMKV is set to skip some audio or subtitle languages", press **Keep all tracks**. Close the MakeMKV window first, otherwise it can overwrite the change when it exits.
6. **From a disc:** insert a DVD, press **Read disc** (this can take a minute or two), check the pick, choose a size, then press **Rip and shrink**.
7. **From an MKV:** open the **Make smaller** tab, add files, choose a size, then press **Make smaller**.

## Development

```
npm install
npm test            # unit tests (parsers, main-title logic, size estimates, shrink queue)
npm run smoke       # end-to-end run of the real app under Xvfb with fake makemkvcon/HandBrakeCLI
npm run screenshots # UI screenshots in demo mode under Xvfb
npm run dist:win    # unsigned NSIS installer (needs wine on Linux)
```

Demo mode (`--demo-scenario=ready|missing|decoys|nogpu|shrink|shrink-done`) shows the UI with fake tools, a fake disc or fake MKV files.

No auto-update: `publish: null`, and no `latest.yml` is produced.
