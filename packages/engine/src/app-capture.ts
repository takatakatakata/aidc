import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import { CACHE_DIR } from "./devenv.ts";
import type { GodotUse } from "./godot.ts";
import { osRun } from "./os-run.ts";
import { asDict, asText, parsePlist } from "./plist.ts";
import { makeSheet } from "./png-sheet.ts";
import { shotFile } from "./shot-file.ts";
import { runSealed, sealPlaces, sealProfile } from "./unity-fence.ts";
import { insideRoot, UnityInputError } from "./unity-run.ts";

// 書き出した Mac 版のゲームと、Godot のプロジェクト（Forward+ など、Web では出ない描き方）を、窓を見せずに動かして
// 画面を写す道具（要件 Q122 (12)、技術検証 M20 t6）。社員のコマンドの中では画面の部品を使えないため、AIDC が
// 自分のサンドボックスで囲んで動かす。通信はすべて断り、書けるのは使い捨ての場所だけ。社員の作業フォルダは読むだけ

export const APP_SHOT_DIR = `${CACHE_DIR}/app-shots`;
/** 1回の時間の上限（秒）。写す時刻はこれより前だけ */
export const CAPTURE_LIMIT_SECONDS = 150;
const MAX_AT = 90;
const MAX_SHOTS = 8;
const MAX_PNG = 40 * 1024 ** 2;

export interface CaptureOptions {
  /** 書き出した .app か、Godot のプロジェクトのフォルダ（実際の場所） */
  app?: string;
  godot?: string;
  /** 写す時刻（起動からの秒） */
  at: number[];
  width: number;
  height: number;
  /** ゲームに渡す引数 */
  args: string[];
}

export interface CaptureResult {
  shots: string[];
  /** 写せた絵の時刻（shots と同じ順） */
  times?: number[];
  /** 2枚以上写せたとき、小さく並べた一覧の絵（v0.121） */
  sheet?: string;
  /** 起動できて、頼んだ枚数を写せたか */
  ok: boolean;
  timedOut: boolean;
  seconds: number;
  notable: string[];
}

/**
 * AIDC が写すのに使う引数（Unity の AidcShot.cs と Godot の台本が読む）。社員の引数で上書きさせない。
 * -aidc で始まるほかの引数（-aidcScene・-aidcBench など、ゲームが自分で決めたもの）は通す（v0.126）
 */
export const RESERVED_ARG = /^-{1,2}(aidc(Shot|At|Size)|aidc-(dir|at)|batchmode|logFile)(=|$)/i;

export function normalizeCaptureInput(root: string, i: Record<string, unknown>): CaptureOptions {
  const app = typeof i.app === "string" && i.app.trim() ? insideRoot(root, i.app.trim(), "app") : undefined;
  const godot = typeof i.godot === "string" && i.godot.trim() ? insideRoot(root, i.godot.trim(), "godot") : undefined;
  if (Boolean(app) === Boolean(godot))
    throw new UnityInputError(
      "app（書き出した Mac 版の .app）か godot（Godot のプロジェクトのフォルダ）のどちらか1つを書いてください",
    );
  if (app && (!app.endsWith(".app") || !existsSync(join(app, "Contents/Info.plist"))))
    throw new UnityInputError("app に、書き出した Mac 版（.app）の場所を書いてください");
  if (godot && !existsSync(join(godot, "project.godot")))
    throw new UnityInputError("godot に、project.godot のあるフォルダを書いてください");
  const at = (Array.isArray(i.at) && i.at.length ? i.at : [3]).map(Number);
  if (at.length > MAX_SHOTS || at.some((n) => !(n >= 0.5 && n <= MAX_AT)))
    throw new UnityInputError(`at は、起動からの秒（0.5〜${MAX_AT}）を ${MAX_SHOTS}個まで書いてください`);
  const size = (v: unknown, d: number) => {
    const n = v === undefined ? d : Number(v);
    if (!Number.isInteger(n) || n < 64 || n > 3840) throw new UnityInputError("width と height は 64〜3840 です");
    return n;
  };
  const args = Array.isArray(i.args) ? i.args.map(String) : [];
  if (args.length > 20 || args.some((a) => a.length > 200 || a.includes("\0") || RESERVED_ARG.test(a)))
    throw new UnityInputError(
      "args は20個まで、1つ200字までです（AIDC が写すのに使う -aidcShot・-aidcAt・-aidcSize・-batchmode・-logFile は使えません。-aidcScene のような自分で決めた引数は使えます）",
    );
  return {
    ...(app && { app }),
    ...(godot && { godot }),
    at: [...at].sort((a, b) => a - b),
    width: size(i.width, 1280),
    height: size(i.height, 720),
    args,
  };
}

/** Godot を写す台本。プロジェクトには何も足さず、使い捨ての場所に置いて -s で渡す */
export const GODOT_SHOT = `extends SceneTree
# AIDC が、プロジェクトの最初の場面を動かして写す
func _initialize() -> void:
	var opt := {}
	for a in OS.get_cmdline_user_args():
		if a.begins_with("--aidc-"):
			opt[a.get_slice("=", 0)] = a.substr(a.find("=") + 1)
	change_scene_to_file(ProjectSettings.get_setting("application/run/main_scene"))
	_run(opt["--aidc-dir"], opt["--aidc-at"].split(","))

func _run(dir: String, times: PackedStringArray) -> void:
	var t0 := Time.get_ticks_msec()
	var n := 0
	for at in times:
		var left := float(at) - (Time.get_ticks_msec() - t0) / 1000.0
		if left > 0:
			await create_timer(left).timeout
		# 窓が見えないと Godot は描くのを休むので、描かせてから写す（SDFGI などは数フレームかけて落ち着く）
		for f in 30:
			RenderingServer.force_draw(false)
		n += 1
		root.get_texture().get_image().save_png(dir.path_join(str(n) + ".png"))
		print("AIDC SHOT OK ", at, "秒 ", RenderingServer.get_current_rendering_method())
	print("AIDC_EXIT 0")
	quit()
`;

async function executable(app: string): Promise<string> {
  const raw = readFileSync(join(app, "Contents/Info.plist"));
  let xml = raw.toString("utf8");
  if (raw.subarray(0, 6).toString() === "bplist")
    xml = (await osRun("/usr/bin/plutil", ["-convert", "xml1", "-o", "-", join(app, "Contents/Info.plist")])).out;
  const name = asText(asDict(parsePlist(xml)).CFBundleExecutable);
  const bin = join(app, "Contents/MacOS", name);
  if (!name || name.includes("/") || !lstatSync(bin, { throwIfNoEntry: false })?.isFile())
    throw new UnityInputError("app の実行ファイルが見つかりません。書き出し直してください");
  return bin;
}

export async function captureApp(
  root: string,
  o: CaptureOptions,
  s: { denyRead: string[]; allowRead: string[]; godot?: GodotUse; signal?: AbortSignal },
): Promise<CaptureResult> {
  const real = realpathSync(root);
  const places = sealPlaces();
  // 使い捨ての場所：写した絵と、ゲームが保存するもの（ホームフォルダに見せかける）
  const work = join(places.macTmp, `aidc-capture-${process.pid}-${Date.now().toString(36)}`);
  const out = join(work, "out");
  const home = join(work, "home");
  for (const d of [out, join(home, "Library/Application Support"), join(home, "Library/Logs")])
    mkdirSync(d, { recursive: true, mode: 0o700 });
  try {
    let cmd: string;
    let args: string[];
    if (o.app) {
      cmd = await executable(o.app);
      args = [
        "-batchmode",
        "-aidcShot",
        out,
        "-aidcAt",
        o.at.join(","),
        "-aidcSize",
        `${o.width}x${o.height}`,
        "-logFile",
        "-",
        ...o.args,
      ];
    } else {
      if (!s.godot) throw new UnityInputError("この Mac では Godot を使えません");
      cmd = s.godot.bin;
      const script = join(work, "aidc-shot.gd");
      writeFileSync(script, GODOT_SHOT);
      // 窓は要るが、画面の外に置いて見せない
      args = [
        "--path",
        o.godot ?? "",
        "-s",
        script,
        "--audio-driver",
        "Dummy",
        "--resolution",
        `${o.width}x${o.height}`,
      ];
      args.push("--position", "-20000,-20000", "--", `--aidc-dir=${out}`, `--aidc-at=${o.at.join(",")}`, ...o.args);
    }
    const r = await runSealed({
      profile: sealProfile({ kind: "player", ...places, write: [work], denyRead: s.denyRead, allowRead: s.allowRead }),
      cmd,
      args,
      cwd: work,
      env: { HOME: home, CFFIXED_USER_HOME: home },
      timeoutMs: CAPTURE_LIMIT_SECONDS * 1000,
      signal: s.signal,
      exitLine: /^AIDC_EXIT (\d+)/,
    });
    const shots: string[] = [];
    const times: number[] = [];
    const pngs: Buffer[] = [];
    const name = basename(o.app ?? o.godot ?? "app", ".app").replace(/[^\p{L}\p{N}_-]+/gu, "-") || "app";
    o.at.forEach((at, i) => {
      // ゲームが置いたものなので、リンクや別のものなら写さない
      const from = join(out, `${i + 1}.png`);
      const st = lstatSync(from, { throwIfNoEntry: false });
      if (!st?.isFile() || st.size > MAX_PNG) return;
      const png = readFileSync(from);
      if (png.subarray(1, 4).toString() !== "PNG") return;
      const { path, rel } = shotFile(real, APP_SHOT_DIR, `${name}-${at}s.png`);
      writeFileSync(path, png);
      shots.push(rel);
      times.push(at);
      pngs.push(png);
    });
    // 一覧の絵：社員が1枚ずつ読まずに済むように（Read した絵は会話に残り、利用枠を使い続ける）
    let sheet: string | undefined;
    const sheetPng = makeSheet(pngs);
    if (sheetPng) {
      const f = shotFile(real, APP_SHOT_DIR, `${name}-sheet-${times[0]}s-${times.at(-1)}s.png`);
      writeFileSync(f.path, sheetPng);
      sheet = f.rel;
    }
    const notable = [
      ...new Set(
        r.lines
          .map((l) => l.trim())
          .filter((l) => /^AIDC |Exception:|^(SCRIPT |USER )?ERROR|^Shader error|missing|NullReference/i.test(l)),
      ),
    ];
    return {
      shots,
      times,
      ...(sheet && { sheet }),
      ok: shots.length === o.at.length,
      timedOut: r.timedOut,
      seconds: r.seconds,
      notable: notable.slice(0, 40).map((l) => l.slice(0, 400)),
    };
  } finally {
    await rm(work, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}

export function captureResultText(root: string, o: CaptureOptions, r: CaptureResult): string {
  const what = relative(realpathSync(root), o.app ?? o.godot ?? "") || "作業フォルダ";
  return [
    r.ok
      ? `${what} を動かして写しました（${r.seconds}秒）。`
      : `${what} を写せませんでした（${r.shots.length}/${o.at.length}枚、${r.timedOut ? "時間切れ" : `${r.seconds}秒`}）。`,
    ...r.shots.map((x) => `- ${x}`),
    ...(r.sheet
      ? [
          `一覧の絵：${r.sheet}（${r.shots.length}枚を左上から右へ、時刻の順：${(r.times ?? []).map((s) => `${s}秒`).join("・")}）`,
          "まず一覧の絵を Read で見て、細かく見たいものだけ元の絵を Read で見てください。Read した絵は会話に残り、そのあとの返事のたびに読み直されて使用量が増えます。",
        ]
      : r.shots.length
        ? ["Read で絵を見て確かめてください。"]
        : []),
    ...(!r.shots.length && o.app
      ? ['Unity の Mac 版は、AIDC の unity の道具（action: "build"）で書き出したものだけを写せます。']
      : []),
    ...(r.notable.length ? ["", ...r.notable] : []),
  ].join("\n");
}
