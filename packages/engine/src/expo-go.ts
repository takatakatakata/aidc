import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  type Dirent,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import type { ExpoAccountView, ExpoInfo, ExpoJobState, ExpoPreview, ExpoPublished } from "@aidc/shared";
import { realNode } from "./fence.ts";
import { addHistory, type Ctx, ceoId, workspaceDir } from "./ops.ts";
import { externalMode } from "./permissions.ts";
import { ACTIVE_PHASES, latestRun, projectRow } from "./queries.ts";
import { findSecrets } from "./secrets.ts";
import { TryError, type Tryouts, tryInfo } from "./tryout.ts";
import { newId, now, OperationError, one, run, STALE_MESSAGE } from "./util.ts";

// Expo Go に届ける（要件 Q122 (8)・Q112・Q114。開発計画 M17 段階C）。
// Expo のアプリを、プレビューと同じサンドボックスの中で iPhone 用に組み立て、CEO が承認すると Expo に公開する。
// 公開はサンドボックスの外で行い、組み立てたファイルと AIDC が書いた設定だけを送る。トークンを使うところでは、
// 社員の書いたコードを動かさない（公開の道具には、組み立て済みのファイルを渡すだけで、組み立てさせない）。
// トークンは保存庫（キーチェーン）にだけ置き、公開の道具には環境変数で渡す。社員には渡さない

/** App Store の Expo Go が対応する SDK の版（Expo Go の版が上がったら変える） */
export const EXPO_GO_SDK = 58;
/** 公開に使う Expo の公式の道具（版を決めて入れる）。mb は依存を含めた大きさ（2026年12月18日に測った） */
export const EAS_CLI = { version: "28.5.0", mb: 160 } as const;
/** 保存庫での Expo のトークンの名前 */
export const EXPO_TOKEN_KEY = "connection.expo.token";
/** 届ける前の確認を待つ時間。過ぎたら組み立てたものを消す */
const PREVIEW_MS = 30 * 60_000;
/** 送ってよい大きさの上限 */
const MAX_BYTES = 200_000_000;
/** Expo の側の、更新を置く枝の名前 */
const BRANCH = "aidc";

/**
 * root の中のふつうのファイルを、root からの道筋で返す。シンボリックリンクはたどらず、
 * リンクと、ふつうのファイルでもフォルダでもないものは other に渡す
 * （readdirSync の recursive はフォルダへのリンクの先までたどり、サンドボックスの外を読んでしまうため使わない）
 */
function ownFiles(root: string, other: (rel: string, e: Dirent) => void): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const at = join(dir, e.name);
      if (e.isSymbolicLink()) other(relative(root, at), e);
      else if (e.isDirectory()) walk(at);
      else if (e.isFile()) out.push(relative(root, at));
      else other(relative(root, at), e);
    }
  };
  walk(root);
  return out.sort();
}

/**
 * 組み立てたファイル（dist）を、送ってよいかを確かめながら数える。
 * - シンボリックリンクがあれば届けない。公開の道具（eas-cli）はリンクの先を読んで送り、AIDC が秘密の値を調べると
 *   サンドボックスの外のファイルを読むことになるため（要件 Q122 (8)：組み立てたファイルだけを送る）。
 *   ふつうのファイルでもフォルダでもないもの（名前付きパイプなど）も届けない
 * - 公開の道具は、metadata.json に書かれた道筋のファイルを読んで送る（dist の外を指していても止めない）。
 *   書かれた道筋が、ここで数えたファイルのどれかであることを確かめる
 */
export function distFiles(dist: string): string[] {
  if (!lstatSync(dist).isDirectory()) throw new TryError("ビルドしたもの（dist）がフォルダではないため、公開しません");
  const files = ownFiles(dist, (rel, e) => {
    throw new TryError(
      e.isSymbolicLink()
        ? `ビルドしたファイルの中に、シンボリックリンク（${rel}）があるため、公開しません。部署に、ビルドしたものにリンクを入れないよう依頼してください`
        : `ビルドしたファイルの中に、ふつうのファイルでないもの（${rel}）があるため、公開しません`,
    );
  });
  const have = new Set(files);
  let meta: { fileMetadata?: unknown };
  try {
    meta = JSON.parse(readFileSync(join(dist, "metadata.json"), "utf8")) as typeof meta;
  } catch {
    throw new TryError("ビルドしたファイルの一覧（metadata.json）を読めないため、公開しません");
  }
  // 公開の道具と同じ求め方で道筋を出す（bundle は path.resolve、assets は path.join）。文字でないものは公開の道具が断る
  const named: string[] = [];
  if (meta?.fileMetadata && typeof meta.fileMetadata === "object")
    for (const p of Object.values(meta.fileMetadata as Record<string, unknown>)) {
      const { bundle, assets } = (p ?? {}) as { bundle?: unknown; assets?: unknown };
      if (typeof bundle === "string") named.push(relative(dist, resolve(dist, bundle)));
      if (Array.isArray(assets))
        for (const a of assets) {
          const at = (a as { path?: unknown } | null)?.path;
          if (typeof at === "string") named.push(relative(dist, join(dist, at)));
        }
    }
  const stray = named.find((n) => !have.has(n));
  if (stray !== undefined)
    throw new TryError(
      `ビルドしたファイルの一覧（metadata.json）が、ビルドしたファイルにないもの（${stray.slice(0, 200)}）を指しているため、公開しません`,
    );
  return files;
}

/** 公開の道具（eas-cli）。試験では fakeExpoTool に替える */
export interface ExpoTool {
  /** トークンのアカウント。つながらなければ OperationError */
  whoami(token: string): Promise<string>;
  installed(): boolean;
  install(signal?: AbortSignal): Promise<void>;
  /** Expo の側にプロジェクトを作る（同じ名前があれば、それにつなぐ）。dir の app.json を使う */
  create(dir: string, token: string, account: string): Promise<{ id: string; fullName: string }>;
  /** dir の dist（組み立てたファイル）と app.json で公開する */
  publish(dir: string, token: string, message: string): Promise<{ updateId: string; groupId: string }>;
  /** 公開したものを消す */
  remove(dir: string, token: string, groupId: string): Promise<void>;
}

/** 道具の失敗（出力の終わりの部分を添える。トークンは含めない） */
class ToolError extends Error {
  constructor(
    message: string,
    readonly log: string,
  ) {
    super(message);
  }
}

const lastJson = (out: string): unknown => {
  const t = out.trim();
  const i = Math.min(...["{", "["].map((c) => t.indexOf(c)).filter((n) => n >= 0));
  return JSON.parse(Number.isFinite(i) ? t.slice(i) : t);
};

/**
 * 実際の公開の道具。データ領域の tools/ に入れて使う。
 * 動かすときは、AIDC の環境を引き継がず、ホームフォルダも一時のものにする（CEO の Expo のログインや設定を使わない）
 */
export function easTool(dataDir: string, o: { fetch?: typeof fetch } = {}): ExpoTool {
  const dir = join(dataDir, "tools", `eas-cli-${EAS_CLI.version}`);
  const bin = join(dir, "node_modules", ".bin", "eas");
  const exec = async (
    file: string,
    args: string[],
    cwd: string,
    extra: Record<string, string>,
    timeout: number,
    signal?: AbortSignal,
  ) => {
    const node = await realNode();
    if (!node) throw new TryError("この Mac に node が見つかりません");
    const home = `${cwd}-home`;
    mkdirSync(home, { recursive: true });
    try {
      return await new Promise<string>((ok, fail) =>
        execFile(
          file === "eas" ? node : file,
          file === "eas" ? [bin, ...args] : args,
          {
            cwd,
            timeout,
            signal,
            maxBuffer: 20_000_000,
            env: {
              PATH: `${dirname(node)}:/usr/bin:/bin:/usr/sbin:/sbin`,
              HOME: home,
              LANG: "en_US.UTF-8",
              CI: "1",
              NO_COLOR: "1",
              EXPO_NO_TELEMETRY: "1",
              EAS_NO_VCS: "1",
              EAS_PROJECT_ROOT: cwd,
              ...extra,
            },
          },
          (e, out, err) => {
            if (!e) return ok(String(out));
            const tail = `${String(err)}\n${String(out)}`.trim().split("\n").slice(-15).join("\n");
            const token = extra.EXPO_TOKEN;
            fail(
              new ToolError(
                e.killed ? "時間内に終わりませんでした" : "失敗しました",
                token ? tail.replaceAll(token, "［機密］") : tail,
              ),
            );
          },
        ),
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  };
  const eas = (args: string[], cwd: string, token: string) =>
    exec("eas", [...args, "--non-interactive", "--json"], cwd, { EXPO_TOKEN: token }, 5 * 60_000);
  return {
    async whoami(token) {
      let j: { data?: { meActor?: { username?: string; accounts?: { name?: string }[] } }; errors?: unknown[] } = {};
      let status = 0;
      try {
        const r = await (o.fetch ?? fetch)("https://api.expo.dev/graphql", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
          body: JSON.stringify({
            query: "{ meActor { __typename ... on UserActor { username } accounts { name } } }",
          }),
          signal: AbortSignal.timeout(20_000),
        });
        status = r.status;
        j = (await r.json().catch(() => ({}))) as typeof j;
      } catch {
        throw new OperationError(
          "Expo につながりませんでした。インターネットにつながっているかを確認してください",
          409,
        );
      }
      const a = j.data?.meActor;
      const name = a?.username ?? a?.accounts?.[0]?.name;
      if (status !== 200 || j.errors?.length || !name)
        throw new OperationError(
          "Expo がトークンを受け付けませんでした。トークンが正しいか、期限が切れていないかを確認してください",
          409,
        );
      return name;
    },
    installed: () => existsSync(bin),
    async install(signal) {
      const node = await realNode();
      if (!node) throw new TryError("この Mac に node が見つかりません");
      const npm = join(dirname(node), "npm");
      if (!existsSync(npm)) throw new TryError("この Mac に npm が見つかりません");
      const part = `${dir}.part-${process.pid}`;
      rmSync(part, { recursive: true, force: true });
      mkdirSync(part, { recursive: true });
      try {
        await exec(
          npm,
          ["install", "--prefix", part, "--no-audit", "--no-fund", "--ignore-scripts", `eas-cli@${EAS_CLI.version}`],
          part,
          {},
          10 * 60_000,
          signal,
        );
        rmSync(dir, { recursive: true, force: true });
        renameSync(part, dir);
      } catch (e) {
        rmSync(part, { recursive: true, force: true });
        if (e instanceof ToolError) throw new ToolError(`公開の道具を入れられませんでした（${e.message}）`, e.log);
        throw e;
      }
    },
    async create(cwd, token, account) {
      const j = lastJson(
        await eas(["init", "--force", "--account", account], cwd, token).catch((e) => {
          if (e instanceof ToolError)
            throw new ToolError(`Expo の側にプロジェクトを作れませんでした（${e.message}）`, e.log);
          throw e;
        }),
      ) as { projectId?: string; owner?: string; slug?: string };
      if (!j.projectId) throw new ToolError("Expo の側にプロジェクトを作れませんでした", JSON.stringify(j));
      return { id: j.projectId, fullName: `@${j.owner}/${j.slug}` };
    },
    async publish(cwd, token, message) {
      const out = await eas(
        [
          "update",
          "--skip-bundler",
          "--input-dir",
          "dist",
          "--branch",
          BRANCH,
          "--message",
          message,
          "--platform",
          "ios",
          "--environment",
          "preview",
        ],
        cwd,
        token,
      ).catch((e) => {
        if (e instanceof ToolError) throw new ToolError(`Expo に公開できませんでした（${e.message}）`, e.log);
        throw e;
      });
      const j = lastJson(out) as { id?: string; group?: string }[];
      const u = Array.isArray(j) ? j[0] : undefined;
      if (!u?.id || !u.group) throw new ToolError("Expo に公開できませんでした", out.slice(-1000));
      return { updateId: u.id, groupId: u.group };
    },
    async remove(cwd, token, groupId) {
      await eas(["update:delete", groupId], cwd, token).catch((e) => {
        if (e instanceof ToolError) throw new ToolError(`公開をやめられませんでした（${e.message}）`, e.log);
        throw e;
      });
    },
  };
}

/** 試験用の公開の道具（外へは送らない）。呼ばれた内容を残す */
export function fakeExpoTool(o: { failPublish?: boolean } = {}) {
  const calls: { op: string; args: string[]; env: string[]; files: string[]; appJson?: unknown }[] = [];
  let installed = false;
  let n = 0;
  // 送られるファイル。リンクがあれば、本物の道具と同じく先を送ってしまうため、試験を落とす
  const list = (d: string): string[] =>
    existsSync(d)
      ? ownFiles(d, (rel) => {
          throw new Error(`公開するフォルダに、ふつうのファイルでないもの（${rel}）があります`);
        })
      : [];
  const appJson = (d: string) => {
    try {
      return JSON.parse(readFileSync(join(d, "app.json"), "utf8")) as { expo?: { slug?: string } };
    } catch {
      return undefined;
    }
  };
  const tool: ExpoTool & { calls: typeof calls } = {
    calls,
    async whoami(token) {
      if (!token.startsWith("expo_")) throw new OperationError("Expo がトークンを受け付けませんでした", 409);
      return "ceo-account";
    },
    installed: () => installed,
    async install() {
      calls.push({ op: "install", args: [], env: [], files: [] });
      installed = true;
    },
    async create(dir, _token, account) {
      const a = appJson(dir);
      calls.push({ op: "create", args: [account], env: ["EXPO_TOKEN"], files: list(dir), appJson: a });
      return {
        id: `fake-${createHash("sha256").update(String(a?.expo?.slug)).digest("hex").slice(0, 8)}`,
        fullName: `@${account}/${a?.expo?.slug}`,
      };
    },
    async publish(dir, _token, message) {
      calls.push({ op: "publish", args: [message], env: ["EXPO_TOKEN"], files: list(dir), appJson: appJson(dir) });
      if (o.failPublish) throw new ToolError("Expo に公開できませんでした（失敗しました）", "fake");
      n++;
      return { updateId: `00000000-0000-0000-0000-00000000000${n}`, groupId: `group-${n}` };
    },
    async remove(_dir, _token, groupId) {
      calls.push({ op: "remove", args: [groupId], env: ["EXPO_TOKEN"], files: [] });
    },
  };
  return tool;
}

// ---------- 届ける作業（同時に1つ） ----------

interface Job {
  projectId: string;
  state: ExpoJobState;
  preview: ExpoPreview | null;
  error: string | null;
  log: string;
  ac: AbortController;
  work?: string;
  dist?: string;
  timer?: NodeJS.Timeout;
  /** 組み立てを始めたときの決めごと（公開のときに使う） */
  plan?: Plan;
}

interface Plan {
  title: string;
  slug: string;
  account: string;
  /** アプリの app.json から写す、見た目の設定（決まった名前と文字の値だけ） */
  look: Record<string, string>;
}

export interface ExpoDeliveriesOptions {
  tool: ExpoTool;
  tryouts: Tryouts;
  /** iPhone 用の組み立て（試験用。なければ tryouts のサンドボックスの中で組み立てる） */
  build?: Tryouts["buildIos"];
  onChange(projectId: string): void;
  mask?(text: string): string;
}

export class ExpoDeliveries {
  job?: Job;
  constructor(readonly o: ExpoDeliveriesOptions) {}

  private set(job: Job, v: Partial<Job>) {
    if (this.job !== job) return;
    Object.assign(job, v);
    this.o.onChange(job.projectId);
  }

  /** 作業を捨てる（組み立てたものを消す） */
  async drop(projectId?: string) {
    const job = this.job;
    if (!job || (projectId && job.projectId !== projectId)) return;
    if (job.state === "publishing" || job.state === "stopping")
      throw new OperationError("Expo とやりとりしています。終わるまで待ってください", 409);
    this.job = undefined;
    job.ac.abort();
    if (job.timer) clearTimeout(job.timer);
    if (job.work) await rm(job.work, { recursive: true, force: true, maxRetries: 3 });
    this.o.onChange(job.projectId);
  }

  /** 組み立てを始める（裏で進め、知らせで画面に伝える） */
  start(
    p: { projectId: string; source: string; folder: string; plan: Plan; create: boolean; replaces: boolean },
    scan: (text: string) => string[],
  ) {
    if (this.job && this.job.state !== "failed") {
      if (this.job.projectId === p.projectId) throw new OperationError("公開の準備をしています", 409, true);
      throw new OperationError("ほかのプロジェクトを公開しています。終わってから、もう一度押してください", 409);
    }
    const old = this.job;
    const job: Job = {
      projectId: p.projectId,
      state: "building",
      preview: null,
      error: null,
      log: "",
      ac: new AbortController(),
    };
    this.job = job;
    if (old?.work) void rm(old.work, { recursive: true, force: true, maxRetries: 3 });
    if (old && old.projectId !== p.projectId) this.o.onChange(old.projectId);
    this.o.onChange(p.projectId);
    void (async () => {
      try {
        const { work, dist } = await (this.o.build ?? this.o.tryouts.buildIos.bind(this.o.tryouts))(
          p.source,
          p.folder,
          job.ac.signal,
        );
        job.work = work;
        if (this.job !== job) {
          await rm(work, { recursive: true, force: true, maxRetries: 3 });
          return;
        }
        const files = distFiles(dist);
        let bytes = 0;
        const found = new Set<string>();
        for (const f of files) {
          const at = join(dist, f);
          const size = statSync(at).size;
          bytes += size;
          if (bytes > MAX_BYTES)
            throw new TryError(`ビルドしたファイルが大きすぎます（${Math.round(MAX_BYTES / 1e6)}MB まで）`);
          const buf = readFileSync(at);
          // 組み立てたファイルは文字の並べ方が決まっていないため、2通りに読んで調べる
          for (const t of [buf.toString("latin1"), buf.toString("utf16le")]) for (const x of scan(t)) found.add(x);
        }
        if (found.size)
          throw new TryError(
            `ビルドしたファイルに、${[...found].join("、")}が入っていたため、公開しません。部署に、秘密の値をアプリに入れないよう依頼してください`,
          );
        const preview: ExpoPreview = {
          id: newId("expo"),
          title: p.plan.title,
          files: files.length,
          bytes,
          account: p.plan.account,
          slug: p.plan.slug,
          create: p.create,
          install: this.o.tool.installed() ? null : { version: EAS_CLI.version, mb: EAS_CLI.mb },
          replaces: p.replaces,
        };
        job.timer = setTimeout(() => void this.drop(p.projectId).catch(() => {}), PREVIEW_MS);
        job.timer.unref();
        this.set(job, { state: "ready", preview, dist, plan: p.plan });
      } catch (e) {
        if (job.ac.signal.aborted || this.job !== job) return;
        if (job.work) await rm(job.work, { recursive: true, force: true, maxRetries: 3 });
        job.work = undefined;
        if (!(e instanceof TryError)) console.error("[expo]", e);
        this.set(job, {
          state: "failed",
          error: e instanceof TryError ? e.message : "iPhone 用にビルドする途中で問題が起きました",
          log: e instanceof TryError ? e.log : String(e).slice(0, 500),
        });
      }
    })();
  }

  /** 承認された中身を公開する（裏で進める）。done は公開できたときに呼ぶ */
  publish(
    projectId: string,
    previewId: unknown,
    token: string,
    steps: {
      project(): { id: string; fullName: string } | undefined;
      saveProject(v: { id: string; fullName: string }): void;
      previous(): { groupId: string } | undefined;
      done(v: { updateId: string; groupId: string; preview: ExpoPreview; removed: "none" | "ok" | "failed" }): void;
    },
  ) {
    const job = this.job;
    if (!job || job.projectId !== projectId || job.state !== "ready" || !job.preview || job.preview.id !== previewId)
      throw new OperationError(STALE_MESSAGE, 409, true);
    const { work, dist, plan, preview } = job;
    if (!work || !dist || !plan) throw new OperationError(STALE_MESSAGE, 409, true);
    if (job.timer) clearTimeout(job.timer);
    this.set(job, { state: "publishing" });
    const tool = this.o.tool;
    const mask = (t: string) => this.o.mask?.(t) ?? t;
    void (async () => {
      try {
        if (!tool.installed()) await tool.install(job.ac.signal);
        let project = steps.project();
        if (!project) {
          const init = join(work, "init");
          mkdirSync(init);
          writeFileSync(
            join(init, "app.json"),
            JSON.stringify({ expo: { name: plan.title, slug: plan.slug, owner: plan.account } }, null, 2),
          );
          writeFileSync(join(init, "package.json"), JSON.stringify({ name: plan.slug, private: true }, null, 2));
          project = await tool.create(init, token, plan.account);
          steps.saveProject(project);
        }
        // 公開するフォルダ：組み立てたファイルと、AIDC が書いた設定だけ
        const pub = join(work, "pub");
        mkdirSync(pub);
        renameSync(dist, join(pub, "dist"));
        writeFileSync(
          join(pub, "app.json"),
          JSON.stringify(
            {
              expo: {
                ...plan.look,
                name: plan.title,
                slug: plan.slug,
                version: "1.0.0",
                owner: plan.account,
                sdkVersion: `${EXPO_GO_SDK}.0.0`,
                runtimeVersion: `exposdk:${EXPO_GO_SDK}.0.0`,
                updates: { url: `https://u.expo.dev/${project.id}` },
                extra: { eas: { projectId: project.id } },
              },
            },
            null,
            2,
          ),
        );
        // 公開の道具は、expo-updates が入っているかを package.json の名前だけで見る（入れようとしないよう、名前だけ書く）
        writeFileSync(
          join(pub, "package.json"),
          JSON.stringify(
            {
              name: plan.slug,
              private: true,
              dependencies: { expo: `~${EXPO_GO_SDK}.0.0`, "expo-updates": `~${EXPO_GO_SDK}.0.0` },
            },
            null,
            2,
          ),
        );
        const prev = steps.previous();
        const u = await tool.publish(pub, token, `AIDC から公開した（${now().slice(0, 16).replace("T", " ")}）`);
        // 前に届けたものを消す（消せなくても、届けたことは記録する）
        let removed: "none" | "ok" | "failed" = "none";
        if (prev && prev.groupId !== u.groupId)
          removed = await tool.remove(pub, token, prev.groupId).then(
            () => "ok" as const,
            () => "failed" as const,
          );
        steps.done({ ...u, preview, removed });
        this.job = undefined;
        this.o.onChange(projectId);
      } catch (e) {
        if (!(e instanceof ToolError) && !(e instanceof TryError) && !(e instanceof OperationError))
          console.error("[expo]", e);
        const log = e instanceof ToolError || e instanceof TryError ? mask(e.log) : String(e).slice(0, 500);
        this.set(job, {
          state: "failed",
          error: e instanceof Error && !(e instanceof TypeError) ? e.message : "Expo に公開する途中で問題が起きました",
          log,
        });
      } finally {
        await rm(work, { recursive: true, force: true, maxRetries: 3 });
        job.work = undefined;
      }
    })();
  }

  /** 公開をやめる（Expo の側の更新を消す） */
  async stop(projectId: string, token: string, groupId: string) {
    if (this.job && this.job.state !== "failed" && this.job.state !== "ready")
      throw new OperationError("Expo とやりとりしています。終わるまで待ってください", 409);
    if (this.job?.projectId === projectId) await this.drop(projectId);
    const job: Job = { projectId, state: "stopping", preview: null, error: null, log: "", ac: new AbortController() };
    const other = this.job;
    this.job = job;
    this.o.onChange(projectId);
    const dir = this.o.tryouts.newWork();
    try {
      await this.o.tool.remove(dir, token, groupId);
    } catch (e) {
      throw new OperationError(e instanceof Error ? e.message : "公開をやめられませんでした", 409);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      this.job = other === job ? undefined : other;
      this.o.onChange(projectId);
    }
  }

  async close() {
    const job = this.job;
    this.job = undefined;
    job?.ac.abort();
    if (job?.timer) clearTimeout(job.timer);
    if (job?.work) await rm(job.work, { recursive: true, force: true, maxRetries: 3 });
  }
}

// ---------- 接続（設定 › 外部ツール。PCでだけ） ----------

interface AccountRow {
  account: string;
  token_hint: string;
  status: string;
  version: number;
}

const accountRow = (ctx: Ctx) =>
  one<AccountRow>(ctx.db, "SELECT account, token_hint, status, version FROM expo_account WHERE id = 1");

export function expoAccountView(ctx: Ctx): ExpoAccountView {
  const r = accountRow(ctx);
  let status: ExpoAccountView["status"] = {};
  try {
    status = JSON.parse(r?.status ?? "{}") as ExpoAccountView["status"];
  } catch {}
  return {
    registered: Boolean(r),
    vaultAvailable: ctx.vault?.available() ?? false,
    account: r?.account ?? "",
    tokenHint: r?.token_hint ?? "",
    status,
    version: r?.version ?? 0,
    toolInstalled: ctx.expo?.o.tool.installed() ?? false,
  };
}

const hint = (t: string) => `${t.slice(0, 4)}…${t.slice(-4)}`;

const toolOf = (ctx: Ctx) => {
  if (!ctx.expo) throw new OperationError("この AIDC では Expo を使えません", 404);
  return ctx.expo;
};

/** Expo の接続を登録する（トークンを差し替えるときも）。つながるかとアカウントを確かめてから保存する */
export async function saveExpoAccount(
  ctx: Ctx,
  input: { token?: unknown; version?: unknown },
  registerSecret?: (token: string) => void,
): Promise<ExpoAccountView> {
  const host = toolOf(ctx);
  const vault = ctx.vault;
  if (!vault?.available())
    throw new OperationError("このPCでは認証情報を安全に保存できないため、接続を登録できません", 409);
  const cur = accountRow(ctx);
  if ((cur?.version ?? 0) !== input.version)
    throw new OperationError("ほかの端末で変わりました。開き直してください", 409);
  const token = typeof input.token === "string" ? input.token.trim() : "";
  if (!token) throw new OperationError("トークンを入力してください");
  if (/\s/.test(token) || token.length < 20) throw new OperationError("トークンの形が正しくありません");
  const account = await host.o.tool.whoami(token);
  if ((accountRow(ctx)?.version ?? 0) !== input.version)
    throw new OperationError("ほかの端末で変わりました。開き直してください", 409);
  vault.set(EXPO_TOKEN_KEY, token);
  registerSecret?.(token);
  const status = JSON.stringify({ ok: true, checkedAt: now() });
  if (cur)
    run(
      ctx.db,
      "UPDATE expo_account SET account = ?, token_hint = ?, status = ?, version = version + 1, updated_at = ? WHERE id = 1",
      account,
      hint(token),
      status,
      now(),
    );
  else
    run(
      ctx.db,
      "INSERT INTO expo_account (id, account, token_hint, status) VALUES (1, ?, ?, ?)",
      account,
      hint(token),
      status,
    );
  addHistory(ctx, {
    kind: cur ? "connection_changed" : "connection_registered",
    summary: `Expo の接続を${cur ? "変更" : "登録"}しました（アカウント：${account}${cur ? "、トークンを差し替え" : ""}）`,
    actorId: ceoId(ctx),
    device: ctx.device ?? null,
    data: { service: "expo", account },
  });
  ctx.bus.emit({ topic: "settings" });
  return expoAccountView(ctx);
}

/** つながるかを確かめ直す */
export async function checkExpoAccount(ctx: Ctx): Promise<ExpoAccountView> {
  const host = toolOf(ctx);
  if (!accountRow(ctx)) throw new OperationError("Expo は登録していません", 404);
  const token = ctx.vault?.get(EXPO_TOKEN_KEY);
  let status: ExpoAccountView["status"];
  try {
    if (!token) throw new OperationError("保存庫にトークンがありません。トークンを登録し直してください");
    const account = await host.o.tool.whoami(token);
    status = { ok: true, checkedAt: now() };
    run(ctx.db, "UPDATE expo_account SET account = ? WHERE id = 1", account);
  } catch (e) {
    status = { ok: false, error: (e as Error).message, checkedAt: now() };
  }
  run(ctx.db, "UPDATE expo_account SET status = ?, updated_at = ? WHERE id = 1", JSON.stringify(status), now());
  ctx.bus.emit({ topic: "settings" });
  return expoAccountView(ctx);
}

/** 接続を消す。トークンを保存庫から消す（届けたものは Expo に残る） */
export function deleteExpoAccount(ctx: Ctx) {
  if (!accountRow(ctx)) throw new OperationError("Expo は登録していません", 404);
  ctx.vault?.delete(EXPO_TOKEN_KEY);
  run(ctx.db, "DELETE FROM expo_account WHERE id = 1");
  addHistory(ctx, {
    kind: "connection_deleted",
    summary: "Expo の接続を削除しました（トークンを保存庫から削除しました）",
    actorId: ceoId(ctx),
    device: ctx.device ?? null,
    data: { service: "expo" },
  });
  ctx.bus.emit({ topic: "settings" });
}

// ---------- プロジェクトの操作 ----------

const readJson = (p: string): Record<string, unknown> => {
  try {
    const v = JSON.parse(readFileSync(p, "utf8")) as unknown;
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

const parse = <T>(text: string): T | undefined => {
  try {
    return text ? (JSON.parse(text) as T) : undefined;
  } catch {
    return undefined;
  }
};

type Saved = ExpoPublished & { updateId: string; groupId: string };

const publishedOf = (ctx: Ctx, projectId: string) =>
  parse<Saved>(
    one<{ expo_published: string }>(ctx.db, "SELECT expo_published FROM projects WHERE id = ?", projectId)
      ?.expo_published ?? "",
  );
const expoProjectOf = (ctx: Ctx, projectId: string) =>
  parse<{ id: string; fullName: string; account: string; slug: string }>(
    one<{ expo_project: string }>(ctx.db, "SELECT expo_project FROM projects WHERE id = ?", projectId)?.expo_project ??
      "",
  );

/** Expo の側のプロジェクトの名前（AIDC のプロジェクトごとに1つ。CEO の同じ名前のプロジェクトに混ぜない） */
function slugFor(projectId: string, appSlug: string) {
  const base =
    appSlug
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 30) || "app";
  return `aidc-${base}-${createHash("sha256").update(projectId).digest("hex").slice(0, 6)}`;
}

const isExpo = (dir: string) => {
  const pkg = readJson(join(dir, "package.json"));
  return "expo" in { ...(pkg.dependencies as object), ...(pkg.devDependencies as object) };
};
/** 見分けるときに中を見ないフォルダ */
const SKIP = new Set(["node_modules", "dist", "build", "out", "ios", "android", "Pods", "参考資料"]);

/** 成果の中の Expo のアプリのフォルダ（作業場所からの相対。Web 版の部品がなく、プレビューに出ないものも含む） */
function findExpoFolders(root: string): string[] {
  const out: string[] = [];
  const visit = (dir: string, depth: number) => {
    if (out.length >= 3) return;
    if (isExpo(dir)) return void out.push(relative(root, dir) || ".");
    if (depth >= 3) return;
    let names: string[] = [];
    try {
      names = readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith(".") && !SKIP.has(e.name))
        .map((e) => e.name)
        .sort();
    } catch {}
    for (const n of names) visit(join(dir, n), depth + 1);
  };
  visit(root, 0);
  return out;
}

/** 届けられる Expo のアプリ。部長が添えた動かし方を先に見て、なければ（終わったプロジェクトだけ）成果から見分ける */
function expoApp(ctx: Ctx, projectId: string) {
  const r = latestRun(ctx.db, projectId);
  if (!r) return undefined;
  let root: string;
  try {
    root = realpathSync(workspaceDir(ctx, r.id));
  } catch {
    return undefined;
  }
  const given = tryInfo(ctx, projectId).launches.map((l) => ({ folder: l.folder, title: l.title }));
  const found =
    (ACTIVE_PHASES as string[]).includes(r.phase) && r.phase !== "completion_review"
      ? []
      : findExpoFolders(root).map((folder) => ({ folder, title: "" }));
  for (const l of [...given, ...found]) {
    const dir = resolve(root, l.folder);
    const rel = relative(root, dir);
    if (rel.startsWith("..")) continue;
    if (!isExpo(dir)) continue;
    const pkg = readJson(join(dir, "package.json"));
    const expo = (readJson(join(dir, "app.json")).expo ?? {}) as Record<string, unknown>;
    const name =
      typeof expo.name === "string" && expo.name ? expo.name.slice(0, 60) : l.title || String(pkg.name ?? "アプリ");
    const appSlug = typeof expo.slug === "string" ? expo.slug : String(pkg.name ?? "");
    const look: Record<string, string> = {};
    for (const k of ["orientation", "userInterfaceStyle", "backgroundColor", "primaryColor"])
      if (typeof expo[k] === "string" && /^[#\w-]{1,30}$/.test(expo[k] as string)) look[k] = expo[k] as string;
    const sdk = readJson(join(dir, "node_modules", "expo", "package.json")).version;
    return {
      title: name,
      folder: l.folder,
      source: root,
      slugBase: appSlug,
      look,
      sdk: typeof sdk === "string" ? Number(sdk.split(".")[0]) : null,
      modules: existsSync(join(dir, "node_modules")),
      runId: r.id,
      departmentId: r.department_id,
    };
  }
  return undefined;
}

function blockedReason(ctx: Ctx, app: NonNullable<ReturnType<typeof expoApp>>, projectId: string): string | null {
  if (!ctx.expo) return "この AIDC では公開できません";
  if (!accountRow(ctx)) return "設定 › 外部ツールで Expo を登録すると、公開できます（PCで行います）";
  if (!ctx.vault?.get(EXPO_TOKEN_KEY))
    return "保存庫に Expo のトークンがありません。設定 › 外部ツールで登録し直してください";
  if (externalMode(ctx.db) !== "all")
    return "設定 › アクセス権限で外部への送信を止めているため、公開できません（「権限のとおり」のときだけ使えます）";
  if (!app.modules) return "ライブラリ（node_modules）が入っていないため、ビルドできません";
  if (app.sdk !== EXPO_GO_SDK)
    return `このアプリは Expo SDK ${app.sdk ?? "（不明）"} で作られています。iPhone の Expo Go が対応するのは SDK ${EXPO_GO_SDK} です。部署に「Expo SDK ${EXPO_GO_SDK} に合わせてほしい」と依頼してください`;
  const job = ctx.expo.job;
  if (job && job.projectId !== projectId && job.state !== "failed")
    return "ほかのプロジェクトを公開しています。終わると使えます";
  return null;
}

const shown = (s: Saved | undefined): ExpoPublished | null =>
  s
    ? {
        title: s.title,
        slug: s.slug,
        account: s.account,
        link: s.link,
        files: s.files,
        bytes: s.bytes,
        publishedAt: s.publishedAt,
        by: s.by,
      }
    : null;

/** プロジェクトの「Expo に公開」の状態 */
export function expoInfo(ctx: Ctx, projectId: string): ExpoInfo {
  const p = projectRow(ctx.db, projectId);
  if (!p || p.deleted_at) throw new OperationError("プロジェクトが見つかりません", 404);
  const app = expoApp(ctx, projectId);
  const job = ctx.expo?.job?.projectId === projectId ? ctx.expo.job : undefined;
  return {
    app: app ? { title: app.title, folder: app.folder } : null,
    blocked: app ? blockedReason(ctx, app, projectId) : null,
    account: accountRow(ctx)?.account ?? null,
    job: job ? { state: job.state, preview: job.preview, error: job.error, log: job.log } : null,
    published: shown(publishedOf(ctx, projectId)),
    sdk: EXPO_GO_SDK,
  };
}

const remoteDevice = (ctx: Ctx) => (ctx.device && ctx.device !== "PC" ? ctx.device : null);

/** 組み立てて、送るものを示す（まだ送らない） */
export function prepareExpo(ctx: Ctx, projectId: string): ExpoInfo {
  const host = toolOf(ctx);
  const app = expoApp(ctx, projectId);
  if (!app) throw new OperationError("公開できる Expo のアプリが見つかりません", 409, true);
  const blocked = blockedReason(ctx, app, projectId);
  if (blocked) throw new OperationError(blocked, 409);
  const account = accountRow(ctx)?.account ?? "";
  const saved = expoProjectOf(ctx, projectId);
  const same = saved?.account === account;
  host.start(
    {
      projectId,
      source: app.source,
      folder: app.folder,
      plan: {
        title: app.title,
        slug: same && saved ? saved.slug : slugFor(projectId, app.slugBase),
        account,
        look: app.look,
      },
      create: !same,
      replaces: Boolean(publishedOf(ctx, projectId)),
    },
    (text) => findSecrets(ctx.db, text),
  );
  return expoInfo(ctx, projectId);
}

/** 示した中身を、CEO の承認として公開する */
export function publishExpo(ctx: Ctx, projectId: string, previewId: unknown): ExpoInfo {
  const host = toolOf(ctx);
  const app = expoApp(ctx, projectId);
  if (!app) throw new OperationError("公開できる Expo のアプリが見つかりません", 409, true);
  const blocked = blockedReason(ctx, app, projectId);
  if (blocked) throw new OperationError(blocked, 409);
  const token = ctx.vault?.get(EXPO_TOKEN_KEY) ?? "";
  const by = remoteDevice(ctx);
  host.publish(projectId, previewId, token, {
    project: () => {
      const s = expoProjectOf(ctx, projectId);
      return s && s.account === accountRow(ctx)?.account ? s : undefined;
    },
    saveProject: (v) => {
      const account = accountRow(ctx)?.account ?? "";
      const slug = v.fullName.split("/").at(-1) ?? "";
      run(
        ctx.db,
        "UPDATE projects SET expo_project = ? WHERE id = ?",
        JSON.stringify({ ...v, account, slug }),
        projectId,
      );
    },
    previous: () => {
      const s = publishedOf(ctx, projectId);
      return s ? { groupId: s.groupId } : undefined;
    },
    done: ({ updateId, groupId, preview, removed }) => {
      const saved: Saved = {
        title: preview.title,
        slug: preview.slug,
        account: preview.account,
        link: `exp://u.expo.dev/update/${updateId}`,
        files: preview.files,
        bytes: preview.bytes,
        publishedAt: now(),
        by,
        updateId,
        groupId,
      };
      run(ctx.db, "UPDATE projects SET expo_published = ? WHERE id = ?", JSON.stringify(saved), projectId);
      addHistory(ctx, {
        kind: "project_expo_published",
        summary: `「${preview.title}」を Expo Go に公開した（${preview.files}ファイル、${(preview.bytes / 1e6).toFixed(1)}MB、送り先：${preview.account} の ${preview.slug}）${removed === "failed" ? "。前に公開したものは削除できなかった" : ""}`,
        actorId: ceoId(ctx),
        departmentId: app.departmentId,
        projectId,
        runId: app.runId,
        device: by,
        data: { slug: preview.slug, account: preview.account, files: preview.files, bytes: preview.bytes, updateId },
      });
    },
  });
  return expoInfo(ctx, projectId);
}

/** 示した中身を送らずに捨てる。組み立ての途中ならやめる */
export async function dropExpo(ctx: Ctx, projectId: string): Promise<ExpoInfo> {
  await toolOf(ctx).drop(projectId);
  return expoInfo(ctx, projectId);
}

/** 公開をやめる（減らす操作のため、外部への送信の選び方にかかわらず行える。Q114） */
export async function stopExpo(ctx: Ctx, projectId: string): Promise<ExpoInfo> {
  const host = toolOf(ctx);
  const saved = publishedOf(ctx, projectId);
  if (!saved) throw new OperationError("公開していません", 409, true);
  const token = ctx.vault?.get(EXPO_TOKEN_KEY);
  if (!token || !accountRow(ctx))
    throw new OperationError(
      "Expo の接続がないため、AIDC からは公開をやめられません。Expo の接続を登録し直すか、Expo のサイトで削除してください",
      409,
    );
  await host.stop(projectId, token, saved.groupId);
  run(ctx.db, "UPDATE projects SET expo_published = '' WHERE id = ?", projectId);
  const r = latestRun(ctx.db, projectId);
  addHistory(ctx, {
    kind: "project_expo_stopped",
    summary: `「${saved.title}」の Expo Go への公開をやめた`,
    actorId: ceoId(ctx),
    departmentId: r?.department_id,
    projectId,
    runId: r?.id,
    device: remoteDevice(ctx),
    data: { slug: saved.slug, updateId: saved.updateId },
  });
  return expoInfo(ctx, projectId);
}
