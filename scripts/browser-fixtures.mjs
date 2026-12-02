// Local test pages for the Browser tab: a same-origin video, a cross-origin video without CORS (tainted),
// and a Clear Key EME page (W3C test key system, our own generated key) standing in for DRM video.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";

const KID = "0123456789abcdef0123456789abcdef";
const KEY = "00112233445566778899aabbccddeeff";

function page(title, body) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
<style>body{font-family:Georgia,serif;background:#f3efe6;color:#222;margin:0;padding:24px 40px}h1{font-size:26px;margin:0 0 6px}p{max-width:820px;line-height:1.5}video{display:block;background:#000;margin:16px 0;border-radius:6px}</style>
</head><body>${body}</body></html>`;
}

export async function startBrowserFixtures() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spindle-web-"));
  const ff = (args) => execFileSync("ffmpeg", ["-hide_banner", "-v", "error", "-y", ...args]);
  ff(["-f", "lavfi", "-i", "mandelbrot=size=480x270:rate=30:maxiter=200:start_scale=0.01:end_scale=0.007:start_x=-0.7435669:start_y=0.1314023,drawtext=text='480p web video':fontsize=26:fontcolor=white:borderw=2:x=16:y=16", "-t", "12", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart", path.join(dir, "plain.mp4")]);
  ff(["-i", path.join(dir, "plain.mp4"), "-c", "copy", "-movflags", "frag_keyframe+empty_moov+default_base_moof", "-encryption_scheme", "cenc-aes-ctr", "-encryption_key", KEY, "-encryption_kid", KID, path.join(dir, "enc.mp4")]);

  const serve = (port0) => new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      const u = new URL(req.url, "http://x");
      const f = path.join(dir, path.normalize(u.pathname).replace(/^([/\\])+/, ""));
      if (!f.startsWith(dir) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end("not found"); return; }
      const type = f.endsWith(".html") ? "text/html; charset=utf-8" : f.endsWith(".mp4") ? "video/mp4" : "application/octet-stream";
      const size = fs.statSync(f).size;
      const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || "");
      if (range) {
        const start = Number(range[1]);
        const end = range[2] ? Number(range[2]) : size - 1;
        res.writeHead(206, { "Content-Type": type, "Content-Range": `bytes ${start}-${end}/${size}`, "Accept-Ranges": "bytes", "Content-Length": end - start + 1 });
        fs.createReadStream(f, { start, end }).pipe(res);
      } else {
        res.writeHead(200, { "Content-Type": type, "Content-Length": size, "Accept-Ranges": "bytes" });
        fs.createReadStream(f).pipe(res);
      }
    });
    s.listen(port0, "127.0.0.1", () => resolve(s));
  });
  const a = await serve(0);
  const b = await serve(0);
  const base = `http://127.0.0.1:${a.address().port}`;
  // Different port = different origin, and no Access-Control-Allow-Origin header.
  const cross = `http://127.0.0.1:${b.address().port}`;

  fs.writeFileSync(path.join(dir, "video.html"), page("Open Lecture: Fractals", `
<h1>Open Lecture: Fractals at 480p</h1><p>A public, non-DRM video served from the same site as this page.</p>
<video id="v" src="plain.mp4" autoplay muted loop playsinline width="960" height="540"></video>
<p>Spindle draws the upscaled picture over this video.</p>`));
  fs.writeFileSync(path.join(dir, "cors.html"), page("Embedded clip", `
<h1>Embedded clip from another site</h1><p>This video is loaded from a different origin that sends no CORS header.</p>
<video id="v" src="${cross}/plain.mp4" autoplay muted loop playsinline width="960" height="540"></video>`));
  fs.writeFileSync(path.join(dir, "drm.html"), page("Members-only stream", `
<h1>Members-only stream</h1><p>This page plays its video through Encrypted Media Extensions (Clear Key test system).</p>
<video id="v" autoplay muted playsinline width="960" height="540"></video>
<p id="state">starting…</p>
<script>
const v = document.getElementById("v"), st = document.getElementById("state");
const hex = (h) => new Uint8Array(h.match(/../g).map((x) => parseInt(x, 16)));
const b64u = (u8) => btoa(String.fromCharCode(...u8)).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
const type = 'video/mp4; codecs="avc1.640015"';
(async () => {
  try {
    const access = await navigator.requestMediaKeySystemAccess("org.w3.clearkey", [{ initDataTypes: ["cenc", "keyids"], videoCapabilities: [{ contentType: type }] }]);
    const mk = await access.createMediaKeys();
    await v.setMediaKeys(mk);
    v.addEventListener("encrypted", async (e) => {
      const s = mk.createSession();
      s.addEventListener("message", async () => {
        const lic = { keys: [{ kty: "oct", kid: b64u(hex("${KID}")), k: b64u(hex("${KEY}")) }], type: "temporary" };
        await s.update(new TextEncoder().encode(JSON.stringify(lic)));
        st.textContent = "licence ok";
      });
      await s.generateRequest(e.initDataType, e.initData);
    });
    const ms = new MediaSource();
    v.src = URL.createObjectURL(ms);
    ms.addEventListener("sourceopen", async () => {
      const sb = ms.addSourceBuffer(type);
      sb.addEventListener("updateend", () => { try { ms.endOfStream(); } catch {} v.play().catch(() => {}); }, { once: true });
      sb.appendBuffer(await (await fetch("enc.mp4")).arrayBuffer());
    });
  } catch (err) { st.textContent = "EME error: " + err; }
})();
</script>`));
  return {
    dir, base, cross,
    close: () => { a.close(); b.close(); fs.rmSync(dir, { recursive: true, force: true }); },
  };
}
