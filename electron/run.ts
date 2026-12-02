import { spawn, execFile, type ChildProcess } from "node:child_process";

export interface RunHandle {
  child: ChildProcess;
  done: Promise<{ code: number | null; cancelled: boolean }>;
  cancel: () => void;
}

/** Split a stream into lines on \n or \r (HandBrake uses \r for progress). */
export function lineSplitter(onLine: (line: string) => void) {
  let buf = "";
  return {
    push(chunk: string) {
      buf += chunk;
      const parts = buf.split(/\r\n|\n|\r/);
      buf = parts.pop() ?? "";
      for (const p of parts) if (p) onLine(p);
    },
    flush() {
      if (buf) onLine(buf);
      buf = "";
    },
  };
}

export function killTree(child: ChildProcess) {
  if (!child.pid) return;
  if (process.platform === "win32") {
    execFile("taskkill", ["/pid", String(child.pid), "/T", "/F"], () => undefined);
  } else {
    try {
      process.kill(-child.pid, "SIGTERM"); // whole process group
    } catch {
      try {
        child.kill("SIGTERM");
      } catch {
        /* already gone */
      }
    }
  }
}

/** Run a program, streaming stdout/stderr lines. Never uses a shell. */
export function runStreaming(
  exe: string,
  args: string[],
  onLine: (line: string, stream: "out" | "err") => void,
): RunHandle {
  const child = spawn(exe, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
  let cancelled = false;
  const out = lineSplitter((l) => onLine(l, "out"));
  const err = lineSplitter((l) => onLine(l, "err"));
  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  child.stdout?.on("data", (d: string) => out.push(d));
  child.stderr?.on("data", (d: string) => err.push(d));
  const done = new Promise<{ code: number | null; cancelled: boolean }>((resolve) => {
    child.on("error", (e) => {
      onLine(`Could not start ${exe}: ${e.message}`, "err");
      resolve({ code: -1, cancelled });
    });
    child.on("close", (code) => {
      out.flush();
      err.flush();
      resolve({ code, cancelled });
    });
  });
  return {
    child,
    done,
    cancel: () => {
      cancelled = true;
      killTree(child);
    },
  };
}

/** Run a program to completion and collect its output (with a timeout). */
export function runCollect(exe: string, args: string[], timeoutMs = 20000): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(exe, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, encoding: "utf8" }, (error, stdout, stderr) => {
      const code = error ? ((error as NodeJS.ErrnoException & { code?: number | string }).code as number | string | undefined) : 0;
      resolve({ code: typeof code === "number" ? code : error ? -1 : 0, stdout: stdout || "", stderr: stderr || "" });
    });
  });
}
