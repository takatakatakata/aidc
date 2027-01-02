import { execFile } from "node:child_process";

// この Mac のコマンドを、AIDC が待って動かす（Xcode・Unity・Godot・実機など）

export interface RunResult {
  ok: boolean;
  out: string;
  err: string;
}
export type Runner = (
  cmd: string,
  args: string[],
  o?: { timeoutMs?: number; env?: Record<string, string>; input?: string; signal?: AbortSignal },
) => Promise<RunResult>;

export const osRun: Runner = (cmd, args, o = {}) =>
  new Promise((done) => {
    const child = execFile(
      cmd,
      args,
      {
        env: { ...process.env, ...o.env },
        cwd: "/",
        timeout: o.timeoutMs ?? 60_000,
        killSignal: "SIGKILL",
        maxBuffer: 64 * 1024 ** 2,
        signal: o.signal,
      },
      (e, stdout, stderr) =>
        done({ ok: !e, out: String(stdout).trim(), err: String(stderr).trim() || (e ? e.message : "") }),
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(o.input ?? "");
  });

export const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((done) => {
    if (signal?.aborted) return done();
    const end = () => {
      clearTimeout(t);
      signal?.removeEventListener("abort", end);
      done();
    };
    const t = setTimeout(end, ms);
    signal?.addEventListener("abort", end);
  });
export const short = (s: string, n = 2000) => (s.length > n ? `${s.slice(0, n)}…（省略）` : s);
