import * as fs from "node:fs";
import * as path from "node:path";
import { parseDiscInfo, parseDrives } from "../shared/makemkv";
import { pickMainTitle } from "../shared/mainTitle";
import type { DiscRead } from "../shared/api";
import type { DriveInfo, JobState, ToolStatus } from "../shared/types";
import { initialState } from "./job";

/** Demo mode: fake tools, a fake disc and a simulated job so the UI can be shown without a drive. */
export type DemoScenario = "ready" | "missing" | "decoys" | "ripping" | "encoding" | "done" | "nogpu";

const fx = (root: string, n: string) => fs.readFileSync(path.join(root, "tests", "fixtures", n), "utf8");

export function demoTools(s: DemoScenario): ToolStatus {
  if (s === "missing") return { makemkv: { found: false }, handbrake: { found: false, nvencEncoders: [] }, gpu: { name: "NVIDIA GeForce RTX 5060", nvidia: true }, platform: "win32" };
  if (s === "nogpu")
    return {
      makemkv: { found: true, path: "C:\\Program Files (x86)\\MakeMKV\\makemkvcon64.exe", version: "1.17.8" },
      handbrake: { found: true, path: "C:\\Program Files\\HandBrake\\HandBrakeCLI.exe", version: "1.9.2", nvencEncoders: [] },
      gpu: { name: "Intel(R) UHD Graphics", nvidia: false },
      platform: "win32",
    };
  return {
    makemkv: { found: true, path: "C:\\Program Files (x86)\\MakeMKV\\makemkvcon64.exe", version: "1.17.8" },
    handbrake: { found: true, path: "C:\\Program Files\\HandBrake\\HandBrakeCLI.exe", version: "1.9.2", nvencEncoders: ["nvenc_av1", "nvenc_h264", "nvenc_h265"] },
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
  disc.titles = disc.titles.filter((t) => t.durationSec >= 300); // MakeMKV's --minlength does this on a real disc
  return { disc, pick: pickMainTitle(disc.titles) };
}

export function demoJobSteps(kind: "rip" | "encode" | "done", name: string): JobState[] {
  const base = { ...initialState(), title: 0, movieName: name, startedAt: Date.now() - 95_000 };
  if (kind === "rip")
    return [{ ...base, stage: "ripping", stageLabel: "Saving the movie from the disc", stagePercent: 38.2, percent: 35.1 }];
  if (kind === "encode")
    return [{ ...base, stage: "encoding", stageLabel: "Re-encoding (H.265 NVENC, high quality)", stagePercent: 61.4, percent: 78.2, fps: 412.6, eta: "3m 20s" }];
  return [
    {
      ...base,
      stage: "done",
      stageLabel: "Finished",
      stagePercent: 100,
      percent: 100,
      outputs: [`C:\\Users\\Ben\\Videos\\Spindle\\${name}.mkv`],
      warnings: [],
    },
  ];
}

export const DEMO_LOG = [
  'MSG:1005,0,1,"MakeMKV v1.17.8 win(x64-release) started"',
  'MSG:3307,0,2,"File 00003.mpls was added as title #3"',
  'PRGT:5018,0,"Saving to MKV file"',
  "PRGV:8192,8192,65536",
  "PRGV:24576,24576,65536",
  "Encoding: task 1 of 1, 61.40 % (412.60 fps, avg 398.10 fps, ETA 00h03m20s)",
];
