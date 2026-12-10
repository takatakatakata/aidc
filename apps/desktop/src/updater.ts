// アプリの中からの更新（要件定義書 Q011、開発計画の判断記録「アプリの中からの更新」）。
// GitHub のリリースの .dmg を取り込んで確かめ、AIDC の終了を待つ補助の処理（swap.sh）が、
// いまのアプリを退けて新しいアプリを同じ場所に置き、開き直す。Electron に頼らないので単体で試験できる
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { AppInstaller, ReleaseAsset } from "@aidc/service";
import { compareVersions, type UpdateResult } from "@aidc/shared";

const APP_ID = "io.github.takatakatakata.aidc";
const run = promisify(execFile);

/**
 * 入れ替えの補助の処理。引数：終了を待つ pid、入れ替えるアプリ、新しいアプリ、作業場所、新しい版、（開くときの引数…）。
 * 新しい版が「動き出した」の印（started）を付けずに終わったら、元の版に戻して開く。理由は failed に残す。
 * 印がなくても動き続けている間（保存データの移行に時間がかかるなど）は戻さない
 */
export const SWAP_SCRIPT = `#!/bin/sh
pid=$1; target=$2; staged=$3; dir=$4; version=$5
shift 5
open=\${AIDC_UPDATE_OPEN:-/usr/bin/open}
old=$dir/old.app
fail() { printf '%s' "$1" > "$dir/failed"; }
launch() {
  if [ $# -gt 0 ]; then "$open" -n -W "$target" --args "$@" & else "$open" -n -W "$target" & fi
  opener=$!
}
i=0
while kill -0 "$pid" 2>/dev/null; do
  i=$((i+1))
  if [ $i -gt 480 ]; then fail "AIDC の終了に時間がかかったため、更新をやめました"; exit 1; fi
  sleep 0.25
done
if ! mv "$target" "$old" 2>/dev/null; then
  fail "macOS がアプリの入れ替えを許可しませんでした"
  launch "$@"; exit 1
fi
if ! mv "$staged" "$target" 2>/dev/null; then
  fail "新しい版を置けませんでした"
  mv "$old" "$target"; launch "$@"; exit 1
fi
launch "$@"
started() { [ "$(cat "$dir/started" 2>/dev/null)" = "$version" ]; }
i=0
while ! started; do
  if ! kill -0 "$opener" 2>/dev/null; then
    sleep 1
    started && break
    fail "新しい版が起動しなかったため、元の版に戻しました"
    mv "$target" "$dir/failed.app" && mv "$old" "$target"
    rm -rf "$dir/failed.app"
    launch "$@"; exit 1
  fi
  i=$((i+1))
  [ $i -gt 2400 ] && exit 1
  sleep 0.25
done
kill "$opener" 2>/dev/null
rm -rf "$old"
exit 0
`;

interface Pending {
  from: string;
  to: string;
}

export interface MacInstallerOptions {
  /** 実行ファイルの場所（process.execPath） */
  execPath: string;
  dataDir: string;
  appVersion: string;
  /** macOS の版（15.7.9 など） */
  osVersion: string;
  /** 開き直すときに渡す引数 */
  args: string[];
  /** アプリを終了する */
  quit(): void;
}

/** 実行ファイルの場所から、アプリ（.app）の場所を求める */
export function bundleOf(execPath: string): string | undefined {
  return /^(.*\.app)\/Contents\/MacOS\/[^/]+$/.exec(execPath)?.[1];
}

/** 入れ替えられない理由 */
export function blockedReason(bundle: string | undefined, dataDir: string): string | undefined {
  if (!bundle) return "アプリとして起動していないため、入れ替えられません";
  if (bundle.startsWith("/Volumes/") || bundle.includes("/AppTranslocation/"))
    return "AIDC を「アプリケーション」フォルダに入れて開き直すと、ここから更新できます";
  try {
    accessSync(dirname(bundle), constants.W_OK);
    accessSync(bundle, constants.W_OK);
  } catch {
    return "AIDC を置いているフォルダを書き換える権限がありません";
  }
  if (statSync(bundle).dev !== statSync(dataDir).dev) return "AIDC が、データの保存先とは別のディスクにあります";
  return undefined;
}

/** .dmg を取り込み、大きさと照合値が合うことを確かめて保存する */
export async function downloadAsset(asset: ReleaseAsset, to: string, onProgress: (ratio: number) => void) {
  let res: Response;
  try {
    // 応答がないまま待ち続けないよう、全体で30分までにする
    res = await fetch(asset.url, { headers: { "user-agent": "AIDC" }, signal: AbortSignal.timeout(30 * 60_000) });
  } catch {
    throw new Error("ダウンロードできませんでした。インターネットにつながっているか確かめてください");
  }
  if (!res.ok || !res.body) throw new Error(`ダウンロードできませんでした（${res.status}）`);
  const hash = createHash("sha256");
  let size = 0;
  const file = await open(to, "w");
  try {
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > asset.size) break;
      hash.update(chunk);
      await file.writeFile(chunk);
      onProgress(size / asset.size);
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOSPC") throw new Error("ディスクの空きが足りません");
    throw new Error("ダウンロードが途中で切れました。もう一度お試しください");
  } finally {
    await file.close();
  }
  if (size !== asset.size || hash.digest("hex") !== asset.sha256)
    throw new Error("ダウンロードしたファイルが、公開されているものと一致しません。更新をやめました");
}

/** 取り込んだアプリが、AIDC の指定の版で、壊れておらず、この Mac で動くことを確かめる */
async function verifyApp(appPath: string, version: string, osVersion: string) {
  try {
    await run("/usr/bin/codesign", ["--verify", "--deep", "--strict", appPath]);
  } catch {
    throw new Error("ダウンロードしたアプリの署名を確かめられませんでした。更新をやめました");
  }
  const info = async (key: string) =>
    (await run("/usr/bin/plutil", ["-extract", key, "raw", join(appPath, "Contents", "Info.plist")])).stdout.trim();
  if ((await info("CFBundleIdentifier")) !== APP_ID || (await info("CFBundleShortVersionString")) !== version)
    throw new Error("ダウンロードしたアプリが、更新する版と一致しません。更新をやめました");
  const min = await info("LSMinimumSystemVersion").catch(() => "0");
  if (compareVersions(osVersion, min) < 0)
    throw new Error(`新しい版には macOS ${min} 以降が必要です（この Mac は ${osVersion}）`);
}

/** 更新の結果の覚え書き（データ領域の update/） */
class Ledger {
  readonly dir: string;
  constructor(
    dataDir: string,
    private readonly appVersion: string,
  ) {
    this.dir = join(dataDir, "update");
  }
  private path = (name: string) => join(this.dir, name);
  private read<T>(name: string): T | null {
    try {
      return JSON.parse(readFileSync(this.path(name), "utf8")) as T;
    } catch {
      return null;
    }
  }
  /** 入れ替えの直前に記す */
  begin(to: string) {
    for (const f of ["started", "failed", "result.json"]) rmSync(this.path(f), { force: true });
    writeFileSync(this.path("pending.json"), JSON.stringify({ from: this.appVersion, to } satisfies Pending));
  }
  cancel() {
    rmSync(this.path("pending.json"), { force: true });
  }
  /** 使える状態になった。更新の直後なら結果を残し、新しい版なら「動き出した」の印を付ける */
  settle() {
    const p = this.read<Pending>("pending.json");
    if (!p) {
      // 入れ替えずに終わった取り込みの残りを片付ける
      for (const f of ["new.app", "new.dmg", "old.app", "failed.app"])
        rmSync(this.path(f), { recursive: true, force: true });
      return;
    }
    const ok = this.appVersion === p.to;
    let reason: string | undefined;
    if (!ok) {
      try {
        reason = readFileSync(this.path("failed"), "utf8");
      } catch {
        reason = "アプリが入れ替わっていません";
      }
    }
    const result: UpdateResult = { ok, from: p.from, to: p.to, ...(reason ? { reason } : {}) };
    writeFileSync(this.path("result.json"), JSON.stringify(result));
    this.cancel();
    if (ok) writeFileSync(this.path("started"), p.to);
  }
  result = () => this.read<UpdateResult>("result.json");
  clear = () => rmSync(this.path("result.json"), { force: true });
}

export function macInstaller(o: MacInstallerOptions): AppInstaller {
  const bundle = bundleOf(o.execPath);
  const ledger = new Ledger(o.dataDir, o.appVersion);
  const { dir } = ledger;
  const staged = join(dir, "new.app");
  return {
    blocked: () => blockedReason(bundle, o.dataDir),
    async prepare(version, asset, onProgress) {
      mkdirSync(dir, { recursive: true });
      const dmg = join(dir, "new.dmg");
      for (const p of [dmg, staged]) rmSync(p, { recursive: true, force: true });
      const mount = mkdtempSync(join(realpathSync(tmpdir()), "aidc-update-"));
      try {
        await downloadAsset(asset, dmg, onProgress);
        // 中身は照合値で確かめたので、.dmg の検査は省く
        await run("/usr/bin/hdiutil", ["attach", "-nobrowse", "-readonly", "-noverify", "-mountpoint", mount, dmg]);
        try {
          await run("/usr/bin/ditto", [join(mount, "AIDC.app"), staged]);
        } finally {
          await run("/usr/bin/hdiutil", ["detach", mount, "-force", "-quiet"]).catch(() => {});
        }
        await verifyApp(staged, version, o.osVersion);
      } catch (e) {
        rmSync(staged, { recursive: true, force: true });
        throw e;
      } finally {
        rmSync(dmg, { force: true });
        rmSync(mount, { recursive: true, force: true });
      }
    },
    restart(version) {
      const blocked = blockedReason(bundle, o.dataDir);
      if (blocked || !bundle) throw new Error(blocked);
      if (!existsSync(staged)) throw new Error("取り込んだ新しい版が見つかりません。もう一度ダウンロードしてください");
      const script = join(dir, "swap.sh");
      writeFileSync(script, SWAP_SCRIPT);
      rmSync(join(dir, "old.app"), { recursive: true, force: true });
      ledger.begin(version);
      const child = spawn("/bin/sh", [script, String(process.pid), bundle, staged, dir, version, ...o.args], {
        detached: true,
        stdio: "ignore",
        cwd: "/",
      });
      child.on("error", () => ledger.cancel());
      child.unref();
      o.quit();
    },
    started: () => ledger.settle(),
    result: ledger.result,
    clearResult: ledger.clear,
  };
}

/** 試験用（開発の起動と e2e）：取り込みも入れ替えもせず、流れだけをたどる。再起動の代わりに、更新した結果を残す */
export function fakeInstaller(dataDir: string, appVersion: string): AppInstaller {
  let result: UpdateResult | null = null;
  return {
    blocked: () => (existsSync(join(dataDir, "update-blocked")) ? "試験のため入れ替えられません" : undefined),
    async prepare(_version, _asset, onProgress) {
      for (const r of [0.2, 0.6, 1]) {
        await new Promise((ok) => setTimeout(ok, 150));
        onProgress(r);
      }
    },
    restart(version) {
      writeFileSync(join(dataDir, "update-restart.json"), JSON.stringify({ from: appVersion, to: version }));
      result = { ok: false, from: appVersion, to: version, reason: "試験のため入れ替えていません" };
      throw new Error("試験のため入れ替えていません");
    },
    started: () => {},
    result: () => result,
    clearResult: () => {
      result = null;
    },
  };
}
