import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { homedir, userInfo } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { shotFile } from "./browser.ts";
import { CACHE_DIR } from "./devenv.ts";
import { osRun, sleep } from "./ios-sim.ts";
import { copyTree } from "./tryout.ts";
import { bundledPackage, isUnityProject, type UnityUse } from "./unity.ts";
import { runSealed, type SealedResult, sealPlaces, sealProfile } from "./unity-fence.ts";
import {
  GITIGNORE,
  meta,
  NEW_MODULES,
  NEW_PACKAGES,
  SETUP_CS,
  SETUP_FILE,
  TOOL_FILES,
  TOOL_METAS,
} from "./unity-files.ts";

// Unity を動かす道具（要件 Q122 (11)、技術検証 M20 t2・t3・t5・t7）。社員のコマンドの中では Unity が動かないため、
// AIDC が自分のサンドボックス（unity-fence.ts）で囲んで、社員の代わりに画面なしで動かす。
// - 同時に動かすのは1つ（メモリのため）。ほかの社員が使っていれば順番を待つ
// - ライセンスの部品は、囲いの中の Unity には起動させない（社員の C# がライセンスのファイルを読めてしまうため）。
//   Unity Hub が開いていればそこにつながり、なければ AIDC が囲いの外で動かして、使い終わったら止める
// - 書けるのは、そのプロジェクトのフォルダと Unity の一時ファイルだけ。外へは通信しない

/** 1回の時間の上限と、順番を待つ時間の上限（秒） */
export const UNITY_LIMIT_SECONDS = 20 * 60;
export const UNITY_WAIT_SECONDS = 10 * 60;
/** Mac の空きがこれより少なければ動かさない（途中で足りなくなると、プロジェクトの中間のファイルが壊れる） */
const MIN_FREE = 5 * 1024 ** 3;
/** 記録を置く場所（作業フォルダの中。git には入らない） */
export const UNITY_LOG_DIR = `${CACHE_DIR}/unity`;

/** 道具の使い方の誤りなど、社員に直してもらうためのエラー */
export class UnityInputError extends Error {}

export const UNITY_ACTIONS = ["create", "run", "import", "check", "build"] as const;
export type UnityAction = (typeof UNITY_ACTIONS)[number];

export interface UnityOptions {
  action: UnityAction;
  /** プロジェクトのフォルダ（作業フォルダからの相対。"" は作業フォルダそのもの） */
  project: string;
  method?: string;
  package?: string;
  target: "mac" | "ios";
  graphics: boolean;
}

/** 社員ごとに決まる、囲いの範囲 */
export interface UnityScope {
  /** 作業フォルダ（写しで進むステップなら、その写し） */
  root: string;
  /** 写しのもと（専用フォルダ）。取り込み済みの中間のファイル（Library）を写して、初めの取り込みを省く */
  main?: string;
  /** 書いてよい場所の外（絶対パス） */
  denyWrite: string[];
  denyRead: string[];
  allowRead: string[];
}

export interface UnityResult extends SealedResult {
  /** 社員に返す行（コンパイルの誤り・例外・AIDC で始まる行） */
  notable: string[];
  /** 記録の全文の場所（作業フォルダからの相対） */
  log: string;
  /** よくある止まり方の説明 */
  hint?: string;
  /** 書き出したものの場所（作業フォルダからの相対） */
  output?: string;
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** 作業フォルダの中の場所に直す（外を指すもの・リンクで外に出るものは断る）。なければ、ある所までを確かめる */
export function insideRoot(root: string, given: string, what: string): string {
  const real = realpathSync(root);
  const rel = given.replace(/^\.\//, "").replace(/\/+$/, "");
  if (rel.startsWith("/") || rel.split("/").some((x) => x === "..") || /["\\\n\r]/.test(rel))
    throw new UnityInputError(`${what} には、作業フォルダの中の場所を書いてください`);
  const parts = rel === "" || rel === "." ? [] : rel.split("/");
  if (parts.some((p) => p === ".git" || p === ".aidc")) throw new UnityInputError(`${what} に ${given} は使えません`);
  let at = real;
  for (const p of parts) {
    at = join(at, p);
    const st = lstatSync(at, { throwIfNoEntry: false });
    if (!st) break;
    if (st.isSymbolicLink()) throw new UnityInputError(`${what} の途中にリンクがあります：${given}`);
  }
  return join(real, ...parts);
}

/** 道具の入力を確かめて、形をそろえる */
export function normalizeUnityInput(root: string, i: Record<string, unknown>): UnityOptions {
  const action = str(i.action) as UnityAction;
  if (!UNITY_ACTIONS.includes(action)) throw new UnityInputError(`action は ${UNITY_ACTIONS.join("・")} のどれかです`);
  const dir = insideRoot(root, str(i.project) || ".", "project");
  const project = relative(realpathSync(root), dir);
  const target = str(i.target) || "mac";
  if (target !== "mac" && target !== "ios") throw new UnityInputError("target は mac か ios です");
  const method = str(i.method);
  if (method && !/^[A-Za-z_]\w*(\.[A-Za-z_]\w*)+$/.test(method))
    throw new UnityInputError(
      "method は「クラス.メソッド」の形で書いてください（例：BuildScene.Run。静的で、引数のないメソッド）",
    );
  if (action === "create") {
    if (isUnityProject(dir))
      throw new UnityInputError(`${project || "作業フォルダ"} には、もう Unity のプロジェクトがあります`);
    if (existsSync(join(dir, "Assets")))
      throw new UnityInputError(`${project || "作業フォルダ"} に Assets がすでにあります`);
  } else if (!isUnityProject(dir))
    throw new UnityInputError(
      `${project || "作業フォルダ"} は Unity のプロジェクトではありません（ProjectSettings/ProjectVersion.txt がない）。project に場所を書くか、action: "create" で作ってください`,
    );
  const o: UnityOptions = { action, project, target, graphics: i.graphics === true, ...(method && { method }) };
  if (action === "import") {
    const file = insideRoot(root, str(i.package), "package");
    if (!file.endsWith(".unitypackage") || !lstatSync(file, { throwIfNoEntry: false })?.isFile())
      throw new UnityInputError("package に、作業フォルダの中の .unitypackage の場所を書いてください");
    o.package = file;
  }
  return o;
}

/** 記録から、社員に返す行を選ぶ */
export function notableLines(lines: string[]): string[] {
  const out = new Set<string>();
  for (const raw of lines) {
    const l = raw.trim();
    // ライセンスのやりとりの行は渡さない（社員の C# が書いた AIDC の行は別）
    if (
      (/licens|entitle/i.test(l) && !/^AIDC\b/.test(l)) ||
      /^Importing|\bkb\t|^Rebuilding Library|\(at \.\/Library\//.test(l)
    )
      continue;
    if (
      /error (CS|BC)\d+|^AIDC\b|\w*Exception:|rror building|BuildFailed|^Error\b|^Shader error|Failed to (load|import|resolve)|Parser Failure|Unable to parse|could not be found|Scripts have compiler errors/.test(
        l,
      )
    )
      out.add(l.slice(0, 400));
  }
  // AIDC の行（結果）は必ず残し、誤りは頭から
  const all = [...out];
  const mine = all.filter((l) => /^AIDC\b/.test(l) && !l.startsWith("AIDC_EXIT"));
  return [...all.filter((l) => !/^AIDC\b/.test(l)).slice(0, 40), ...mine.slice(-80)];
}

const LICENSE_NG =
  /No valid Unity Editor license|com\.unity\.editor\.headless.*not found|License (is )?not (active|found)/i;

/** よくある止まり方を言葉にする */
export function unityHint(lines: string[], r: { code: number | null; timedOut: boolean }): string | undefined {
  const text = lines.join("\n");
  if (
    /another Unity instance is running with this project open|Multiple Unity instances cannot open the same project/i.test(
      text,
    )
  )
    return "このプロジェクトを、ほかの Unity（CEO が開いているものなど）が開いています。閉じるまで動かせません。report_blocker で部長に知らせてください。";
  if (r.code !== 0 && !r.timedOut && LICENSE_NG.test(text))
    return "Unity のライセンスを確かめられませんでした。CEO が Unity Hub を開いてログインし、ライセンスを有効にする必要があります。report_blocker で部長に知らせてください。";
  if (r.code !== 0 && /An error occurred while resolving packages/.test(text)) {
    const names = [...new Set([...text.matchAll(/^\s+([a-z0-9-]+(?:\.[a-z0-9_-]+)+): /gm)].map((m) => m[1]))];
    return `Packages/manifest.json に、入れられない部品があります${names.length ? `（${names.join("、")}）` : ""}。Unity は外へ通信できないため、使えるのは Unity に同梱されたものだけです。その行を外し、使っている所を同梱のもので置き換えてください。`;
  }
  if (r.timedOut) return `時間の上限（${UNITY_LIMIT_SECONDS / 60}分）で止めました。処理を分けてください。`;
  return undefined;
}

// ── ライセンスの部品 ─────────────────────────────

/** その名前のソケットで、部品が待ち受けているか */
const listening = (path: string) =>
  new Promise<boolean>((done) => {
    if (!existsSync(path)) return done(false);
    const s = connect(path);
    const end = (v: boolean) => {
      s.destroy();
      done(v);
    };
    s.once("connect", () => end(true));
    s.once("error", () => end(false));
    setTimeout(() => end(false), 2_000).unref();
  });

const socketFile = (version = "") => `/tmp/Unity-LicenseClient-${userInfo().username}${version && `-${version}`}.sock`;

/**
 * AIDC が動かすライセンスの部品。Unity Hub が閉じているときだけ動かし、使い終わったら止める。
 * Unity は、まず Hub の部品（版の付かない名前）を探し、なければ版の付いた名前につなぐ。AIDC は版の付いた名前で待たせるので、
 * あとから CEO が Unity Hub を開いてもぶつからない
 */
export class LicensingClient {
  private child?: ChildProcess;
  /** hub：Unity Hub の部品を使うか（閉じた状態の試験では false） */
  constructor(private readonly hub = true) {}

  /** 部品が待ち受けるようにし、Unity につながせる名前の版（Unity Hub の部品なら ""）を返す */
  async start(use: UnityUse): Promise<string> {
    if (this.hub && (await listening(socketFile()))) return "";
    // 例：Unity.Licensing.Client 1.19.0+4cc3dda
    const v = /\b(\d+\.\d+\.\d+)\b/.exec((await osRun(use.licensing, ["--version"], { timeoutMs: 20_000 })).out)?.[1];
    if (!v || (await listening(socketFile(v)))) return v ?? "";
    // つなぐ相手がいなくなると自分で終わるため、終わらせずに待たせ、AIDC が止める
    const child = spawn(use.licensing, ["--namedPipe", basename(socketFile(v), ".sock"), "--disable-auto-shutdown"], {
      cwd: "/",
      stdio: "ignore",
      env: { PATH: "/usr/bin:/bin", HOME: homedir(), USER: userInfo().username, LANG: "en_US.UTF-8" },
    });
    this.child = child;
    child.on("error", () => {});
    for (let i = 0; i < 60 && child.exitCode === null; i++) {
      if (await listening(socketFile(v))) break;
      await sleep(250);
    }
    return v;
  }

  stop() {
    this.child?.kill("SIGTERM");
    this.child = undefined;
  }
}

// ── 動かす ─────────────────────────────

/** Unity が作る中間のフォルダ。書いてよい場所の外でも書かせる（成果ではないため） */
const GENERATED = ["Library", "Temp", "Logs", "UserSettings", "obj", "Build"];

/** 社員の環境に置く、AIDC の C#。社員が置いたリンクの先には書かない（shotFile が確かめる） */
export function putTools(root: string, project: string) {
  const put = (path: string, text: string, onlyNew = false) => {
    const rel = join(project, path);
    const at = shotFile(root, dirname(rel), basename(rel)).path;
    if (existsSync(at) && (onlyNew || readFileSync(at, "utf8") === text)) return;
    writeFileSync(at, text);
  };
  for (const [p, t] of Object.entries(TOOL_FILES)) put(p, t);
  for (const [p, t] of Object.entries(TOOL_METAS)) put(p, t, true);
}

/**
 * Assets の中のフォルダの .meta の番号を、フォルダの場所から決める。Unity はその都度でたらめな番号を付けるため、写しで同時に進む
 * 2人が同じ親フォルダ（Assets/Game など）の下で作ると、統合のときに必ずぶつかる（M20 段階C の通しで分かった）。
 * known がなければ（動かす前）、.meta のないフォルダに置く。あれば（動かしたあと）、新しくできたフォルダのものだけを直す
 */
export function steadyFolders(dir: string, known?: Set<string>): Set<string> {
  const found = new Set<string>();
  const walk = (rel: string) => {
    for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
      // リンクの先は見ない。. で始まるものと ~ で終わるものは、Unity も取り込まない
      if (!e.isDirectory() || e.name.startsWith(".") || e.name.endsWith("~")) continue;
      const at = `${rel}/${e.name}`;
      found.add(at);
      const path = join(dir, `${at}.meta`);
      const guid = createHash("md5")
        .update(`aidc:${at.normalize("NFC")}`)
        .digest("hex");
      const st = lstatSync(path, { throwIfNoEntry: false });
      if (!st) writeFileSync(path, meta(guid, true), { flag: "wx" });
      else if (known && !known.has(at) && st.isFile()) {
        const text = readFileSync(path, "utf8");
        if (text.includes("folderAsset: yes")) writeFileSync(path, text.replace(/^guid: \w+$/m, `guid: ${guid}`));
      }
      walk(at);
    }
  };
  if (lstatSync(join(dir, "Assets"), { throwIfNoEntry: false })?.isDirectory()) walk("Assets");
  return found;
}

/**
 * 素材を取り込む前の、プロジェクトの設定を控える。素材には設定ごと入っているものがあり、そのままだと、描き方の設定が変わったり、
 * 通信しないと入らない部品が manifest.json に足されて、次から Unity が動かなくなったりする（M20 段階C。買った素材で分かった）。
 * 返す関数は、変わった設定を戻し、素材が求める部品のうち Unity に同梱されたものだけを足して、社員に伝える行を返す
 */
export function keepSettings(dir: string, use: UnityUse): () => string[] {
  const MANIFEST = "Packages/manifest.json";
  const read = (rel: string) => {
    const path = join(dir, rel);
    return lstatSync(path, { throwIfNoEntry: false })?.isFile() ? readFileSync(path, "utf8") : undefined;
  };
  const put = (rel: string, text: string) => {
    // 取り込みの間に置かれたリンクの先には書かない（フォルダごとリンクに替えられていたときも）
    if (!lstatSync(join(dir, dirname(rel)), { throwIfNoEntry: false })?.isDirectory()) return;
    rmSync(join(dir, rel), { force: true, recursive: true });
    writeFileSync(join(dir, rel), text, { flag: "wx" });
  };
  const parse = (text?: string): Record<string, string> => {
    try {
      return (JSON.parse(text ?? "") as { dependencies?: Record<string, string> }).dependencies ?? {};
    } catch {
      return {};
    }
  };
  const settings = lstatSync(join(dir, "ProjectSettings"), { throwIfNoEntry: false })?.isDirectory()
    ? readdirSync(join(dir, "ProjectSettings")).map((f) => `ProjectSettings/${f}`)
    : [];
  const before = new Map([MANIFEST, "Packages/packages-lock.json", ...settings].map((rel) => [rel, read(rel)]));
  return () => {
    const had = parse(before.get(MANIFEST));
    const wants = Object.entries(parse(read(MANIFEST))).filter(([name]) => !(name in had));
    const changed: string[] = [];
    for (const [rel, text] of before) {
      if (text === undefined || read(rel) === text) continue;
      put(rel, text);
      if (rel.startsWith("ProjectSettings/")) changed.push(basename(rel));
    }
    const add = wants.flatMap(([name]) => {
      const v = bundledPackage(use, name);
      return v ? [[name, name.startsWith("com.unity.modules.") ? "1.0.0" : v] as const] : [];
    });
    if (add.length) {
      const all = JSON.parse(before.get(MANIFEST) ?? "{}") as Record<string, unknown>;
      put(MANIFEST, `${JSON.stringify({ ...all, dependencies: { ...had, ...Object.fromEntries(add) } }, null, 2)}\n`);
    }
    const none = wants.filter(([name]) => !add.some(([n]) => n === name));
    return [
      ...(changed.length ? [`AIDC 素材が変えたプロジェクトの設定を、元に戻しました：${changed.join("、")}`] : []),
      ...(add.length ? [`AIDC 素材が求める部品を足しました：${add.map(([n, v]) => `${n} ${v}`).join("、")}`] : []),
      ...(none.length
        ? [
            `AIDC 素材が求める部品のうち、Unity に同梱されていないため入れなかったもの：${none.map(([n, v]) => `${n} ${v}`).join("、")}。これを使うマテリアルなどは、URP の Lit などに置き換えてください`,
          ]
        : []),
    ];
  };
}

/** 新しいプロジェクトのもと（設定は、このあと Unity の中で AIDC の C# が行う） */
export function putProject(root: string, project: string, use: UnityUse) {
  const deps: Record<string, string> = {};
  for (const name of NEW_PACKAGES) {
    const v = bundledPackage(use, name);
    if (v) deps[name] = v;
  }
  for (const m of NEW_MODULES) if (bundledPackage(use, m)) deps[m] = "1.0.0";
  const put = (path: string, text: string) => {
    const rel = join(project, path);
    const at = shotFile(root, dirname(rel) === "." ? "" : dirname(rel), basename(rel)).path;
    if (!existsSync(at)) writeFileSync(at, text);
  };
  put("Packages/manifest.json", `${JSON.stringify({ dependencies: deps }, null, 2)}\n`);
  put("ProjectSettings/ProjectVersion.txt", `m_EditorVersion: ${use.version}\n`);
  put(".gitignore", GITIGNORE);
  put(SETUP_FILE, SETUP_CS);
}

type Seal = typeof runSealed;

/** Unity を動かす人（同時に1つ） */
export class UnityHost {
  private queue: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  private readonly licensing: Pick<LicensingClient, "start" | "stop">;
  private readonly seal: Seal;
  private readonly free: (dir: string) => number;

  constructor(
    o: { seal?: Seal; licensing?: Pick<LicensingClient, "start" | "stop">; free?: (dir: string) => number } = {},
  ) {
    this.seal = o.seal ?? runSealed;
    this.licensing = o.licensing ?? new LicensingClient();
    this.free =
      o.free ??
      ((dir) => {
        const s = statfsSync(dir);
        return s.bavail * s.bsize;
      });
  }

  /** 順番を待って動かす */
  private async turn<T>(signal: AbortSignal | undefined, job: () => Promise<T>): Promise<T> {
    const before = this.queue;
    let release = () => {};
    this.queue = new Promise<void>((r) => {
      release = r;
    });
    this.waiting++;
    try {
      const late = new AbortController();
      const ready = await Promise.race([
        before.then(() => true),
        sleep(UNITY_WAIT_SECONDS * 1000, AbortSignal.any([late.signal, ...(signal ? [signal] : [])])).then(() => false),
      ]);
      late.abort();
      if (!ready) {
        // 前の仕事が終わったら、次の人に回す
        void before.then(release);
        throw new UnityInputError(
          "ほかの社員の Unity が終わらないため、動かせませんでした。少し待ってからやり直してください",
        );
      }
      try {
        return await job();
      } finally {
        release();
      }
    } finally {
      if (--this.waiting === 0) this.licensing.stop();
    }
  }

  async run(use: UnityUse, scope: UnityScope, o: UnityOptions, signal?: AbortSignal): Promise<UnityResult> {
    return this.turn(signal, async () => {
      const root = realpathSync(scope.root);
      const dir = join(root, o.project);
      if (this.free(root) < MIN_FREE)
        throw new UnityInputError(
          "Mac の空きが5GB より少ないため、Unity を動かしません。report_blocker で部長に知らせてください（CEO が空きを作る必要があります）",
        );
      if (o.action === "create") putProject(root, o.project, use);
      putTools(root, o.project);
      const folders = steadyFolders(dir);
      await this.warmLibrary(scope, root, o.project, signal);
      const settle = o.action === "import" ? keepSettings(dir, use) : undefined;
      const r = await this.once(use, scope, dir, o, signal);
      const notes = settle?.() ?? [];
      // 取り込んだ素材のフォルダは、素材の番号のままにする
      if (o.action !== "import") steadyFolders(dir, folders);
      if (o.action === "create")
        for (const f of [SETUP_FILE, `${SETUP_FILE}.meta`]) rmSync(join(dir, f), { force: true });
      const { path, rel } = shotFile(root, UNITY_LOG_DIR, `${o.action}.log`);
      writeFileSync(path, r.lines.filter((l) => !/licens|entitle/i.test(l)).join("\n"));
      const built = r.lines.map((l) => /^AIDC BUILD Succeeded (.+?) 誤り=/.exec(l)?.[1]).find(Boolean);
      const hint = unityHint(r.lines, r);
      return {
        ...r,
        notable: [...notableLines(r.lines), ...notes],
        log: rel,
        ...(hint && { hint }),
        ...(built && { output: join(o.project, built) }),
      };
    });
  }

  /** 写しで進むステップの初めての実行：専用フォルダの取り込み済みのもの（Library）を複製する（同じ中身は場所を取らない） */
  private async warmLibrary(scope: UnityScope, root: string, project: string, signal?: AbortSignal) {
    if (!scope.main || realpathSync(scope.main) === root) return;
    const from = join(realpathSync(scope.main), project, "Library");
    const to = join(root, project, "Library");
    if (lstatSync(to, { throwIfNoEntry: false }) || !lstatSync(from, { throwIfNoEntry: false })?.isDirectory()) return;
    await copyTree(from, to, signal).catch(() => {});
  }

  private async once(use: UnityUse, scope: UnityScope, dir: string, o: UnityOptions, signal?: AbortSignal) {
    const license = await this.licensing.start(use);
    const generated = GENERATED.map((g) => join(dir, g));
    // Unity の控え（パッケージ・C# の組み立て）は AIDC 専用の場所に置く。CEO の Unity と分けないと、社員のコードが控えを書き換えて、
    // 囲いの外で動く CEO の Unity に読ませられるため
    const cache = join(homedir(), "Library/Caches/AIDC/unity");
    for (const d of ["upm", "bee"]) mkdirSync(join(cache, d), { recursive: true });
    const profile = sealProfile({
      kind: "editor",
      graphics: o.graphics,
      license,
      ...sealPlaces(),
      write: [dir, realpathSync(cache)],
      denyWrite: scope.denyWrite.filter((p) => !generated.some((g) => p === g || p.startsWith(`${g}/`))),
      denyRead: scope.denyRead,
      allowRead: scope.allowRead,
      denyExec: [use.licensing],
    });
    const method =
      o.action === "create"
        ? "Aidc.Setup.Run"
        : o.action === "check"
          ? "Aidc.Tools.Check"
          : o.action === "import"
            ? "Aidc.Tools.Import"
            : o.action === "build"
              ? `Aidc.Tools.${o.target === "ios" ? "BuildIos" : "BuildMac"}`
              : o.method;
    return this.seal({
      profile,
      cmd: use.bin,
      cwd: dir,
      env: { UPM_CACHE_ROOT: join(cache, "upm"), BEE_CACHE_DIRECTORY: join(cache, "bee") },
      signal,
      timeoutMs: UNITY_LIMIT_SECONDS * 1000,
      exitLine: /^AIDC_EXIT (\d+)/,
      args: [
        "-batchmode",
        // 素材の取り込みは、メソッドのあとに進むため、終わりの知らせを見て止める
        ...(o.action === "import" ? [] : ["-quit"]),
        ...(o.graphics ? [] : ["-nographics"]),
        "-projectPath",
        dir,
        // 焼いた光のキャッシュ。書けないと、Unity は失敗をやり直し続けて終わらない（M20 段階B）
        "-giCustomCacheLocation",
        join(cache, "gi"),
        "-buildTarget",
        o.target === "ios" ? "iOS" : "StandaloneOSX",
        ...(method ? ["-executeMethod", method] : []),
        ...(o.package ? ["-aidcPackage", o.package] : []),
        "-logFile",
        "-",
      ],
    });
  }

  stop() {
    this.licensing.stop();
  }
}

/** 社員に返す文 */
export function unityResultText(o: UnityOptions, r: UnityResult): string {
  const what = { create: "作成", run: "実行", import: "取り込み", check: "確かめ", build: "書き出し" }[o.action];
  const head =
    r.code === 0
      ? `${what}が終わりました（${r.seconds}秒）。`
      : r.aborted
        ? `${what}を止めました。`
        : `${what}に失敗しました（${r.timedOut ? "時間切れ" : r.code === null ? "Unity が途中で止まった" : `終わりの番号 ${r.code}`}、${r.seconds}秒）。`;
  return [
    head,
    ...(r.hint ? [r.hint] : []),
    ...(r.output ? [`書き出したもの：${r.output}`] : []),
    ...(r.notable.length ? ["", ...r.notable] : []),
    "",
    `記録の全文：${r.log}`,
  ].join("\n");
}
