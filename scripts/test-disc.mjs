// Authors a small, unprotected DVD-Video folder (VIDEO_TS with IFOs) for freemkv tests: ffmpeg + dvdauthor.
import { execFileSync } from "node:child_process";
import * as path from "node:path";
import * as fs from "node:fs";

export function canAuthor() {
  const has = (c) => { try { execFileSync("which", [c], { stdio: "ignore" }); return true; } catch { return false; } };
  return has("dvdauthor") && has("ffmpeg");
}

export function authorTestDisc(dir, name, mainSecs = 40) {
  const ff = (args) => execFileSync("ffmpeg", ["-hide_banner", "-v", "error", "-y", ...args]);
  const mpg = (file, secs, text) => {
    const f = path.join(dir, `${file}.mpg`);
    ff(["-f", "lavfi", "-i", `testsrc2=size=720x480:rate=30000/1001,drawtext=text='${text}':fontsize=48:fontcolor=white:x=40:y=40`,
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-f", "lavfi", "-i", "sine=frequency=660:sample_rate=48000",
      "-t", String(secs), "-map", "0:v", "-map", "1:a", "-map", "2:a", "-target", "ntsc-dvd", "-aspect", "16:9", "-b:v", "3000k", f]);
    return f;
  };
  fs.mkdirSync(dir, { recursive: true });
  const main = mpg(`${name}-main`, mainSecs, name.replace(/_/g, " "));
  const trailer = mpg(`${name}-trailer`, 6, "TRAILER");
  const disc = path.join(dir, name);
  const xml = path.join(dir, `${name}.xml`);
  fs.writeFileSync(xml, `<dvdauthor dest="${disc}"><vmgm />
<titleset><titles><video format="ntsc" aspect="16:9" widescreen="nopanscan"/><audio lang="en"/><audio lang="fr"/>
<pgc><vob file="${main}" chapters="0,0:10,0:20,0:30"/></pgc></titles></titleset>
<titleset><titles><pgc><vob file="${trailer}"/></pgc></titles></titleset></dvdauthor>`);
  execFileSync("dvdauthor", ["-x", xml], { env: { ...process.env, VIDEO_FORMAT: "NTSC" }, stdio: "ignore" });
  fs.rmSync(main); fs.rmSync(trailer);
  return disc;
}
