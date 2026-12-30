import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { blockedReason, bundleOf, downloadAsset, macInstaller, SWAP_SCRIPT } from "../src/updater.ts";

// アプリの中からの更新（要件定義書 Q011）：取り込んだものの確かめと、入れ替え・元に戻す補助の処理。
// 入れ替えは、偽のアプリ（版を書いたフォルダ）と、アプリを開く命令の代わりで確かめる

const dirs: string[] = [];
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), "aidc-updater-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) {
    chmodSync(d, 0o755);
    rmSync(d, { recursive: true, force: true });
  }
});

describe("取り込み", () => {
  const serve = async (body: Buffer, status = 200) => {
    const s = createServer((_q, r) => r.writeHead(status).end(body));
    await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
    return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}/a.dmg`, close: () => s.close() };
  };
  const body = Buffer.from("新しい版の中身");
  const sha256 = createHash("sha256").update(body).digest("hex");

  it("大きさと照合値が合えば保存する", async () => {
    const s = await serve(body);
    const to = join(temp(), "new.dmg");
    const seen: number[] = [];
    await downloadAsset({ url: s.url, size: body.length, sha256 }, to, (r) => seen.push(r));
    s.close();
    expect(readFileSync(to)).toEqual(body);
    expect(seen.at(-1)).toBe(1);
  });

  it("照合値や大きさが違う、見つからない、つながらないときは断る", async () => {
    const to = join(temp(), "new.dmg");
    const s = await serve(body);
    await expect(
      downloadAsset({ url: s.url, size: body.length, sha256: "0".repeat(64) }, to, () => {}),
    ).rejects.toThrow("一致しません");
    await expect(downloadAsset({ url: s.url, size: 3, sha256 }, to, () => {})).rejects.toThrow("一致しません");
    s.close();
    const missing = await serve(body, 404);
    await expect(downloadAsset({ url: missing.url, size: body.length, sha256 }, to, () => {})).rejects.toThrow("404");
    missing.close();
    await expect(
      downloadAsset({ url: "http://127.0.0.1:9/", size: body.length, sha256 }, to, () => {}),
    ).rejects.toThrow("インターネット");
  });
});

describe("入れ替えられる場所か", () => {
  it("アプリの場所を求める", () => {
    expect(bundleOf("/Applications/AIDC.app/Contents/MacOS/AIDC")).toBe("/Applications/AIDC.app");
    expect(bundleOf("/usr/local/bin/node")).toBeUndefined();
  });

  it("開いた .dmg の中や、書き換えられない場所では断る", () => {
    const d = temp();
    const apps = join(d, "Apps");
    mkdirSync(join(apps, "AIDC.app"), { recursive: true });
    expect(blockedReason(join(apps, "AIDC.app"), d)).toBeUndefined();
    expect(blockedReason(undefined, d)).toContain("アプリとして");
    expect(blockedReason("/Volumes/AIDC 0.1.2/AIDC.app", d)).toContain("アプリケーション");
    expect(blockedReason("/private/var/folders/x/AppTranslocation/y/d/AIDC.app", d)).toContain("アプリケーション");
    chmodSync(apps, 0o555);
    expect(blockedReason(join(apps, "AIDC.app"), d)).toContain("権限");
    chmodSync(apps, 0o755);
  });
});

/** 偽のアプリを並べ、入れ替えの補助の処理を動かす。open はアプリを開く命令の代わり（$2 以降が引数） */
async function swap(open: string, opts: { staged?: boolean; args?: string[] } = {}) {
  const d = temp();
  const target = join(d, "Apps folder", "AIDC.app");
  const dir = join(d, "data", "update");
  const staged = join(dir, "new.app");
  mkdirSync(target, { recursive: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(target, "version"), "1");
  if (opts.staged !== false) {
    mkdirSync(staged);
    writeFileSync(join(staged, "version"), "2");
  }
  const script = join(dir, "swap.sh");
  writeFileSync(script, SWAP_SCRIPT);
  const opener = join(d, "open.sh");
  // 引数は -n -W <アプリ> [--args …]
  writeFileSync(
    opener,
    `#!/bin/sh\nshift 2\nv=$(cat "$1/version"); echo "$v $*" >> "${d}/opened"; DIR="${dir}"\n${open}\n`,
  );
  chmodSync(opener, 0o755);
  // すぐ終わるプロセスを、終了を待つアプリに見立てる
  const app = spawn("/bin/sh", ["-c", "sleep 0.5"]);
  const status = await new Promise<number>((ok) =>
    execFile(
      "/bin/sh",
      [script, String(app.pid), target, staged, dir, "0.2.0", ...(opts.args ?? [])],
      { env: { ...process.env, AIDC_UPDATE_OPEN: opener }, timeout: 20_000 },
      (e) => ok(e ? Number(e.code) : 0),
    ),
  );
  const read = (p: string) => (existsSync(p) ? readFileSync(p, "utf8") : undefined);
  return {
    status,
    version: read(join(target, "version")),
    failed: read(join(dir, "failed")),
    opened: (read(join(d, "opened")) ?? "").trim().split("\n"),
    left: readdirSync(dir),
    target,
  };
}

describe("入れ替え", () => {
  it("終了を待って入れ替え、引数を付けて開き直し、動き出したら元の版を消す", async () => {
    const r = await swap(`sleep 0.3; printf 0.2.0 > "$DIR/started"; sleep 2`, { args: ["--user-data-dir=/a b"] });
    expect(r.status).toBe(0);
    expect(r.version).toBe("2");
    expect(r.failed).toBeUndefined();
    expect(r.opened).toEqual([`2 ${r.target} --args --user-data-dir=/a b`]);
    expect(r.left).not.toContain("old.app");
  });

  it("新しいバージョンが動き出さずに終わったら、元のバージョンに戻して開く", async () => {
    const r = await swap("sleep 0.3; exit 1");
    expect(r.status).toBe(1);
    expect(r.version).toBe("1");
    expect(r.failed).toContain("元のバージョンに戻しました");
    expect(r.opened.map((l) => l[0])).toEqual(["2", "1"]);
    expect(r.left).not.toContain("failed.app");
  });

  it("すぐに動き出してすぐ終わった版は、戻さない", async () => {
    const r = await swap(`printf 0.2.0 > "$DIR/started"`);
    expect(r.status).toBe(0);
    expect(r.version).toBe("2");
  });

  it("新しい版を置けなければ、元の版に戻して開く", async () => {
    const r = await swap("sleep 0.1", { staged: false });
    expect(r.status).toBe(1);
    expect(r.version).toBe("1");
    expect(r.failed).toContain("置けませんでした");
    expect(r.opened.map((l) => l[0])).toEqual(["1"]);
  });
});

describe("更新の結果", () => {
  const installer = (dataDir: string, appVersion: string) =>
    macInstaller({
      execPath: "/Applications/AIDC.app/Contents/MacOS/AIDC",
      dataDir,
      appVersion,
      osVersion: "15.0",
      args: [],
      quit: () => {},
    });
  const pending = (failed?: string) => {
    const d = temp();
    mkdirSync(join(d, "update"));
    writeFileSync(join(d, "update", "pending.json"), JSON.stringify({ from: "0.1.0", to: "0.2.0" }));
    if (failed) writeFileSync(join(d, "update", "failed"), failed);
    return d;
  };

  it("新しい版で使える状態になったら、印を付けて結果を残す。閉じるまで残る", () => {
    const d = pending();
    const i = installer(d, "0.2.0");
    expect(existsSync(join(d, "update", "started"))).toBe(false);
    i.started();
    expect(readFileSync(join(d, "update", "started"), "utf8")).toBe("0.2.0");
    expect(i.result()).toEqual({ ok: true, from: "0.1.0", to: "0.2.0" });
    installer(d, "0.2.0").started();
    expect(i.result()?.ok).toBe(true);
    i.clearResult();
    expect(i.result()).toBeNull();
  });

  it("元の版で開き直したら、失敗した理由を残す", () => {
    const d = pending("元のバージョンに戻しました");
    const i = installer(d, "0.1.0");
    i.started();
    expect(i.result()).toEqual({ ok: false, from: "0.1.0", to: "0.2.0", reason: "元のバージョンに戻しました" });
    expect(existsSync(join(d, "update", "started"))).toBe(false);
  });

  it("入れ替えずに終わった取り込みの残りを片付ける", () => {
    const d = temp();
    mkdirSync(join(d, "update", "new.app"), { recursive: true });
    installer(d, "0.1.0").started();
    expect(readdirSync(join(d, "update"))).toEqual([]);
  });
});
