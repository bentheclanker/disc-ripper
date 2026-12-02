# Spindle

A Windows desktop app that finds the main movie on a DVD and saves it as an MKV with **every audio track, every subtitle track and the chapter marks**. It can then shrink the video with your NVIDIA GPU (NVENC). For personal use.

Spindle is a **front end**. It contains **no decryption code** and downloads none. It drives two programs that you install yourself:

| Tool | Used for | Get it |
| --- | --- | --- |
| MakeMKV (`makemkvcon64.exe`) | Reading the disc and saving the movie as MKV (required) | https://www.makemkv.com/download/ |
| HandBrakeCLI (`HandBrakeCLI.exe`) | Optional NVENC re-encode, and a check of the finished file | https://handbrake.fr/downloads2.php (Command Line Version) |

> **Legal note.** Copy-protection laws differ by country. In the UK, getting around a disc's copy protection is not allowed even for personal copies, and most commercial DVDs have it. Spindle does not decide what is legal for you. Check your local rules before ripping a disc.

## Features

- Finds MakeMKV and HandBrakeCLI (Program Files, PATH, or "find it…"), shows their versions, and links to the official download pages when missing.
- Detects DVD drives and the disc in them, reads every title with its length, chapters, size, audio and subtitle tracks.
- **Auto-picks the main movie.** Longest title first. If several titles are almost the same length (playlist-obfuscation decoys), it scores them: cells playing in order, split into fewer cells, more audio and subtitle tracks, matching chapter count. It reports high, medium or low confidence and explains its reasons.
- Manual override: pick any other title from the list.
- Output folder, movie name (from the disc label, editable), never overwrites an existing file.
- MKV keeps all audio, all subtitles and chapters. Spindle checks MakeMKV's track rule and offers a one-click fix (with a backup of your `settings.conf`), then double-checks the finished file's track counts with HandBrakeCLI and warns if any are missing.
- Optional re-encode with NVENC: H.265 high quality, H.265 fast, H.264, AV1 (RTX 40/50), plus a CPU H.265 fallback. Audio is copied untouched, subtitles are kept as separate tracks (not burned in). Option to keep the lossless copy too.
- Progress bar with fps and ETA, Cancel (kills the tool and removes temporary files), a live log, disk space check, and eject when done.

## First run (Windows)

1. Install **MakeMKV** from makemkv.com. Run MakeMKV once so it has its beta key (see the MakeMKV forum for the current free key).
2. Optional, for shrinking with your GPU: download **HandBrakeCLI** (Command Line Version, Windows) from handbrake.fr. Unzip `HandBrakeCLI.exe` somewhere permanent, for example `C:\Program Files\HandBrake\`.
3. Run `Spindle-Setup-0.1.0-x64.exe`. Windows will warn because the installer is unsigned: click **More info**, then **Run anyway**.
4. Open Spindle. Accept the notice. If a tool is missing, use the buttons to get it, then **Check again**.
5. If you see "MakeMKV is set to skip some audio or subtitle languages", press **Keep all tracks**. Close the MakeMKV window first, otherwise it can overwrite the change when it exits.
6. Insert a DVD, press **Read disc** (this can take a minute or two), check the pick, choose a video quality and press **Rip movie**.

## Development

```
npm install
npm test            # unit tests (parsers, main-title logic, pipeline with fake tools)
npm run smoke       # end-to-end run of the real app under Xvfb with fake makemkvcon/HandBrakeCLI
npm run screenshots # UI screenshots in demo mode under Xvfb
npm run dist:win    # unsigned NSIS installer (needs wine on Linux)
```

Demo mode (`--demo-scenario=ready|missing|decoys|nogpu`) shows the UI with fake tools and a fake disc.

No auto-update: `publish: null`, and no `latest.yml` is produced.
