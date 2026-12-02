import * as fs from "node:fs";
import * as path from "node:path";
import { parseDiscInfo, parseDrives } from "../shared/makemkv";
import { pickMainTitle } from "../shared/mainTitle";
import type { DiscRead } from "../shared/api";
import type { DriveInfo, JobState, MkvInfo, ToolStatus } from "../shared/types";
import { initialState } from "./job";
import type { GameEntry } from "../shared/games";
import type { MovieDetails } from "../shared/movieMeta";

/** Demo mode: fake tools, a fake disc and a simulated job so the UI can be shown without a drive. */
export type DemoScenario = "ready" | "missing" | "decoys" | "ripping" | "encoding" | "done" | "nogpu" | "shrink" | "shrink-done" | "movie-details" | "games" | "games-rip" | "games-import";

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
  };
}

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
  },
];
