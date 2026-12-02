// Real libVLC playback smoke test under Xvfb (Linux: system libvlc.so.5 + our vmem shim),
// using a generated sample with two audio tracks, a subtitle track and chapters.
import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { root } from "./automation-lib.mjs";

export function makeSample(dir, name = "Sample Film (2024)", seconds = 40, video = "testsrc2=size=720x480:rate=30000/1001") {
  const folder = path.join(dir, name);
  fs.mkdirSync(folder, { recursive: true });
  const srt = path.join(dir, "s.srt");
  fs.writeFileSync(srt, "1\n00:00:00,300 --> 00:00:06,000\nSubtitles from track one\n\n2\n00:00:06,200 --> 00:00:11,500\nSecond subtitle line\n\n3\n00:00:11,700 --> 00:00:39,500\nThe subtitle track stays on screen here\n");
  const meta = path.join(dir, "ch.txt");
  fs.writeFileSync(meta, ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=6000\ntitle=Opening\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=6000\nEND=40000\ntitle=Ending\n");
  const file = path.join(folder, `${name}.mkv`);
  execFileSync("ffmpeg", ["-v", "error", "-y",
    "-f", "lavfi", "-i", video,
    "-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`,
    "-f", "lavfi", "-i", `sine=frequency=660:duration=${seconds}`,
    "-i", srt, "-i", meta,
    "-map", "0:v", "-map", "1:a", "-map", "2:a", "-map", "3:s", "-map_chapters", "4",
    "-vf", "setsar=32/27", "-c:v", "mpeg2video", "-q:v", "3", "-c:a", "ac3", "-c:s", "srt",
    "-metadata:s:a:0", "language=eng", "-metadata:s:a:0", "title=English Stereo",
    "-metadata:s:a:1", "language=fre", "-metadata:s:a:1", "title=Français",
    "-metadata:s:s:0", "language=eng", "-t", String(seconds), file]);
  return file;
}

/** A tiny unprotected DVD-Video folder (two VOB parts) and a "protected" copy with the CSS scrambling bits set. */
export function makeDvd(dir) {
  const clear = path.join(dir, "Clear Disc", "VIDEO_TS");
  const prot = path.join(dir, "Protected Disc", "VIDEO_TS");
  fs.mkdirSync(clear, { recursive: true });
  fs.mkdirSync(prot, { recursive: true });
  for (const i of [1, 2]) {
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `testsrc=size=720x480:rate=30000/1001:duration=8`, "-f", "lavfi", "-i", "sine=frequency=330:duration=8",
      "-vf", "setsar=8/9", "-c:v", "mpeg2video", "-b:v", "4M", "-c:a", "ac3", "-f", "dvd", path.join(clear, `VTS_01_${i}.VOB`)]);
  }
  fs.writeFileSync(path.join(clear, "VTS_01_0.VOB"), Buffer.alloc(2048));
  // Protected copy: same bytes but every PES header claims scrambling (Spindle must refuse it).
  for (const f of fs.readdirSync(clear)) {
    const b = fs.readFileSync(path.join(clear, f));
    for (let off = 0; off + 2048 <= b.length; off += 2048) {
      if (b[off] !== 0 || b[off + 1] !== 0 || b[off + 2] !== 1 || b[off + 3] !== 0xba) continue;
      let q = off + 14 + (b[off + 13] & 7);
      if (b[q + 3] === 0xbb) q += 6 + ((b[q + 4] << 8) | b[q + 5]);
      if (b[q] === 0 && b[q + 1] === 0 && b[q + 2] === 1 && (b[q + 3] >= 0xe0 || b[q + 3] === 0xbd || (b[q + 3] >= 0xc0 && b[q + 3] <= 0xdf))) b[q + 6] |= 0x10;
    }
    fs.writeFileSync(path.join(prot, f), b);
  }
  return { clear: path.dirname(clear), prot: path.dirname(prot) };
}

export const GL_FLAGS = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"];

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "spindle-player-"));
  const out = path.join(tmp, "out");
  makeSample(out);
  const dvd = makeDvd(out);
  const userData = path.join(tmp, "ud");
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ acknowledgedNotice: true, outputDir: out }));
  const shot = path.join(tmp, "player.png");
  const js = (code) => ({ js: `(async () => { ${code} })()` });
  const sleep = (ms) => `await new Promise(r=>setTimeout(r,${ms}));`;
  const key = (k, extra = "") => `window.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(k)}${extra}})); ${sleep(500)}`;
  const text = "document.body.innerText";
  const selects = "[...document.querySelectorAll('.controls select')]";
  const steps = [
    { wait: 1500 },
    js(`[...document.querySelectorAll('.tabbtn')].find(b=>b.textContent==='Library').click(); ${sleep(800)}
        if(!${text}.includes('Sample Film (2024)')) throw new Error('library missing sample: '+${text}.slice(0,400));
        [...document.querySelectorAll('.lib-item button')].find(b=>b.textContent==='Play').click(); ${sleep(3500)}`),
    js(`const t=${text}; if(!/FSR 1/.test(document.querySelector('.stats')?.textContent||'')) throw new Error('no FSR stats: '+t.slice(0,800));
        const st=document.querySelector('.stats').textContent; if(!st.startsWith('720×480')) throw new Error('bad stats '+st);
        const c=document.querySelector('.screen canvas'); const k=document.createElement('canvas'); k.width=64; k.height=36; const g=k.getContext('2d'); g.drawImage(c,0,0,64,36);
        const d=g.getImageData(0,0,64,36).data; let sum=0, sq=0; for(let i=0;i<d.length;i+=4){const v=d[i]+d[i+1]+d[i+2]; sum+=v; sq+=v*v;} const n=d.length/4; const varc=sq/n-(sum/n)**2;
        if(varc<200) throw new Error('canvas looks blank, variance '+varc);
        const s=${selects}; const audio=s[0], subs=s[1];
        if(audio.options.length!==2) throw new Error('audio tracks '+audio.options.length+': '+[...audio.options].map(o=>o.text));
        if(subs.options.length!==2 || subs.options[0].text!=='Off') throw new Error('subtitle menu '+[...subs.options].map(o=>o.text));
        return 'tracks audio='+[...audio.options].map(o=>o.text).join('|')+' subs='+[...subs.options].map(o=>o.text).join('|')+' ; stats '+st+' ; variance '+Math.round(varc);`),
    js(`${key("s")} ${key("a")} ${sleep(800)} const s=${selects}; if(s[1].selectedOptions[0].text==='Off') throw new Error('S did not enable subtitles');
        if(s[0].selectedIndex!==1) throw new Error('A did not switch audio, index '+s[0].selectedIndex);
        return 'after S/A audio='+s[0].selectedOptions[0].text+' subs='+s[1].selectedOptions[0].text;`),
    js(`${key("ArrowRight")} ${sleep(700)} const tm=document.querySelector('.controls .time').textContent;  if(!/^0:(0[7-9]|1\\d)/.test(tm)) throw new Error('seek did not move: '+tm); return 'time after → '+tm;`),
    js(`${key("u")} ${sleep(400)} if(!/bilinear/.test(document.querySelector('.stats').textContent)) throw new Error('U did not turn upscaler off');
        ${key("u")} ${sleep(400)} if(!/FSR 1/.test(document.querySelector('.stats').textContent)) throw new Error('U did not turn FSR back on');
        ${key("c")} ${sleep(400)} if(!document.querySelector('.cmp-label')) throw new Error('C did not enable compare');
        return 'compare labels '+[...document.querySelectorAll('.cmp-label')].map(x=>x.textContent).join(' | ');`),
    js(`document.querySelector('.up-list input[type=radio]:nth-of-type(1)'); [...document.querySelectorAll('.up-opt')][2].click(); ${sleep(1500)}
        const st=document.querySelector('.stats').textContent; if(!/Anime4K \\(\\d+ passes\\)/.test(st)) throw new Error('anime4k stats '+st); return 'anime4k '+st;`),
    { shot },
    js(`${key(" ")} ${sleep(800)} if(!document.querySelector('.controls .play').textContent.includes('▶')) throw new Error('space did not pause'); return 'space paused';`),
    js(`const r=await window.spindle.playerPlayDisc(${JSON.stringify(dvd.prot)}); if(r.ok || !/copy-protected/.test(r.error||'')) throw new Error('protected disc not refused: '+JSON.stringify(r)); return 'protected disc → '+r.error.slice(0,110)+'…';`),
    js(`const r=await window.spindle.playerPlayDisc(${JSON.stringify(dvd.clear)}); if(!r.ok || r.mode!=='vobs') throw new Error('clear disc failed: '+JSON.stringify(r)); ${sleep(3000)}
        const t=document.querySelectorAll('.controls .time'); const len=t[1].textContent; if(!/0:1[4-7]/.test(len)) throw new Error('VOB length '+len);
        [...document.querySelectorAll('.controls .seek')][0]; window.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight'})); ${sleep(2500)}
        const now=t[0].textContent; if(!/0:1[0-6]/.test(now)) throw new Error('VOB seek into part 2: '+now);
        return 'clear DVD folder: mode '+r.mode+', length '+len+', after seek '+now;`),
  ];
  fs.writeFileSync(path.join(tmp, "auto.json"), JSON.stringify(steps));
  const electron = path.join(root, "node_modules", ".bin", "electron");
  const env = { ...process.env, HOME: path.join(tmp, "home") };
  fs.mkdirSync(env.HOME, { recursive: true });
  const p = spawn("xvfb-run", ["-a", "-s", "-screen 0 1440x900x24", electron, root, `--user-data=${userData}`, `--automation=${path.join(tmp, "auto.json")}`, "--width=1440", "--height=900", "--player-audio=dummy", "--no-sandbox", "--disable-gpu-sandbox", ...GL_FLAGS], { env, cwd: root });
  let log = "";
  p.stdout.on("data", (d) => (log += d));
  p.stderr.on("data", (d) => (log += d));
  const timer = setTimeout(() => p.kill("SIGKILL"), 120000);
  p.on("close", (code) => {
    clearTimeout(timer);
    console.log(log.split("\n").filter((l) => l.includes("[spindle]")).join("\n"));
    if (code !== 0 || /automation failed/.test(log)) {
      console.error(log.slice(-3000));
      process.exit(1);
    }
    if (process.env.KEEP_SHOT) fs.copyFileSync(shot, process.env.KEEP_SHOT);
    console.log("PLAYER SMOKE OK");
    fs.rmSync(tmp, { recursive: true, force: true });
  });
}
