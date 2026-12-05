import type { BatchState } from "../shared/batch";
import type { WatchActivity, WatchFolder, WatchLogEntry } from "../shared/watch";
import * as fs from "node:fs";
import * as path from "node:path";
import { parseDiscInfo, parseDrives } from "../shared/makemkv";
import { pickMainTitle } from "../shared/mainTitle";
import type { DiscRead } from "../shared/api";
import type { DriveInfo, JobState, MkvInfo, ToolStatus } from "../shared/types";
import { initialState } from "./job";
import type { GameEntry } from "../shared/games";
import { DEFAULT_FOLDER_OPTIONS, summariseFolder, type FolderItem, type FolderState } from "../shared/folderChd";
import type { MovieDetails } from "../shared/movieMeta";

/** Demo mode: fake tools, a fake disc and a simulated job so the UI can be shown without a drive. */
export type DemoScenario = "ready" | "missing" | "decoys" | "ripping" | "encoding" | "done" | "nogpu" | "shrink" | "shrink-done" | "movie-details" | "games" | "games-rip" | "games-import" | "sets" | "saves" | "steam" | "folder" | "folder-done";

const fx = (root: string, n: string) => fs.readFileSync(path.join(root, "tests", "fixtures", n), "utf8");

export function demoTools(s: DemoScenario): ToolStatus {
  const chdman = { found: true, path: "C:\\Program Files\\Spindle\\resources\\chdman\\chdman.exe", version: "0.289", source: "bundled" as const };
  const dolphinTool = { found: false as const };
  const bundledHb = {
    found: true,
    path: "C:\\Program Files\\Spindle\\resources\\handbrake\\HandBrakeCLI.exe",
    version: "1.11.2",
    nvencEncoders: ["nvenc_av1", "nvenc_h264", "nvenc_h265"],
    source: "bundled" as const,
  };
  if (s === "missing")
    return {
      makemkv: { found: false },
      handbrake: bundledHb,
      chdman,
      dolphinTool,
      gpu: { name: "NVIDIA GeForce RTX 5060", nvidia: true },
      platform: "win32",
    };
  if (s === "nogpu")
    return {
      makemkv: { found: true, path: "C:\\Program Files (x86)\\MakeMKV\\makemkvcon64.exe", version: "1.17.8" },
      handbrake: { ...bundledHb, nvencEncoders: [] },
      chdman,
      dolphinTool,
      gpu: { name: "Intel(R) UHD Graphics", nvidia: false },
      platform: "win32",
    };
  return {
    makemkv: { found: true, path: "C:\\Program Files (x86)\\MakeMKV\\makemkvcon64.exe", version: "1.17.8" },
    handbrake: bundledHb,
    chdman,
    dolphinTool,
    gpu: { name: "NVIDIA GeForce RTX 5060", nvidia: true },
    platform: "win32",
    freemkv: { found: true, path: "C:\\Users\\Ben\\Tools\\freemkv\\freemkv.exe", version: "1.8.11" },
  };
}

const ago = (min: number) => Date.now() - min * 60_000;

export const DEMO_BATCH: BatchState = {
  phase: "waiting",
  options: { pattern: "{disc}", shrink: true, unsure: "rip-best" },
  startedAt: ago(96),
  message: "Disc ejected. Disc 3 done. Insert the next disc, or press Finish batch.",
  items: [
    { n: 1, discLabel: "HIGH_PLAINS_DRIFTER", name: "High Plains Drifter", status: "done", titleIndex: 0, confidence: "high", percent: 100, output: "C:\\Users\\Ben\\Videos\\Spindle\\High Plains Drifter.mkv", sourceBytes: 5_412_000_000, outputBytes: 1_402_000_000, savedPercent: 74.1, startedAt: ago(96), endedAt: ago(68) },
    { n: 2, discLabel: "THE_LAST_LIGHTHOUSE_WS", name: "The Last Lighthouse", status: "done", titleIndex: 2, confidence: "medium", percent: 100, output: "C:\\Users\\Ben\\Videos\\Spindle\\The Last Lighthouse.mkv", sourceBytes: 6_105_000_000, outputBytes: 1_688_000_000, savedPercent: 72.4, warnings: ["Not sure which title is the movie; ripped the best guess (title 3)."], startedAt: ago(66), endedAt: ago(35) },
    { n: 3, discLabel: "STEEL_HARBOR", name: "Steel Harbor", status: "failed", error: "MakeMKV couldn't read the disc (scratched?).", startedAt: ago(33), endedAt: ago(29) },
    { n: 4, discLabel: "NORTHERN_LIGHTS_D1", name: "Northern Lights", status: "done", titleIndex: 0, confidence: "high", percent: 100, output: "C:\\Users\\Ben\\Videos\\Spindle\\Northern Lights.mkv", sourceBytes: 4_870_000_000, outputBytes: 1_190_000_000, savedPercent: 75.6, startedAt: ago(28), endedAt: ago(1) },
  ],
};

const REC = "C:\\Users\\Ben\\Videos\\Recordings";
const CAP = "D:\\Capture\\Camcorder";
export const DEMO_WATCH: { folders: WatchFolder[]; activity: WatchActivity[]; log: WatchLogEntry[] } = {
  folders: [
    { id: "w1", path: REC, enabled: true, preset: "balanced", encoder: null, outputDir: null, types: "mkv", includeSubfolders: false, deleteOriginal: false, includeExisting: false },
    { id: "w2", path: CAP, enabled: true, preset: "small", encoder: "nvenc_h265", outputDir: "D:\\Capture\\Smaller", types: "video", includeSubfolders: true, deleteOriginal: false, includeExisting: false },
  ],
  activity: [
    { path: `${REC}\\Match night 2026-11-30.mkv`, folderId: "w1", status: "encoding", percent: 41.5, eta: "6m 10s", at: ago(3) },
    { path: `${CAP}\\Tape 07.mp4`, folderId: "w2", status: "waiting", percent: 0, at: ago(1) },
  ],
  log: [
    { key: "a", path: `${REC}\\Quiz night.mkv`, folderId: "w1", at: ago(50), result: "done", output: `${REC}\\Quiz night (smaller).mkv`, sourceBytes: 8_200_000_000, outputBytes: 1_930_000_000 },
    { key: "b", path: `${CAP}\\Tape 06.mp4`, folderId: "w2", at: ago(140), result: "done", output: "D:\\Capture\\Smaller\\Tape 06 (smaller).mkv", sourceBytes: 3_100_000_000, outputBytes: 880_000_000 },
    { key: "c", path: `${CAP}\\Tape 05.mp4`, folderId: "w2", at: ago(190), result: "failed", error: "HandBrake stopped: the file is damaged near 00:41:12." },
    { key: "d", path: `${REC}\\Old stream.mkv`, folderId: "w1", at: ago(60 * 24 * 3), result: "skipped-existing" },
  ],
};

export function demoDrives(root: string, s: DemoScenario): DriveInfo[] {
  const drives = parseDrives(fx(root, "makemkv-drives.txt"));
  if (s === "decoys") drives[0].discName = "STEEL_HARBOR";
  return drives;
}

export function demoDisc(root: string, s: DemoScenario): DiscRead {
  const disc = parseDiscInfo(fx(root, s === "decoys" ? "makemkv-info-decoys.txt" : "makemkv-info-simple.txt"));
  disc.titles = disc.titles.filter((t) => t.durationSec >= 300);
  return { disc, pick: pickMainTitle(disc.titles) };
}

export const DEMO_MKVS: MkvInfo[] = [
  {
    path: "C:\\Users\\Ben\\Videos\\Spindle\\The Last Lighthouse.mkv",
    name: "The Last Lighthouse.mkv",
    sizeBytes: 6_912_000_000,
    durationSec: 6756,
    width: 720,
    height: 480,
    displayWidth: 854,
    audioTracks: 3,
    subtitleTracks: 3,
    chapters: 24,
    audioBitrates: [448000, 448000, 192000],
  },
  {
    path: "C:\\Users\\Ben\\Videos\\Spindle\\Steel Harbor.mkv",
    name: "Steel Harbor.mkv",
    sizeBytes: 7_410_000_000,
    durationSec: 7452,
    width: 720,
    height: 480,
    displayWidth: 854,
    audioTracks: 2,
    subtitleTracks: 2,
    chapters: 27,
    audioBitrates: [448000, 448000],
  },
];

export function demoJobSteps(kind: "rip" | "encode" | "done", name: string): JobState[] {
  const base = { ...initialState(), kind: "rip" as const, title: 0, movieName: name, startedAt: Date.now() - 95_000 };
  if (kind === "rip")
    return [{ ...base, stage: "ripping", stageLabel: "Saving the movie from the disc", stagePercent: 38.2, percent: 35.1 }];
  if (kind === "encode")
    return [{
      ...base,
      stage: "encoding",
      stageLabel: "Making it smaller",
      stagePercent: 61.4,
      percent: 78.2,
      fps: 412.6,
      eta: "3m 20s",
      sourceBytes: 6_912_000_000,
    }];
  return [
    {
      ...base,
      stage: "done",
      stageLabel: "Finished",
      stagePercent: 100,
      percent: 100,
      outputs: [`C:\\Users\\Ben\\Videos\\Spindle\\${name}.mkv`],
      warnings: [],
      sourceBytes: 6_912_000_000,
      outputBytes: 2_140_000_000,
      savedPercent: 69,
    },
  ];
}

export function demoShrinkJob(kind: "encoding" | "done"): JobState {
  const a = DEMO_MKVS[0];
  const b = DEMO_MKVS[1];
  const outA = "C:\\Users\\Ben\\Videos\\Spindle\\The Last Lighthouse (smaller).mkv";
  const outB = "C:\\Users\\Ben\\Videos\\Spindle\\Steel Harbor (smaller).mkv";
  if (kind === "encoding") {
    return {
      ...initialState(),
      kind: "shrink",
      stage: "encoding",
      movieName: a.name,
      currentFile: a.path,
      stageLabel: "Making The Last Lighthouse.mkv smaller",
      stagePercent: 54,
      percent: 27,
      fps: 390,
      eta: "4m 10s",
      sourceBytes: a.sizeBytes,
      startedAt: Date.now() - 80_000,
      queueTotal: 2,
      queueIndex: 0,
      queue: [
        { path: a.path, name: a.name, status: "encoding", sourceBytes: a.sizeBytes },
        { path: b.path, name: b.name, status: "waiting", sourceBytes: b.sizeBytes },
      ],
    };
  }
  return {
    ...initialState(),
    kind: "shrink",
    stage: "done",
    movieName: b.name,
    stageLabel: "Finished",
    stagePercent: 100,
    percent: 100,
    outputs: [outA, outB],
    sourceBytes: a.sizeBytes + b.sizeBytes,
    outputBytes: 2_140_000_000 + 2_280_000_000,
    savedPercent: 69.1,
    queueTotal: 2,
    queueIndex: 1,
    startedAt: Date.now() - 280_000,
    queue: [
      { path: a.path, name: a.name, status: "done", sourceBytes: a.sizeBytes, outputBytes: 2_140_000_000, outputPath: outA, savedPercent: 69 },
      { path: b.path, name: b.name, status: "done", sourceBytes: b.sizeBytes, outputBytes: 2_280_000_000, outputPath: outB, savedPercent: 69.2 },
    ],
  };
}

export const DEMO_LOG = [
  'MSG:1005,0,1,"MakeMKV v1.17.8 win(x64-release) started"',
  'MSG:3307,0,2,"File 00003.mpls was added as title #3"',
  'PRGT:5018,0,"Saving to MKV file"',
  "PRGV:8192,8192,65536",
  "PRGV:24576,24576,65536",
  "Encoding: task 1 of 1, 61.40 % (412.60 fps, avg 398.10 fps, ETA 00h03m20s)",
];

export const DEMO_MOVIE: MovieDetails = {
  id: 424,
  title: "The Last Lighthouse",
  year: 2004,
  overview: "A keeper holds the light on a vanishing shore.",
  posterPath: "/lighthouse.jpg",
  posterUrl: "https://image.tmdb.org/t/p/w500/lighthouse.jpg",
  runtimeMin: 113,
  imdbId: "tt1234567",
  runtimeMatch: "yes",
};

export const DEMO_GAMES: GameEntry[] = [
  {
    id: "demo-ps1",
    platform: "ps1",
    title: "Steel Harbor",
    year: 1999,
    overview: "A rain-soaked port city on the edge of collapse.",
    path: "C:\\Users\\Ben\\Videos\\Spindle\\Games\\Steel Harbor\\Steel Harbor.chd",
    sizeBytes: 412_000_000,
    crc32: "aabbccdd",
    sha1: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    datMatch: { datName: "Sony - PlayStation", gameName: "Steel Harbor (USA)", status: "ok", summary: "Matches Steel Harbor (USA) (SHA-1)." },
    addedAt: Date.now() - 86_400_000,
    source: "rip",
    posterPath: "demo://steel-harbor",
  },
  {
    id: "demo-gc",
    platform: "gamecube",
    title: "Tidal Cross",
    year: 2003,
    overview: "A river-racing adventure imported from a CleanRip dump.",
    path: "C:\\Users\\Ben\\Videos\\Spindle\\Games\\Tidal Cross\\Tidal Cross.iso",
    sizeBytes: 1_459_978_240,
    addedAt: Date.now() - 3_600_000,
    source: "import",
    posterPath: "demo://tidal-cross",
  },
  {
    id: "demo-wii",
    platform: "wii",
    title: "Beacon Kart",
    year: 2008,
    path: "C:\\Users\\Ben\\Videos\\Spindle\\Games\\Beacon Kart\\Beacon Kart.rvz",
    sizeBytes: 890_000_000,
    addedAt: Date.now() - 7_200_000,
    source: "import",
    posterPath: "demo://beacon-kart",
    playSeconds: 5400,
  },
  {
    id: "demo-ps2",
    platform: "ps2",
    title: "Harbor Nights",
    year: 2004,
    path: "C:\\Users\\Ben\\Videos\\Spindle\\Games\\Harbor Nights\\Harbor Nights.iso",
    sizeBytes: 4_300_000_000,
    addedAt: Date.now() - 1_800_000,
    source: "import",
    posterPath: "demo://harbor-nights",
  },
  ...[1, 2].map((n) => ({
    id: `demo-ff7-${n}`,
    platform: "ps1" as const,
    title: `Starlight Chronicles (Disc ${n})`,
    year: 1997,
    path: `C:\\Users\\Ben\\Videos\\Spindle\\Games\\Starlight Chronicles\\Starlight Chronicles (Disc ${n}).chd`,
    sizeBytes: 520_000_000,
    addedAt: Date.now() - 5_000_000,
    source: "import" as const,
    m3uPath: n === 1 ? "C:\\Users\\Ben\\Videos\\Spindle\\Games\\Starlight Chronicles\\Starlight Chronicles.m3u" : undefined,
    playSeconds: n === 1 ? 27_300 : undefined,
    posterPath: "demo://starlight",
  })),
];

const PS2 = "H:\\5. Games\\Playstation 2";
const GB = 1024 ** 3;
const fi = (id: number, rel: string, platform: FolderItem["platform"], kind: FolderItem["kind"], gb: number, rest: Partial<FolderItem>): FolderItem => ({ id, path: `${PS2}\\${rel}`, rel, platform, kind, sizeBytes: Math.round(gb * GB), status: "queued", percent: 0, ...rest });

/** Compress folder screenshots: a half-done queue, and a finished one. */
export function demoFolder(scenario: "folder" | "folder-done"): FolderState {
  const opts = { ...DEFAULT_FOLDER_OPTIONS, recursive: true };
  const items: FolderItem[] = [
    fi(0, "Cobalt Strike.iso", "ps2", "dvd", 4.12, { status: "done", percent: 100, zeroPercent: 31.4, sampled: true, estSavedPercent: 31.4, chdBytes: Math.round(2.71 * GB), savedBytes: Math.round(1.41 * GB), chdPath: `${PS2}\\Cobalt Strike.chd`, message: "The CHD holds the same data as Cobalt Strike.iso. 4.12 GB → 2.71 GB. The original was kept." }),
    fi(1, "Orbit Jockeys.iso", "ps2", "dvd", 7.84, { status: "skipped", percent: 100, zeroPercent: 1.8, sampled: true, estSavedPercent: 1.8, message: "Estimated saving 1.8% is below your 5% threshold." }),
    fi(2, "Steel Harbor 2.iso", "ps2", "dvd", 3.66, { status: "done", percent: 100, zeroPercent: 18.9, sampled: true, estSavedPercent: 18.9, chdBytes: Math.round(2.64 * GB), savedBytes: Math.round(1.02 * GB), chdPath: `${PS2}\\Steel Harbor 2.chd`, message: "The CHD holds the same data as Steel Harbor 2.iso. 3.66 GB → 2.64 GB. The original was kept." }),
    fi(3, "Racing\\Night Circuit.iso", "ps2", "dvd", 4.37, { status: scenario === "folder" ? "compressing" : "failed", percent: scenario === "folder" ? 42.6 : 0, stageLabel: "Compressing (createdvd)", zeroPercent: 22.1, sampled: true, estSavedPercent: 22.1, message: scenario === "folder" ? undefined : "Not enough free space next to the image for the CHD (needs about 3.5 GB, 2.1 GB free)." }),
    fi(4, "Racing\\Rally Cup.iso", "ps2", "dvd", 2.9, scenario === "folder" ? {} : { status: "done", percent: 100, zeroPercent: 12.2, sampled: true, estSavedPercent: 12.2, chdBytes: Math.round(2.3 * GB), savedBytes: Math.round(0.6 * GB), chdPath: `${PS2}\\Racing\\Rally Cup.chd`, message: "The CHD holds the same data as Rally Cup.iso. 2.90 GB → 2.30 GB. The original was kept." }),
    fi(5, "Racing\\Dune Runner.iso", "ps2", "dvd", 4.5, scenario === "folder" ? {} : { status: "skipped", percent: 100, zeroPercent: 2.4, sampled: true, estSavedPercent: 2.4, message: "Estimated saving 2.4% is below your 5% threshold." }),
  ];
  const st: FolderState = { phase: scenario === "folder" ? "running" : "finished", folder: PS2, options: opts, items, current: scenario === "folder" ? 3 : -1, message: scenario === "folder" ? "4 of 6: Racing\\Night Circuit.iso" : "Finished.", startedAt: Date.now() - 22 * 60_000 };
  if (scenario === "folder-done") st.summary = summariseFolder(items);
  return st;
}
