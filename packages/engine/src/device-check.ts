import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { CACHE_DIR } from "./devenv.ts";
import {
  type AppRun,
  checkIosLaunch,
  deviceKey,
  deviceReady,
  type IphoneDevice,
  IphoneError,
  iosApps,
  iphoneBundleId,
  LOCK_HOW,
  XCODE_HOW,
} from "./iphone.ts";
import { addHistory, type Ctx, workspaceDir } from "./ops.ts";
import { trialsOfRun } from "./permission-rules.ts";
import { externalMode } from "./permissions.ts";
import { deviceKeys } from "./queries.ts";
import { shotFile } from "./shot-file.ts";
import { ownTmp } from "./temp.ts";
import { now, OperationError, one, run } from "./util.ts";

// 部署が実機で確かめる（要件 Q128、開発計画 M23、docs/proposals/device-check.md）。
// この Mac につないだ（ケーブルか同じ Wi-Fi）CEO の iPhone・iPad で、プロジェクトのアプリ（AIDC がプロジェクトごとに決めた ID のもの）
// だけを引数付きで起動し、終わるのを待って、アプリの保存領域から記録と写しを持ち帰る。Mac 版の capture_game の実機版。
// - 使ってよい端末は、CEO がプロジェクトごとに選ぶ（UDID から作った印で覚える）。外部送信の制限が「権限に従う」のときだけ
// - 実機を使う作業は、CEO の「iPhone にインストール」と合わせて AIDC 全体で同時に1つ
// - 端末の名前・識別子は、返事・記録・持ち帰った文字のファイルから伏せる

export const DEVICE_DIR = `${CACHE_DIR}/device`;
/** ほかの作業が実機を使っているときに待つ上限（秒） */
export const DEVICE_WAIT_SECONDS = 20 * 60;
/** アプリが終わるのを待つ上限（秒） */
export const DEVICE_RUN_SECONDS = 15 * 60;
/** 1回の確かめの上限（入れる＋待つ＋持ち帰る。秒） */
export const DEVICE_LIMIT_SECONDS = 15 * 60 + DEVICE_RUN_SECONDS + 5 * 60;
const MAX_PULL = 8;
const MAX_FILES = 500;
const MAX_BYTES = 200 * 1024 ** 2;
const TEXT_EXT = new Set([".txt", ".log", ".json", ".csv", ".tsv", ".md", ".xml", ".yaml", ".yml", ".ini", ".cfg"]);

/** 道具の使い方の誤り（社員に直してもらう） */
export class DeviceInputError extends Error {}

export interface DeviceOptions {
  /** 使う端末の機種の名前（例：iPad）。省くと、つながっている許された端末が1台ならそれ */
  device?: string;
  /**
   * 先に入れるもの。部長が set_launch（kind ios）で添えた iPhone アプリだけ（CEO の決定。Q128 (1)）。
   * true なら添えたもの（1つのとき）、文字なら添えたものの場所
   */
  install?: string | true;
  launch: boolean;
  args: string[];
  /** アプリが終わるのを待つ上限（秒） */
  seconds: number;
  /** 持ち帰る場所（アプリの保存領域の中） */
  pull: string[];
}

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export function normalizeDeviceInput(i: Record<string, unknown>): DeviceOptions {
  const device = text(i.device);
  if (device.length > 40) throw new DeviceInputError("device には、機種の名前（例：iPad、iPhone 17）を書いてください");
  const install: string | true | undefined =
    i.install === true ? true : text(i.install).replace(/^\.\//, "").replace(/\/+$/, "") || undefined;
  if (typeof install === "string" && (install.startsWith("/") || install.split("/").includes("..")))
    throw new DeviceInputError("install には、部長が set_launch で添えた iPhone アプリの場所か true を書いてください");
  const args = Array.isArray(i.args) ? i.args.map(String) : [];
  if (args.length > 20 || args.some((a) => a.length > 200 || a.includes("\0")))
    throw new DeviceInputError("args は20個まで、1つ200字までです");
  const seconds = i.seconds === undefined ? 120 : Number(i.seconds);
  if (!Number.isInteger(seconds) || seconds < 5 || seconds > DEVICE_RUN_SECONDS)
    throw new DeviceInputError(`seconds は、5〜${DEVICE_RUN_SECONDS}（秒）の整数で書いてください`);
  const pull = (Array.isArray(i.pull) ? i.pull : []).map((p) =>
    String(p)
      .trim()
      .replace(/^\.?\/+/, "")
      .replace(/\/+$/, ""),
  );
  if (pull.length > MAX_PULL) throw new DeviceInputError(`pull は ${MAX_PULL}か所までです`);
  for (const p of pull) {
    const parts = p.split("/");
    if (
      p.length > 300 ||
      !["Documents", "Library", "tmp"].includes(parts[0] ?? "") ||
      parts.some((x) => !x || x === "." || x === ".." || /[\0\n\r\\]/.test(x))
    )
      throw new DeviceInputError(
        "pull には、アプリの保存領域の中の場所（Documents・Library・tmp から始める。例：Documents/AidcLogs）を書いてください",
      );
  }
  const launch = i.launch !== false;
  if (!launch && !pull.length && !install)
    throw new DeviceInputError("install・launch・pull のどれかを書いてください（launch: false なら pull が要ります）");
  return {
    ...(device && { device }),
    ...(install && { install }),
    launch,
    args,
    seconds,
    pull: [...new Set(pull)],
  };
}

const norm = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
const label = (d: IphoneDevice) => `${d.model}（iOS ${d.os}${d.connected ? "" : "、つながっていません"}）`;

/** つないだことのある端末と、プロジェクトで許された端末の印から、使う1台を選ぶ。選べなければ理由 */
export function pickDevice(devices: IphoneDevice[], allowed: string[], name?: string): IphoneDevice {
  const ok = devices.filter((d) => allowed.includes(deviceKey(d.udid)));
  if (!ok.length)
    throw new DeviceInputError(
      "このプロジェクトで使ってよい端末が、この Mac につながっていません。部長に伝えてください（部長は CEO に、端末をつなぐよう頼みます）",
    );
  let c = ok;
  if (name) {
    const n = norm(name);
    const exact = ok.filter((d) => norm(d.model) === n);
    c = exact.length ? exact : ok.filter((d) => norm(d.model).includes(n));
    if (!c.length)
      throw new DeviceInputError(`device「${name}」に合う端末がありません。使える端末：${ok.map(label).join("、")}`);
  }
  const live = c.filter((d) => d.connected);
  if (live.length === 1 && live[0]) return live[0];
  if (!live.length && c.length === 1 && c[0]) return c[0];
  throw new DeviceInputError(
    `使える端末が${c.length}台あります。device に機種の名前を書いて選んでください：${c.map(label).join("、")}`,
  );
}

/** アプリの出力から、返事に入れる行（AIDC が始めた行、例外・エラー） */
export function notableLines(out: string): string[] {
  return [
    ...new Set(
      out
        .split("\n")
        .map((l) => l.trim())
        .filter((l) =>
          /^AIDC |Exception|^(ERROR|Error)\b|error CS\d|NullReference|Assertion failed|Crash|Terminating app/i.test(l),
        ),
    ),
  ]
    .slice(0, 40)
    .map((l) => l.slice(0, 400));
}

/** 起動できなかったときの、社員に返す言葉 */
export function launchProblem(log: string): string {
  if (/locked|passcode/i.test(log))
    return `端末がロックされていて起動できませんでした。社員はロックを外せないため、部長に伝えてください（部長は CEO に頼みます）。CEO への頼み方：${LOCK_HOW}`;
  if (
    /not installed|no application|unknown (application|bundle)|could not (find|locate)|application .*not found/i.test(
      log,
    )
  )
    return "アプリが端末に入っていないようです。install で入れてから起動してください";
  if (/developer mode/i.test(log)) return XCODE_HOW.devMode;
  if (/unavailable|not connected|disconnected|could not be found|timed out/i.test(log))
    return "端末とつながりませんでした。部長に伝えてください（部長は CEO に、端末をケーブルか同じ Wi-Fi でつなぎ、ロックを外すよう頼みます）";
  return "アプリを起動できませんでした";
}

interface Budget {
  files: number;
  bytes: number;
}

/** 持ち帰ったもの（Mac の一時フォルダ）を確かめて、作業フォルダの置き場 out の中の rel に写す */
export function placePulled(
  from: string,
  out: string,
  rel: string,
  mask: (t: string) => string,
  budget: Budget,
): { files: { path: string; bytes: number }[]; skipped: string[] } {
  const files: { path: string; bytes: number }[] = [];
  const skipped: string[] = [];
  // 置き場の中の場所を1段ずつ作る（途中にリンクがあれば作らない）
  const dirFor = (r: string) => {
    let at = out;
    for (const part of r.split("/").filter(Boolean)) {
      at = join(at, part);
      const st = lstatSync(at, { throwIfNoEntry: false });
      if (!st) mkdirSync(at);
      else if (!st.isDirectory() || st.isSymbolicLink())
        throw new IphoneError("持ち帰ったものの置き場を作れませんでした");
    }
    return at;
  };
  const put = (src: string, r: string) => {
    const st = lstatSync(src);
    if (st.isSymbolicLink() || (!st.isFile() && !st.isDirectory())) {
      skipped.push(`${r}（リンクかふつうでないファイル）`);
      return;
    }
    if (st.isDirectory()) {
      for (const name of readdirSync(src).sort()) put(join(src, name), `${r}/${name}`);
      return;
    }
    if (budget.files + 1 > MAX_FILES || budget.bytes + st.size > MAX_BYTES) {
      skipped.push(`${r}（${MAX_FILES}ファイル・${MAX_BYTES / 1024 ** 2}MB を超えるため）`);
      return;
    }
    let buf = readFileSync(src);
    const dot = r.lastIndexOf(".");
    if (dot > r.lastIndexOf("/") && TEXT_EXT.has(r.slice(dot).toLowerCase()) && !buf.subarray(0, 8192).includes(0))
      buf = Buffer.from(mask(buf.toString("utf8")));
    const at = join(dirFor(dirname(r)), basename(r));
    writeFileSync(at, buf, { flag: "wx" });
    budget.files += 1;
    budget.bytes += buf.length;
    files.push({ path: r, bytes: buf.length });
  };
  put(from, rel);
  return { files, skipped };
}

const size = (n: number) =>
  n >= 1024 ** 2 ? `${(n / 1024 ** 2).toFixed(1)}MB` : n >= 1024 ? `${Math.round(n / 1024)}KB` : `${n}B`;

/** そのプロジェクトで部署が使ってよい端末の印（Q128） */
export function projectDevices(db: Ctx["db"], projectId: string): string[] {
  return deviceKeys(one<{ devices: string }>(db, "SELECT devices FROM projects WHERE id = ?", projectId)?.devices);
}

/** その回のプロジェクトで、部署に「実機で確かめる」を渡すか（Q128 (2)） */
export function deviceCheckAllowed(ctx: Ctx, runId: string): boolean {
  if (!ctx.iphone || externalMode(ctx.db) !== "all") return false;
  // 標準のコマンドで試しているプロジェクトには渡さない（Q137）
  if (trialsOfRun(ctx.db, runId).includes("device")) return false;
  const p = one<{ project_id: string }>(ctx.db, "SELECT project_id FROM project_runs WHERE id = ?", runId);
  return Boolean(p && projectDevices(ctx.db, p.project_id).length);
}

/**
 * プロジェクトで使ってよい端末を変える（Q128 (2)）。PC でだけ行う（CEO の決定）。その確かめは呼ぶ側（API）で行う。
 * 返すのは、足した端末があるか
 */
export function setProjectDevices(ctx: Ctx, projectId: string, keys: unknown): { added: boolean } {
  if (!Array.isArray(keys) || keys.some((k) => typeof k !== "string" || !/^[0-9a-f]{12}$/.test(k)))
    throw new OperationError("端末を選んでください");
  const p = one<{ devices: string; title: string }>(
    ctx.db,
    "SELECT devices, title FROM projects WHERE id = ? AND deleted_at IS NULL",
    projectId,
  );
  if (!p) throw new OperationError("プロジェクトが見つかりません", 404);
  const before = deviceKeys(p.devices);
  const next = [...new Set(keys as string[])];
  const added = next.some((k) => !before.includes(k));
  if (!added && next.length === before.length) return { added };
  run(ctx.db, "UPDATE projects SET devices = ?, updated_at = ? WHERE id = ?", JSON.stringify(next), now(), projectId);
  addHistory(ctx, {
    kind: "project_devices",
    summary: next.length
      ? `「${p.title}」で、部署が実機で確認するときに使ってよい端末を${next.length}台にした`
      : `「${p.title}」で、部署が実機を使わないようにした`,
    projectId,
    device: ctx.device ?? null,
  });
  ctx.bus.emit({ topic: "projects", projectId });
  return { added };
}

export interface DeviceCheckResult {
  text: string;
  isError?: boolean;
}

/** 実機で確かめる（AIDC の道具 check_on_device の中身） */
export async function checkOnDevice(
  ctx: Ctx,
  who: { employeeId: string; runId: string; taskId?: string; signal?: AbortSignal },
  root: string,
  o: DeviceOptions,
): Promise<DeviceCheckResult> {
  const iphone = ctx.iphone;
  if (!iphone) return { text: "この AIDC では実機を使えません", isError: true };
  if (externalMode(ctx.db) !== "all")
    return {
      text: "外部送信の制限が「権限に従う」でないため、実機を使えません（実機のアプリは通信を止められないため）。部長に伝えてください",
      isError: true,
    };
  const pr = one<{ project_id: string; title: string }>(
    ctx.db,
    "SELECT r.project_id, p.title FROM project_runs r JOIN projects p ON p.id = r.project_id WHERE r.id = ?",
    who.runId,
  );
  if (!pr) return { text: "プロジェクトが見つかりません", isError: true };
  const allowed = projectDevices(ctx.db, pr.project_id);
  if (!allowed.length)
    return { text: "CEO がこのプロジェクトで実機を使うことを許していません。部長に伝えてください", isError: true };
  // 入れるものは、待つ前に確かめる（誤りなら順番を取らない）。入れられるのは、部長が set_launch（kind ios）で添えた
  // iPhone アプリだけ（CEO の決定。Q128 (1)）。社員が作業している場所にあればそれを、なければ回の作業場所のものを入れる
  let source: Awaited<ReturnType<typeof checkIosLaunch>> | undefined;
  let installed: string | undefined;
  if (o.install) {
    const { r, apps } = iosApps(ctx, pr.project_id);
    const folders = apps.map((a) => a.folder.replace(/^\.\//, "").replace(/\/+$/, ""));
    if (!r || !folders.length)
      return {
        text: "部長が set_launch（kind ios）で iPhone アプリを添えていないため、入れられません。部長に、Xcode のプロジェクトの場所を set_launch で添えるよう頼んでください",
        isError: true,
      };
    const folder =
      o.install === true ? (folders.length === 1 ? folders[0] : undefined) : folders.find((f) => f === o.install);
    if (!folder)
      return {
        text: `install には、部長が set_launch で添えた iPhone アプリの場所を書いてください：${folders.join("、")}`,
        isError: true,
      };
    installed = folder;
    const here = existsSync(join(root, folder)) ? root : workspaceDir(ctx, r.id);
    try {
      source = await checkIosLaunch(realpathSync(here), folder);
    } catch (e) {
      if (e instanceof IphoneError) return { text: `install：${e.message}`, isError: true };
      throw e;
    }
  }
  const signal = AbortSignal.any([
    ...(who.signal ? [who.signal] : []),
    AbortSignal.timeout((DEVICE_WAIT_SECONDS + DEVICE_LIMIT_SECONDS) * 1000),
  ]);
  const release = await iphone
    .acquire({ projectId: pr.project_id, title: pr.title }, DEVICE_WAIT_SECONDS * 1000, signal)
    .catch((e: unknown) => {
      if (e instanceof IphoneError) return e;
      throw e;
    });
  if (release instanceof IphoneError) return { text: release.message, isError: true };
  const tool = iphone.tool;
  const bundleId = iphoneBundleId(pr.project_id);
  let device: IphoneDevice;
  const lines: string[] = [];
  const done: string[] = [];
  let failed = false;
  let pulledFiles = 0;
  let appRun: AppRun | undefined;
  let bytes: number | undefined;
  try {
    const facts = await iphone.facts(true);
    try {
      device = pickDevice(facts.devices, allowed, o.device);
    } catch (e) {
      if (e instanceof DeviceInputError) return { text: e.message, isError: true };
      throw e;
    }
    if (!deviceReady(device)) {
      const how = device.tooOld
        ? XCODE_HOW.old
        : !device.paired
          ? XCODE_HOW.pair
          : !device.developerMode
            ? XCODE_HOW.devMode
            : XCODE_HOW.connect;
      return {
        text: `${device.model} を使えません：${how}。部長に伝えてください（部長は CEO に頼みます）`,
        isError: true,
      };
    }
    lines.push(`実機（${device.model}・iOS ${device.os}）で確認しました。`);
    // 入れる（Q122 (9) と同じ方法）
    if (source) {
      const plan = await iphone.setup(false, deviceKey(device.udid));
      if (!plan.use)
        return {
          text: `入れる準備ができていません：${plan.view.missing[0] ?? "署名の準備"}。部長に伝えてください（部長は CEO に頼みます）`,
          isError: true,
        };
      try {
        bytes = (await iphone.installApp(plan.use, source, bundleId, signal)).bytes;
        lines.push(`- 入れました：${installed}（${size(bytes)}）`);
        done.push("入れた");
      } catch (e) {
        if (!(e instanceof IphoneError)) throw e;
        const why = /locked|passcode/i.test(`${e.message}${e.log}`) ? launchProblem("locked") : e.message;
        return {
          text: [`入れられませんでした：${why}`, ...(e.log ? ["", e.log.slice(-1500)] : [])].join("\n"),
          isError: true,
        };
      }
    }
    // 置き場（作業フォルダの .aidc-cache/device/<時刻>-<機種>/）
    const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
    const slug = device.model.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "device";
    const name = `${stamp}-${slug}`;
    let outDir: string | undefined;
    const outPath = () => {
      if (!outDir) outDir = dirname(shotFile(root, `${DEVICE_DIR}/${name}`, "console.txt").path);
      return outDir;
    };
    // 起動して待つ
    if (o.launch) {
      const ran = await tool.runApp(bundleId, device, { args: o.args, seconds: o.seconds, signal });
      // 道具の側でも伏せているが、記録に残す前にもう一度伏せる
      appRun = { ...ran, output: tool.mask(ran.output), ...(ran.log && { log: tool.mask(ran.log) }) };
      const shown = o.args.length ? `引数 ${o.args.join(" ")}` : "引数なし";
      if (!appRun.launched) {
        failed = true;
        lines.push(`- 起動できませんでした（${shown}）：${launchProblem(appRun.log ?? "")}`);
        if (appRun.log) lines.push("", appRun.log.slice(-1500), "");
      } else {
        lines.push(
          `- 起動しました（${shown}）。${
            appRun.exited
              ? `アプリが自分で終わりました（${appRun.seconds}秒）`
              : who.signal?.aborted
                ? `作業の中止で止めました（${appRun.seconds}秒）`
                : `${o.seconds}秒の上限で止めました（自分で終わるように作るか、seconds を延ばしてください）`
          }`,
        );
        done.push(appRun.exited ? `起動して${appRun.seconds}秒で終わった` : `起動して${appRun.seconds}秒で止めた`);
        if (appRun.output.trim()) {
          writeFileSync(join(outPath(), "console.txt"), appRun.output);
          lines.push(`- アプリの出力：${DEVICE_DIR}/${name}/console.txt`);
        }
      }
    }
    // 持ち帰る（起動できなかったときも、前の記録を読めるように持ち帰る）
    if (o.pull.length && !signal.aborted) {
      const work = await ownTmp("aidc-device-pull-");
      const budget: Budget = { files: 0, bytes: 0 };
      const got: string[] = [];
      const skipped: string[] = [];
      const missed: string[] = [];
      try {
        for (const [i, src] of o.pull.entries()) {
          const recv = join(work, String(i));
          await mkdir(recv);
          try {
            await tool.pull(bundleId, device, src, recv, signal);
          } catch (e) {
            if (!(e instanceof IphoneError)) throw e;
            missed.push(src);
            continue;
          }
          // devicectl は送り先のフォルダの中に、持ち帰ったものの名前で置く（中身だけを置いたときも受ける）
          const inside = readdirSync(recv);
          const base = inside.length === 1 && inside[0] === basename(src) ? join(recv, inside[0]) : recv;
          const r = placePulled(base, outPath(), src, tool.mask.bind(tool), budget);
          for (const f of r.files) got.push(`  - ${DEVICE_DIR}/${name}/${f.path}（${size(f.bytes)}）`);
          skipped.push(...r.skipped);
        }
      } finally {
        await rm(work, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
      }
      pulledFiles = got.length;
      if (got.length) lines.push(`- 持ち帰ったもの（${got.length}ファイル）：`, ...got);
      if (skipped.length) lines.push(`- 持ち帰らなかったもの：${skipped.slice(0, 20).join("、")}`);
      if (missed.length) {
        lines.push(`- 持ち帰れませんでした（ない場所か、端末とつながっていません）：${missed.join("、")}`);
        if (!got.length) failed = true;
      }
      if (got.length) done.push(`${got.length}ファイルを持ち帰った`);
    }
    if (outDir)
      lines.push(
        "Read で読んでください（画像も見られます）。持ち帰ったものは作業フォルダの一時ファイルの置き場にあり、git には入りません。報告で根拠に挙げるものだけを成果に写します。",
      );
    const notable = appRun ? notableLines(appRun.output) : [];
    if (notable.length) lines.push("", "アプリの出力（AIDC の行と、例外・エラー）：", ...notable);
    addHistory(ctx, {
      kind: "tool:check_on_device",
      summary: `実機（${device.model}）で確認した：${done.join("・") || "何もできなかった"}`,
      actorId: who.employeeId,
      runId: who.runId,
      taskId: who.taskId,
      data: {
        model: device.model,
        os: device.os,
        ...(installed && { install: installed, bytes }),
        ...(o.launch && { args: o.args, seconds: appRun?.seconds, exited: appRun?.exited ?? false }),
        ...(o.pull.length && { pull: o.pull, files: pulledFiles }),
      },
    });
    return { text: lines.join("\n"), ...(failed && { isError: true }) };
  } finally {
    release();
  }
}

/** 試験用：置き場の中の、持ち帰ったファイルの一覧（作業フォルダから見た場所） */
export function pulledUnder(root: string): string[] {
  const base = join(realpathSync(root), DEVICE_DIR);
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const at = join(d, e.name);
      if (e.isDirectory()) walk(at);
      else out.push(relative(realpathSync(root), at));
    }
  };
  try {
    walk(base);
  } catch {
    // まだない
  }
  return out.sort();
}
