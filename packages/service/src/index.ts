import { randomBytes } from "node:crypto";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { AgentConnector, ToolInstaller } from "@aidc/agent";
import {
  afterRestore,
  ChangeBus,
  Engine,
  type ExpoTool,
  type GithubDeps,
  type GodotChecks,
  type IosHost,
  type IphoneTool,
  type SecretVault,
  settingValue,
  type UnityChecks,
} from "@aidc/engine";
import type { BackupInfo, BackupReason, BackupsResponse, RestoreReport, ServiceConnection } from "@aidc/shared";
import {
  createBackup,
  DB_FILE,
  deleteBackup,
  findBackup,
  KEEP_AUTOMATIC,
  LATEST_SCHEMA_VERSION,
  listBackups,
  openStore,
  pruneBackups,
  restoreFiles,
  type Store,
} from "@aidc/store";
import { serve } from "@hono/node-server";
import { CLAUDE_VERSION_KEY, checkAgentVersion } from "./agent-check.ts";
import { createApp, type DataHost } from "./app.ts";
import { startNotifier } from "./notifier.ts";
import { vapidKeys } from "./push.ts";
import { type Tailscale, tailscale } from "./tailscale.ts";
import { type LatestRelease, startUpdateCheck } from "./update.ts";
import { type AppInstaller, createUpdater, type Updater } from "./updater.ts";

export { AGENT_CHECK_KEY, agentCheckOf, CLAUDE_VERSION_KEY } from "./agent-check.ts";
export { type AppDeps, type Client, createApp, type DataHost, DEVICE_COOKIE } from "./app.ts";
export { fakeTailscale, findTailscale, proxyOf, type Tailscale, tailscale, usedPorts } from "./tailscale.ts";
export {
  changesOf,
  fixedLatest,
  githubLatest,
  type LatestRelease,
  localLatest,
  RELEASES_PAGE,
  type Release,
  type ReleaseAsset,
  releaseOf,
  startUpdateCheck,
} from "./update.ts";
export { type AppInstaller, createUpdater, type Updater } from "./updater.ts";

export interface StartOptions {
  /** 利用者のデータ領域（SQLite・成果物を置く）。アプリ本体とは分ける */
  dataDir: string;
  agent: AgentConnector;
  appVersion: string;
  /** 0 なら空いている番号を使う */
  port?: number;
  /** 試験用の応答を再生するときの一連の流れの名前 */
  replayScenario?: string;
  /** 実際のAIの出力を記録するフォルダ */
  recordDir?: string;
  /** 初めて起動したときの初期データ（sample は試験・開発用の企画部も作る） */
  seed?: "empty" | "sample";
  /** 毎日の自動バックアップを確かめる間隔。0 なら作らない。既定は10分 */
  backupCheckMs?: number;
  /** スマホに配る画面（ビルドした apps/web の dist）。省略するとスマホには画面を配らない */
  webDir?: string;
  /** スマホからの接続に使う Tailscale。false なら使わない（試験） */
  tailscale?: Tailscale | false;
  /** スマホを登録しているとき、Tailscale の中継が消えていないかを確かめる間隔。0 なら確かめない。既定は1分 */
  mobileCheckMs?: number;
  /** 新しい版を確かめる先。省略すると確かめない（開発と試験） */
  latestRelease?: LatestRelease;
  /** アプリの取り込みと入れ替え（インストール版だけ）。省略するとアプリの中から更新できない */
  installer?: AppInstaller;
  /** 接続の認証情報の保存庫（Mac のキーチェーン）。省略すると接続を登録できない */
  vault?: SecretVault;
  /** iOS での確認の差し替え（試験用） */
  ios?: IosHost;
  /** Expo に公開する道具（試験では偽物。false なら届けない） */
  expo?: ExpoTool | false;
  /** iPhone に入れる道具（試験では偽物。false なら入れない） */
  iphone?: IphoneTool | false;
  /** Godot の確かめ（試験では偽物。false なら確かめない） */
  godot?: GodotChecks | false;
  /** Unity の確かめ（試験では偽物。false なら使わない） */
  unity?: UnityChecks | false;
  /** スキル・プラグイン・MCP を入れる・外す（試験では偽物。なければ接続先のもの。Q139） */
  toolInstaller?: ToolInstaller;
  /** GitHub の API と git の差し替え（試験用） */
  github?: GithubDeps;
}

export interface RunningService {
  connection: ServiceConnection;
  /** 復元で開き直すため、そのときどきの保存データと実行管理を返す */
  readonly store: Store;
  readonly engine: Engine;
  /** データ管理（バックアップと復元） */
  data: DataHost;
  /** アプリの中からの更新 */
  updater?: Updater;
  close(): Promise<void>;
}

/** 起動中の実行サービスの印（独立した復元処理が、動いている間に置き換えないため） */
export const PID_FILE = "service.pid";
/** AIDC が Tailscale の中継を設定した印（起動ごとに待ち受けの番号へ合わせ直す） */
const MOBILE_SERVE_FILE = "mobile-serve.json";

const DAY_MS = 24 * 60 * 60_000;

/** 保存データの移行に失敗したとき。理由と、更新の前のバックアップから戻す方法を示す */
export class MigrationError extends Error {
  constructor(
    message: string,
    readonly backup?: BackupInfo,
  ) {
    super(message);
  }
}

/** 実行サービスを起動する。自分のPCの中（127.0.0.1）だけで受け付ける */
export async function startService(opts: StartOptions): Promise<RunningService> {
  const dbPath = join(opts.dataDir, DB_FILE);
  const lastClaudeVersion = (db: Store["db"]) =>
    (db.prepare("SELECT value FROM settings WHERE key = ?").get(CLAUDE_VERSION_KEY) as { value: string } | undefined)
      ?.value ?? null;

  // 更新で保存データを移行する前に、必ずバックアップを作る（要件定義書 Q034）
  let updateBackup: BackupInfo | undefined;
  const open = () =>
    openStore(dbPath, undefined, {
      beforeMigrate: (db) => {
        updateBackup = createBackup({
          dataDir: opts.dataDir,
          db,
          reason: "update",
          appVersion: opts.appVersion,
          claudeCodeVersion: lastClaudeVersion(db),
        });
        pruneBackups(opts.dataDir);
      },
    });
  let store: Store;
  try {
    store = open();
  } catch (e) {
    throw migrationError(e, updateBackup);
  }

  const token = randomBytes(32).toString("base64url");
  let port = 0;
  const bus = new ChangeBus();
  const newEngine = (s: Store) =>
    new Engine({
      store: s,
      agent: opts.agent,
      dataDir: opts.dataDir,
      replayScenario: opts.replayScenario,
      recordDir: opts.recordDir,
      seed: opts.seed,
      bus,
      vault: opts.vault,
      github: opts.github,
      ios: opts.ios,
      expo: opts.expo,
      iphone: opts.iphone,
      godot: opts.godot,
      unity: opts.unity,
      toolInstaller: opts.toolInstaller,
    });
  let engine = newEngine(store);
  if (updateBackup) {
    const b = updateBackup;
    engine.recordData(
      "data_backup",
      `更新の前のバックアップを作り、保存データを版${b.schemaVersion}から版${store.schemaVersion()}に移行しました`,
      b,
    );
  }

  let restoring = false;
  const claudeVersion = async () => {
    const s = await opts.agent.status();
    return s.version ?? null;
  };
  const backup = async (reason: BackupReason): Promise<BackupInfo> => {
    const b = createBackup({
      dataDir: opts.dataDir,
      db: store.db,
      reason,
      appVersion: opts.appVersion,
      claudeCodeVersion: await claudeVersion().catch(() => null),
      mask: store.masker(),
    });
    pruneBackups(opts.dataDir);
    bus.emit({ topic: "data" });
    return b;
  };

  const data: DataHost = {
    dataDir: opts.dataDir,
    list: (): BackupsResponse => ({
      dataDir: opts.dataDir,
      backups: listBackups(opts.dataDir),
      keepAutomatic: KEEP_AUTOMATIC,
      schemaVersion: LATEST_SCHEMA_VERSION,
    }),
    backup: async (reason: "manual", device?: string) => {
      const b = await backup(reason);
      engine.recordData("data_backup", `バックアップを作りました（手動・${b.id}）`, b, device);
      return b;
    },
    remove: (id: string, device?: string) => {
      const ok = deleteBackup(opts.dataDir, id);
      if (ok) engine.recordData("data_backup_deleted", `バックアップを削除しました（${id}）`, { id }, device);
      return ok;
    },
    busy: () => restoring,
    find: (id: string) => findBackup(opts.dataDir, id),
    /**
     * バックアップから復元する。実行管理を止めて保存データを閉じ、置き換えてから開き直す（古い版なら移行する）。
     * 復元の直前の状態もバックアップに残す。開き直せなければ、復元の直前の状態に戻す
     */
    restore: async (id: string, note: { threadId?: string; request?: string; device?: string } = {}) => {
      if (restoring) throw new Error("復元の途中です");
      const target = findBackup(opts.dataDir, id);
      if (!target) throw new Error(`バックアップ「${id}」が見つかりません`);
      if (target.schemaVersion > LATEST_SCHEMA_VERSION) {
        throw new Error(
          `このバックアップの保存データの版（${target.schemaVersion}）は、このアプリの対応する版（${LATEST_SCHEMA_VERSION}）より新しいため復元できません`,
        );
      }
      restoring = true;
      try {
        const before = await backup("restore");
        // 端末の登録は復元の直前の状態を引き継ぐ（解除した端末を戻さない）
        const devices = store.db.prepare("SELECT * FROM devices").all() as Record<string, unknown>[];
        await engine.stop();
        store.close();
        try {
          restoreFiles(opts.dataDir, id, LATEST_SCHEMA_VERSION);
          store = openStore(dbPath);
        } catch (e) {
          // 戻せなかった。復元の直前の状態に戻して、元のとおり動かす
          restoreFiles(opts.dataDir, before.id, LATEST_SCHEMA_VERSION);
          store = openStore(dbPath);
          engine = newEngine(store);
          deps.store = store;
          deps.engine = engine;
          engine.setMcpUrl(`http://127.0.0.1:${port}/mcp`);
          throw e;
        }
        const status = await opts.agent.status().catch(() => undefined);
        const login =
          status && opts.agent.mode === "claude-code"
            ? {
                ok: status.available && status.loggedIn !== false,
                detail:
                  status.available && status.loggedIn !== false
                    ? "使えます"
                    : `${status.detail}。ターミナルで claude を起動してログインしてください`,
              }
            : undefined;
        const report: RestoreReport = afterRestore(
          { db: store.db, bus, dataDir: opts.dataDir, kick: () => {}, abortRun: () => {}, device: note.device },
          {
            report: {
              backup: target,
              before,
              schemaVersion: store.schemaVersion(),
              folders: target.folders,
              login,
            },
            threadId: note.threadId,
            request: note.request,
            devices,
          },
        );
        engine = newEngine(store);
        deps.store = store;
        deps.engine = engine;
        engine.setMcpUrl(`http://127.0.0.1:${port}/mcp`);
        bus.emit(
          { topic: "org" },
          { topic: "projects" },
          { topic: "messages" },
          { topic: "inbox" },
          { topic: "runs" },
          { topic: "settings" },
          { topic: "advisor" },
          { topic: "library" },
          { topic: "data" },
        );
        return report;
      } finally {
        restoring = false;
      }
    },
  };

  // スマホからの接続：Tailscale の中継の名前で届いた要求を、スマホからの要求として受け付ける。
  // 中継は利用者が「端末を追加」したときに設定し、以後は起動ごとに変わる待ち受けの番号に合わせ直す
  const ts = opts.tailscale === false ? undefined : (opts.tailscale ?? tailscale());
  const servedMark = join(opts.dataDir, MOBILE_SERVE_FILE);
  let mobileHost: string | null = null;
  const mobile = ts && {
    status: async () => {
      const s = await ts.status(port);
      mobileHost = s.host;
      return s;
    },
    stop: async () => {
      const s = await ts.unserve(port);
      if (!s.served) rmSync(servedMark, { force: true });
      return s;
    },
    prepare: async () => {
      const s = await ts.serve(port, existsSync(servedMark));
      mobileHost = s.host;
      if (s.served) writeFileSync(servedMark, JSON.stringify({ port, host: s.host, at: new Date().toISOString() }));
      return s;
    },
    tryRelay: ts.tryRelay,
    tryOrigins: ts.tryOrigins,
  };
  // スマホへの通知（CEOへの依頼とメンション）
  const pushKeys = vapidKeys(opts.dataDir);
  const notifier = startNotifier({
    db: () => store.db,
    subscribe: (fn) => bus.subscribe(fn),
    keys: pushKeys,
    paused: () => restoring,
  });
  // 新しい版のお知らせ（起動したときと1日に1回。設定で止めたら確かめない・示さない）
  const updateEnabled = () => settingValue(store.db, "app.updateCheck") === "1";
  const update =
    opts.latestRelease &&
    startUpdateCheck({
      appVersion: opts.appVersion,
      latest: opts.latestRelease,
      enabled: updateEnabled,
      onChange: () => bus.emit({ topic: "settings" }),
    });
  // 確かめるのを入れ直したときは、すぐに確かめる
  if (update) bus.subscribe((e) => e.topic === "settings" && void update.check());
  const updater =
    update && opts.installer
      ? createUpdater({
          appVersion: opts.appVersion,
          check: update,
          installer: opts.installer,
          running: () => engine.activity().running,
          onChange: () => bus.emit({ topic: "update" }),
        })
      : undefined;
  const deps = {
    update,
    updater,
    push: { publicKey: pushKeys.publicKey },
    store,
    engine,
    agent: opts.agent,
    appVersion: opts.appVersion,
    token,
    data,
    allowedHosts: () => [`127.0.0.1:${port}`, `localhost:${port}`],
    phoneHosts: () => (mobileHost ? [mobileHost] : []),
    mobile,
    webDir: opts.webDir,
  };
  const app = createApp(deps);
  const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const s = serve({ fetch: app.fetch, port: opts.port ?? 0, hostname: "127.0.0.1" }, () => resolve(s));
  });
  port = (server.address() as AddressInfo).port;
  engine.setMcpUrl(`http://127.0.0.1:${port}/mcp`);
  // 以前にスマホを登録していれば、中継をいまの待ち受けの番号に合わせ直す
  if (mobile && existsSync(servedMark))
    void mobile.prepare().catch((e) => console.error("[service] Tailscale の中継を合わせ直せませんでした", e));
  else if (mobile) void mobile.status().catch(() => {});
  // Tailscale のアプリが再起動すると、中継の設定が消えることがある。スマホを登録していれば時々確かめ、
  // 消えていれば設定し直す。ほかの用途の中継が 443 を使っていれば触れない（起動中は待ち受けの番号が変わらないため）
  const mobileCheckMs = opts.mobileCheckMs ?? 60_000;
  let keeping = false;
  const keepServed = async () => {
    if (!mobile || keeping || !existsSync(servedMark)) return;
    keeping = true;
    try {
      const s = await mobile.status();
      if (s.tailscale !== "running" || s.served || s.otherProxy || !existsSync(servedMark)) return;
      const r = await mobile.prepare();
      if (r.served) console.log("[service] 消えていた Tailscale の中継を設定し直しました");
      else if (r.problem) console.error(`[service] ${r.problem}`);
    } catch (e) {
      console.error("[service] Tailscale の中継を確認できませんでした", e);
    } finally {
      keeping = false;
    }
  };
  const mobileTimer = mobile && mobileCheckMs > 0 ? setInterval(() => void keepServed(), mobileCheckMs) : undefined;
  mobileTimer?.unref();
  const pidFile = join(opts.dataDir, PID_FILE);
  writeFileSync(pidFile, String(process.pid));

  // Claude Code の版が変わっていたら、接続を確かめて、設定 › アプリ と業務履歴に残す（要件定義書 Q034）
  void checkAgentVersion(
    opts.agent,
    () => store,
    () => engine,
  ).catch((e) => console.error("[service] Claude Code の版を確認できませんでした", e));

  // 毎日の自動バックアップ。最後のバックアップから1日たったら作る（作業中でも、その時点の一貫した写しを作る）
  const checkMs = opts.backupCheckMs ?? 10 * 60_000;
  const daily = async () => {
    if (restoring) return;
    const last = listBackups(opts.dataDir)[0];
    if (last && Date.now() - Date.parse(last.createdAt) < DAY_MS) return;
    try {
      const b = await backup("daily");
      engine.recordData("data_backup", `毎日の自動バックアップを作りました（${b.id}）`, b);
    } catch (e) {
      console.error("[service] 自動バックアップに失敗しました", e);
    }
  };
  const timer = checkMs > 0 ? setInterval(() => void daily(), checkMs) : undefined;
  timer?.unref();

  return {
    connection: { baseUrl: `http://127.0.0.1:${port}`, token },
    data,
    get store() {
      return store;
    },
    get engine() {
      return engine;
    },
    updater,
    close: async () => {
      update?.stop();
      if (timer) clearInterval(timer);
      if (mobileTimer) clearInterval(mobileTimer);
      notifier.stop();
      await engine.stop();
      await new Promise<void>((resolve) => {
        server.close(() => {
          store.close();
          if (existsSync(pidFile)) rmSync(pidFile, { force: true });
          resolve();
        });
        // 画面への知らせ（SSE）など開いたままの接続も閉じる
        (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
      });
    },
  };
}

function migrationError(e: unknown, backup: BackupInfo | undefined): Error {
  const reason = e instanceof Error ? e.message : String(e);
  if (!/移行|より新しい/.test(reason)) return e instanceof Error ? e : new Error(reason);
  const how = backup
    ? `\n\n更新の前のバックアップ（${backup.id}）を作ってあります。README の「バックアップからの復元」の手順で、アプリを使わずに戻せます。`
    : "";
  return new MigrationError(`${reason}${how}`, backup);
}
