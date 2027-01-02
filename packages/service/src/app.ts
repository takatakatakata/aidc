import { timingSafeEqual } from "node:crypto";
import { createReadStream, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, extname, join, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import type { AgentConnector } from "@aidc/agent";
import {
  acceptHeldTool,
  addAsset,
  addDocument,
  answerOpConfirm,
  appLinks,
  applicationsIn,
  approveDevice,
  assetShelf,
  assign,
  authenticateDevice,
  cancelAllPairings,
  cancelPairing,
  cancelProject,
  changeOwnAudience,
  changeProjectAssets,
  changeToolAudience,
  checkExpoAccount,
  checkGithub,
  checkHandle,
  chromeSetupView,
  claimPairing,
  claudeToolsView,
  closeNotice,
  commandUses,
  createDepartment,
  createFromDraft,
  createProject,
  createRole,
  createThread,
  decideRequest,
  deleteExpoAccount,
  deleteForever,
  deleteFormDraft,
  deleteGithub,
  deleteHistoryBefore,
  deleteProject,
  deleteRole,
  deleteSecret,
  deleteThread,
  deviceActive,
  deviceOf,
  diagnostics,
  dismiss,
  dissolveDepartment,
  documentDetail,
  documentsIn,
  dropExpo,
  type Engine,
  editEmployee,
  emptyTrash,
  endTry,
  executeProposal,
  expoAccountView,
  expoInfo,
  exportHistory,
  fenceOfProject,
  githubView,
  godotSetupView,
  hire,
  historyCountBefore,
  historyDetail,
  installIphone,
  installMasker,
  iphoneInfo,
  iphoneSetupView,
  libraryPlaces,
  listDevices,
  listFormDrafts,
  maskEverywhere,
  moveToTrash,
  notices,
  OperationError,
  opConfirms,
  opConfirmView,
  openTry,
  opRules,
  pairingStatus,
  passkeyOf,
  pauseProject,
  permissionRules,
  postCeoMessage,
  postToAdvisor,
  prepareExpo,
  projectDevices,
  projectDocuments,
  proposalOf,
  publishExpo,
  queries,
  type RuleAnswer,
  recordMcp,
  registerSecret,
  registerTokenSecret,
  removeAsset,
  removeTool,
  requestProject,
  restoreFailed,
  restoreFromTrash,
  restoreOpOf,
  resumeProject,
  retryThread,
  revokeDevice,
  revokeOpRule,
  safetyDevices,
  saveExpoAccount,
  saveFormDraft,
  saveGithub,
  saveOfficeLayout,
  savePermissionRules,
  scanLocalTools,
  searchHistory,
  secretsOf,
  sendTryNote,
  setCompanyTools,
  setDepartmentCapabilities,
  setForCeo,
  setPasskey,
  setProjectDevices,
  setProjectFence,
  setProjectPermissionMode,
  setProjectTrials,
  setPush,
  setRecurringApprovals,
  settingsOf,
  settingValue,
  startPairing,
  startRestoreProposal,
  startTry,
  stopExpo,
  type TryRelay,
  threadDetail,
  threads,
  toolInstalls,
  touchTry,
  trashCheck,
  trashItems,
  tryInfo,
  unassign,
  unitySetupView,
  updateAsset,
  updateCompany,
  updateDepartment,
  updateProject,
  updateRole,
  updateSettings,
  usageOf,
  versionFile,
  withdrawProposal,
} from "@aidc/engine";
import {
  type AgentStatus,
  type BackupInfo,
  type BackupsResponse,
  type ChangeEvent,
  DEVICE_KIND_LABEL,
  type DecisionInput,
  type DeviceKind,
  type HealthResponse,
  type MobileStatus,
  type OpScope,
  type RestoreReport,
  type RuleScope,
  type SetupResponse,
  type UpdateInfo,
} from "@aidc/shared";
import type { Store } from "@aidc/store";
import { type Context, Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { agentCheckOf } from "./agent-check.ts";
import type { Updater } from "./updater.ts";

/** 初回の案内を終えた印（設定の鍵） */
export const SETUP_DONE_KEY = "app.setupDone";
/** 新しい版のお知らせを閉じた版（設定の鍵） */
export const UPDATE_DISMISSED_KEY = "app.updateDismissed";

import {
  type Assertion,
  CHALLENGE_MS,
  newChallenge,
  verifyAssertion,
  verifyRegistration,
  WebAuthnError,
} from "./webauthn.ts";

/**
 * 操作元。PC（Electron のメインが合言葉を付けて中継）か、登録した端末（要件「スマホ・タブレットからの操作」）。
 * phone は「PC以外」の意味で、スマホとタブレットを含む。どちらかは device で分かる
 */
export type Client = { kind: "desktop" } | { kind: "phone"; deviceId: string; name: string; device: DeviceKind };

/** 業務履歴に残す端末の名前（スマホ・タブレットは端末の種類に登録した端末名を添える。例「タブレット（iPad）」） */
const deviceName = (c: Client) => (c.kind === "desktop" ? "PC" : `${DEVICE_KIND_LABEL[c.device]}（${c.name}）`);

/** スマホの端末の合言葉を入れるクッキー（HttpOnly・Secure・SameSite=Strict） */
export const DEVICE_COOKIE = "aidc_device";
const COOKIE_MAX_AGE = 400 * 24 * 60 * 60;

const cookieIn = (header: string | undefined, name: string) => {
  for (const part of (header ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return "";
};
const cookieOf = (c: Context, name: string) => cookieIn(c.req.header("cookie"), name);

/** スマホからつなげない理由（PCの画面に出す） */
const mobileProblem = (s: MobileStatus) =>
  s.tailscale === "missing"
    ? "Tailscale が入っていません。PCとスマホ・タブレットに入れて、同じアカウントでログインしてください"
    : s.tailscale === "stopped"
      ? "Tailscale が動いていません。PCの Tailscale を起動してログインしてください"
      : !s.https
        ? "Tailscale の管理画面で HTTPS 証明書を有効にしてください"
        : "Tailscale の中継を設定できませんでした";

/** 端末名の初期値（端末が送らなかったとき）。iPad の Safari は Mac と名乗るため、タブレットの Mac は iPad とする */
const defaultDeviceName = (ua: string, kind: unknown) =>
  /iPhone/.test(ua)
    ? "iPhone"
    : /iPad/.test(ua) || (kind === "tablet" && /Macintosh/.test(ua))
      ? "iPad"
      : /Android/.test(ua)
        ? "Android"
        : kind === "tablet"
          ? "タブレット"
          : "スマホ";

/** AI接続の状態を確かめ直すまでの時間（確かめるたびに claude を起動するため） */
const AGENT_STATUS_TTL_MS = 60_000;

/** データ管理（バックアップと復元）。実行サービスが持ち、復元では保存データと実行管理を開き直す */
export interface DataHost {
  dataDir: string;
  list(): BackupsResponse;
  backup(reason: "manual", device?: string): Promise<BackupInfo>;
  remove(id: string, device?: string): boolean;
  find(id: string): BackupInfo | undefined;
  restore(id: string, note?: { threadId?: string; request?: string; device?: string }): Promise<RestoreReport>;
  /** 復元の途中か（その間は操作を受け付けない） */
  busy(): boolean;
}

export interface AppDeps {
  store: Store;
  /** 新しい版のお知らせ。省略すると示さない */
  update?: { current(): UpdateInfo | null };
  /** アプリの中からの更新（インストール版だけ）。省略すると更新できない */
  updater?: Updater;
  agent: AgentConnector;
  appVersion: string;
  token: string;
  /** 実行管理。省略すると組織とプロジェクトの API は使えない（状態の確認だけ） */
  engine?: Engine;
  /** 受け付ける Host（DNSリバインディング対策）。省略時は確認しない */
  allowedHosts?: () => string[];
  /**
   * スマホから届く Host（tailscale serve の中継の名前、例 pc.tailnet.ts.net）。この Host の要求は、
   * PCの合言葉ではなく登録した端末の合言葉（クッキー）で受け付ける。中継を通ると送り元が 127.0.0.1 に見えるため Host で分ける
   */
  phoneHosts?: () => string[];
  /** スマホへの通知の送り手の公開鍵（画面がブラウザに渡す） */
  push?: { publicKey: string };
  /** スマホからの接続の準備（Tailscale の状態と中継）。省略すると QRコードに URL を入れない（試験） */
  mobile?: {
    status(): Promise<MobileStatus>;
    prepare(): Promise<MobileStatus>;
    stop(): Promise<MobileStatus>;
    /** プレビュー（Q122）のアプリをスマホに中継する口と、その住所の候補 */
    tryRelay?: TryRelay;
    tryOrigins?(host: string): string[];
  };
  /** スマホに配る画面（ビルドした apps/web の dist）。スマホの Host への /api 以外の GET で返す */
  webDir?: string;
  startedAt?: Date;
  /** データ管理。省略するとバックアップの API は使えない */
  data?: DataHost;
}

type Env = { Variables: { client: Client } };

const sameSecret = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * 実行サービスのAPI。画面の操作はすべてここを通す（要件定義書 Q096、技術構成）。
 * 入口は1つにし、誰の・どの端末からの操作かをここで確かめる。
 */
export function createApp(deps: AppDeps) {
  const startedAt = (deps.startedAt ?? new Date()).toISOString();
  const app = new Hono<Env>();
  let agentStatus: { at: number; status: Promise<AgentStatus> } | undefined;
  const agentStatusOf = (fresh = false) => {
    if (fresh || !agentStatus || Date.now() - agentStatus.at > AGENT_STATUS_TTL_MS) {
      agentStatus = { at: Date.now(), status: deps.agent.status() };
    }
    return agentStatus.status;
  };

  app.onError((err, c) => {
    if (err instanceof OperationError) {
      return c.json({ error: err.message, ...(err.stale && { stale: true }) }, err.status);
    }
    console.error("[service]", err);
    return c.json({ error: "実行サービスで問題が起きました" }, 500);
  });
  app.notFound((c) => c.json({ error: "見つかりません" }, 404));

  const hostOk = (c: Context) => {
    const hosts = deps.allowedHosts?.();
    return !hosts || hosts.includes(c.req.header("host") ?? "");
  };

  // AIDC の道具（MCP）。Claude Code の実行ごとに発行した合言葉で、誰の実行かを決める
  app.post("/mcp", async (c) => {
    if (!hostOk(c)) return c.json({ error: "許可されていない接続先です" }, 403);
    const auth = c.req.header("authorization") ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    if (!deps.engine || !token) return c.json({ error: "認証が必要です" }, 401);
    const body = await c.req.json().catch(() => undefined);
    const res = await deps.engine.handleMcp(token, body);
    if (!res.found) return c.json({ error: "認証が必要です" }, 401);
    if (res.response === undefined) return c.body(null, 202);
    return c.json(res.response);
  });
  app.get("/mcp", (c) => c.body(null, 405));

  // 社員の道具のフック（PreToolUse）。実行ごとの合言葉で、誰の実行かを決める（Q123）
  app.post("/hook", async (c) => {
    if (!hostOk(c)) return c.json({ error: "許可されていない接続先です" }, 403);
    const auth = c.req.header("authorization") ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    if (!deps.engine || !token) return c.json({ error: "認証が必要です" }, 401);
    const body = await c.req.json().catch(() => undefined);
    const res = await deps.engine.handleHook(token, body);
    if (!res.found) return c.json({ error: "認証が必要です" }, 401);
    return c.json(res.response ?? {});
  });

  const phoneHost = (c: Context) => (deps.phoneHosts?.() ?? []).includes(c.req.header("host") ?? "");
  const mobileEnabled = () => !deps.engine || settingValue(deps.engine.ctx.db, "mobile.enabled") === "1";
  const MOBILE_OFF = "スマホ・タブレットからの操作は止めています。PCの「設定 › モバイル」で有効にしてください";
  /** 端末の登録の途中（QRコードの読み取りと、PCの許可待ち）だけは、登録済みの合言葉なしで受け付ける */
  const PAIRING_PATHS = new Set(["/api/pair", "/api/pair/status"]);

  // スマホ・タブレットの本人確認（パスキー）。影響の大きい操作の前に求め、確認の結果はその操作1回にだけ使う
  const VERIFY_ROUTES = [
    /^\/api\/requests\/[^/]+\/decide$/,
    /^\/api\/projects\/[^/]+\/approvals$/,
    /^\/api\/projects\/[^/]+\/cancel$/,
    /^\/api\/proposals\/[^/]+\/execute$/,
    /^\/api\/projects\/[^/]+\/try\/return$/,
    // Expo に公開する（外の会社に預ける）。公開をやめるのは減らす操作のため求めない
    /^\/api\/projects\/[^/]+\/expo\/publish$/,
    // サンドボックスの外で動く操作と、通信先を足す操作を許す（Q123 (4)）。却下とサンドボックスの中の操作は求めない
    /^\/api\/op-confirms\/[^/]+\/allow-outside$/,
  ];
  const needsVerify = (c: Context) => c.req.method === "POST" && VERIFY_ROUTES.some((r) => r.test(c.req.path));
  /** 端末ごとの、いま有効な確認の問い（使ったら消す） */
  const challenges = new Map<string, { value: string; expires: number }>();
  const takeChallenge = (deviceId: string) => {
    const ch = challenges.get(deviceId);
    challenges.delete(deviceId);
    if (!ch || ch.expires < Date.now())
      throw new WebAuthnError("本人確認の期限が切れました。もう一度やり直してください");
    return ch.value;
  };
  /** スマホの画面の接続元。Tailscale の中継は https。試験でこのPCの *.localhost を使うときだけ http */
  const phoneOrigin = (c: Context) => {
    const host = c.req.header("host") ?? "";
    return `${/\.localhost:\d+$/.test(host) ? "http" : "https"}://${host}`;
  };
  const expectOf = (c: Context, deviceId: string) => {
    const host = c.req.header("host") ?? "";
    return { challenge: takeChallenge(deviceId), rpId: host.replace(/:\d+$/, ""), origin: phoneOrigin(c) };
  };
  const VERIFY_HEADER = "x-aidc-verify";

  // 操作の入口：Host と合言葉（トークン）を確かめ、操作元を決める
  app.use("/api/*", async (c, next) => {
    if (phoneHost(c)) {
      // スマホ：別のサイトからの書き込みを断り（Origin）、登録済みの端末の合言葉で操作元を決める
      const origin = c.req.header("origin");
      if (origin && origin !== phoneOrigin(c)) return c.json({ error: "許可されていない接続元です" }, 403);
      if (!mobileEnabled()) return c.json({ error: MOBILE_OFF, mobileOff: true }, 403);
      if (deps.data?.busy() && c.req.path !== "/api/health")
        return c.json({ error: "バックアップから復元しています。少し待ってからやり直してください" }, 503);
      if (PAIRING_PATHS.has(c.req.path)) return next();
      const device = deps.engine ? authenticateDevice(deps.engine.ctx.db, cookieOf(c, DEVICE_COOKIE)) : undefined;
      if (!device)
        return c.json(
          { error: "この端末は登録されていません。PCでQRコードを表示して登録してください", unpaired: true },
          401,
        );
      c.set("client", { kind: "phone", deviceId: device.id, name: device.name, device: device.kind });
      if (needsVerify(c) && deps.engine) {
        const key = passkeyOf(deps.engine.ctx.db, device.id);
        const mode = key ? "assert" : "register";
        const header = c.req.header(VERIFY_HEADER);
        if (!key || !header) return c.json({ error: "この操作の前に、パスキーで本人確認をします", verify: mode }, 401);
        try {
          const a = JSON.parse(Buffer.from(header, "base64url").toString("utf8")) as Assertion;
          verifyAssertion(a, key, expectOf(c, device.id));
        } catch (e) {
          const text = e instanceof WebAuthnError ? e.message : "本人確認の値が読めません";
          return c.json({ error: text, verify: mode }, 401);
        }
      }
      return next();
    }
    if (!hostOk(c)) {
      return c.json({ error: "許可されていない接続先です" }, 403);
    }
    const auth = c.req.header("authorization") ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    if (!token || !sameSecret(token, deps.token)) {
      return c.json({ error: "認証が必要です" }, 401);
    }
    c.set("client", { kind: "desktop" });
    if (deps.data?.busy() && c.req.path !== "/api/health") {
      return c.json({ error: "バックアップから復元しています。少し待ってからやり直してください" }, 503);
    }
    await next();
  });

  app.get("/api/health", async (c) => {
    const body: HealthResponse = {
      ok: true,
      appVersion: deps.appVersion,
      startedAt,
      store: { ok: true, schemaVersion: deps.store.schemaVersion() },
      agent: await agentStatusOf(true),
      agentCheck: agentCheckOf(deps.store),
    };
    return c.json(body);
  });

  // 設定 › アプリの接続テスト。Claude Code の導入とログインを確かめ直す（AIへの依頼はしないので利用枠を使わない）
  app.post("/api/agent/test", async (c) =>
    c.json({ ...(await agentStatusOf(true)), checkedAt: new Date().toISOString() }),
  );

  const engine = () => {
    if (!deps.engine) throw new OperationError("実行管理が起動していません", 409);
    return deps.engine;
  };
  const db = () => engine().ctx.db;
  /** 操作の文脈。業務履歴に、どの端末からの操作かを残す */
  const ctx = (c: Context<Env>) => ({ ...engine().ctx, device: deviceName(c.get("client")) });
  const json = async (c: Context) => (await c.req.json().catch(() => ({}))) as Record<string, unknown>;

  // 組織
  app.get("/api/org", (c) => c.json(queries.org(db())));
  // オフィスのレイアウト（部署の部屋と、メンバーの席）をまとめて保存する（Q133）
  app.put("/api/office/layout", async (c) => {
    saveOfficeLayout(ctx(c), (await json(c)) as never);
    return c.json(queries.org(db()));
  });

  // 人事 › 社員・新規雇用・社員の詳細と編集・解雇
  const employee = (c: Context<Env>, id: string) => {
    const e = queries.employeeDetail(db(), id);
    return e ? c.json(e) : c.json({ error: "社員が見つかりません" }, 404);
  };
  app.get("/api/employees/:id", (c) => employee(c, c.req.param("id")));
  app.post("/api/employees", async (c) => {
    const b = await json(c);
    const x = ctx(c);
    const id = createFromDraft(x, b?.draftId, "hire", () => hire(x, b as never));
    return c.json(queries.employeeDetail(db(), id), 201);
  });
  app.patch("/api/employees/:id", async (c) => {
    editEmployee(ctx(c), c.req.param("id"), (await json(c)) as never);
    return employee(c, c.req.param("id"));
  });
  app.post("/api/employees/:id/dismiss", async (c) => {
    dismiss(ctx(c), c.req.param("id"), (await json(c)).version);
    return employee(c, c.req.param("id"));
  });
  app.get("/api/handles/check", (c) => c.json(checkHandle(ctx(c), c.req.query("handle"), c.req.query("self"))));

  // 作成の下書き（Q106）。作成のAPIに draftId を付けると、作成と一緒にその下書きを消す
  app.get("/api/form-drafts", (c) => c.json(listFormDrafts(db(), c.req.query("kind"))));
  app.post("/api/form-drafts", async (c) => c.json(saveFormDraft(ctx(c), (await json(c)) as never), 201));
  app.put("/api/form-drafts/:id", async (c) =>
    c.json(saveFormDraft(ctx(c), (await json(c)) as never, c.req.param("id"))),
  );
  app.delete("/api/form-drafts/:id", async (c) => {
    deleteFormDraft(ctx(c), c.req.param("id"), (await json(c))?.version);
    return c.json({ ok: true });
  });

  // AIの案（相談役が作る。CEOが確認・編集してから登録する）
  app.post("/api/drafts/hire", async (c) => c.json(await engine().draftHire((await json(c)) as never)));
  app.post("/api/drafts/authority", async (c) => c.json(await engine().draftAuthority((await json(c)) as never)));

  // 人事 › 部署
  app.post("/api/departments", async (c) => {
    const b = await json(c);
    const x = ctx(c);
    const id = createFromDraft(x, b?.draftId, "department", () => createDepartment(x, b as never));
    return c.json(
      queries.org(db()).departments.find((d) => d.id === id),
      201,
    );
  });
  app.patch("/api/departments/:id", async (c) => {
    updateDepartment(ctx(c), c.req.param("id"), (await json(c)) as never);
    return c.json(queries.org(db()).departments.find((d) => d.id === c.req.param("id")));
  });
  app.post("/api/departments/:id/members", async (c) => {
    const b = await json(c);
    assign(ctx(c), c.req.param("id"), b.employeeIds, b.version, (b.capabilities ?? {}) as never);
    return c.json(queries.org(db()).departments.find((d) => d.id === c.req.param("id")));
  });
  // 部署の権限の一覧（人 × 権限）。変えた社員だけをまとめて保存する
  app.post("/api/departments/:id/capabilities", async (c) => {
    setDepartmentCapabilities(ctx(c), c.req.param("id"), (await json(c)) as never);
    return c.json(queries.org(db()));
  });
  app.post("/api/departments/:id/members/:employeeId/remove", async (c) => {
    unassign(ctx(c), c.req.param("id"), c.req.param("employeeId"), (await json(c)).version);
    return c.json(queries.org(db()).departments.find((d) => d.id === c.req.param("id")));
  });
  app.post("/api/departments/:id/dissolve", async (c) => {
    const b = await json(c);
    dissolveDepartment(ctx(c), c.req.param("id"), b.name, b.version, { docs: b.docs });
    return c.json(queries.org(db()).departments.find((d) => d.id === c.req.param("id")));
  });

  // 人事 › 役割
  app.get("/api/roles", (c) => c.json(queries.roles(db())));
  app.get("/api/roles/:id", (c) => {
    const r = queries.role(db(), c.req.param("id"));
    return r ? c.json(r) : c.json({ error: "役割が見つかりません" }, 404);
  });
  app.post("/api/roles", async (c) => {
    const id = createRole(ctx(c), (await json(c)) as never);
    return c.json(queries.role(db(), id), 201);
  });
  app.patch("/api/roles/:id", async (c) => {
    updateRole(ctx(c), c.req.param("id"), (await json(c)) as never);
    return c.json(queries.role(db(), c.req.param("id")));
  });
  app.delete("/api/roles/:id", async (c) => {
    deleteRole(ctx(c), c.req.param("id"), (await json(c)).version);
    return c.json({ ok: true });
  });

  // 設定 › 会社
  app.post("/api/company", async (c) => {
    updateCompany(ctx(c), (await json(c)) as never);
    return c.json(queries.org(db()).company);
  });

  // プロジェクト
  app.get("/api/projects", (c) => c.json(queries.projects(db())));
  app.post("/api/projects", async (c) => {
    const b = await json(c);
    const x = ctx(c);
    const id = createFromDraft(x, b?.draftId, "project", () => createProject(x, b as never));
    return c.json(queries.project(db(), id), 201);
  });
  app.get("/api/projects/:id", (c) => {
    const p = queries.project(db(), c.req.param("id"));
    return p ? c.json(p) : c.json({ error: "プロジェクトが見つかりません" }, 404);
  });
  app.patch("/api/projects/:id", async (c) => {
    updateProject(ctx(c), c.req.param("id"), (await json(c)) as never);
    return c.json(queries.project(db(), c.req.param("id")));
  });
  app.delete("/api/projects/:id", async (c) => {
    const b = await json(c);
    deleteProject(ctx(c), c.req.param("id"), b.version, { trashDocs: b.trashDocs });
    return c.json({ ok: true });
  });
  // 削除の確認画面：このプロジェクトの資料と、ゴミ箱に移せない資料
  app.get("/api/projects/:id/documents", (c) => c.json(projectDocuments(db(), c.req.param("id"))));
  app.post("/api/projects/:id/request", async (c) => {
    const b = await json(c);
    requestProject(ctx(c), c.req.param("id"), b.departmentId, b.version);
    return c.json(queries.project(db(), c.req.param("id")));
  });

  // プレビュー（Q122）。PCでは分けた窓で、スマホ・タブレットでは画面の枠の中で開く
  app.get("/api/projects/:id/try", (c) => c.json(tryInfo(ctx(c), c.req.param("id"))));
  app.post("/api/projects/:id/try", async (c) =>
    c.json(startTry(ctx(c), c.req.param("id"), (await json(c)).index), 201),
  );
  app.delete("/api/projects/:id/try", async (c) => {
    return c.json(await endTry(ctx(c), c.req.param("id")));
  });
  // スマホ・タブレットで開く住所。配る口は、開いた間だけ作り、登録した端末にだけ返す
  const openOnPhone = async (c: Context<Env>, id: string) => {
    const relay = deps.mobile?.tryRelay;
    const client = c.get("client");
    if (client.kind !== "phone" || !relay) throw new OperationError("スマホ・タブレットから開いてください", 404);
    const enabled = (id: string | undefined) => (id && mobileEnabled() && deviceActive(db(), id) ? id : undefined);
    try {
      return await openTry(ctx(c), id, {
        relay,
        device: client.deviceId,
        aidc: phoneOrigin(c),
        cookieOf: (req) => cookieIn(req.headers.cookie, DEVICE_COOKIE),
        gate: {
          device: (cookie) => enabled(cookie ? authenticateDevice(db(), cookie)?.id : undefined),
          active: (id) => Boolean(enabled(id)),
          watch: (fn) => engine().bus.subscribe((e) => (e.topic === "devices" || e.topic === "settings") && fn()),
        },
      });
    } catch (e) {
      if (e instanceof OperationError) throw e;
      console.error("[service] プレビューを中継できませんでした", e);
      throw new OperationError(`スマホで開く準備ができませんでした：${(e as Error).message}`, 409);
    }
  };
  app.post("/api/projects/:id/try/open", async (c) => {
    const { url, key } = await openOnPhone(c, c.req.param("id"));
    return c.json({ url, key });
  });
  // 同じサーバーにつなぐ、iPhone・iPad のアプリを開くリンク（その端末の鍵を含む）
  app.post("/api/projects/:id/try/app", async (c) => {
    const id = c.req.param("id");
    const { app: address } = await openOnPhone(c, id);
    if (!address) throw new OperationError("サーバーが要るアプリのプレビューではありません", 409);
    return c.json(appLinks(ctx(c), id, address));
  });
  app.post("/api/projects/:id/try/touch", (c) => {
    touchTry(ctx(c), c.req.param("id"));
    return c.json({ ok: true });
  });
  app.post("/api/projects/:id/try/note", async (c) => {
    const { text, shot, log } = await json(c);
    sendTryNote(ctx(c), c.req.param("id"), { text, shot, log });
    return c.json({ ok: true }, 201);
  });
  // 完了の承認を差し戻す指摘として送る（完了の承認と同じく、スマホでは本人確認を求める）
  app.post("/api/projects/:id/try/return", async (c) => {
    const { text, shot, log, approval } = await json(c);
    if (!approval || typeof approval !== "object") throw new OperationError("差し戻す承認が指定されていません");
    sendTryNote(ctx(c), c.req.param("id"), { text, shot, log, approval });
    return c.json({ ok: true }, 201);
  });

  // Expo Go に届ける（Q122 (8)）。組み立てて送るものを示し、CEO が承認すると公開する
  app.get("/api/projects/:id/expo", (c) => c.json(expoInfo(ctx(c), c.req.param("id"))));
  app.post("/api/projects/:id/expo/prepare", (c) => c.json(prepareExpo(ctx(c), c.req.param("id")), 201));
  app.post("/api/projects/:id/expo/publish", async (c) =>
    c.json(publishExpo(ctx(c), c.req.param("id"), (await json(c)).preview)),
  );
  app.delete("/api/projects/:id/expo/job", async (c) => c.json(await dropExpo(ctx(c), c.req.param("id"))));
  app.delete("/api/projects/:id/expo", async (c) => c.json(await stopExpo(ctx(c), c.req.param("id"))));

  // iPhone に入れる（Q122 (9)）。社員が組み立てたアプリを、AIDC が署名してつないだ iPhone に入れる（PCでだけ）
  app.get("/api/projects/:id/iphone", (c) => c.json(iphoneInfo(ctx(c), c.req.param("id"))));
  app.post("/api/projects/:id/iphone", async (c) => {
    pcOnlyRoute(c, "iPhone へのインストール");
    const b = await json(c);
    return c.json(await installIphone(ctx(c), c.req.param("id"), b.index, b.device), 201);
  });
  // 部署が実機で確かめるときに使ってよい端末（Q128）。変えるのはPCだけ（CEO の決定）
  app.put("/api/projects/:id/devices", async (c) => {
    pcOnlyRoute(c, "実機を使う端末の変更");
    setProjectDevices(ctx(c), c.req.param("id"), (await json(c)).devices);
    return c.json(queries.project(db(), c.req.param("id")));
  });

  // 中断・再開・中止（PCとスマホから同時に操作されうるため、プロジェクトの版を確かめる）
  app.post("/api/projects/:id/pause", async (c) => {
    pauseProject(ctx(c), c.req.param("id"), (await json(c)).version);
    return c.json(queries.project(db(), c.req.param("id")));
  });
  app.post("/api/projects/:id/resume", async (c) => {
    resumeProject(ctx(c), c.req.param("id"), (await json(c)).version);
    return c.json(queries.project(db(), c.req.param("id")));
  });
  // 定期プロジェクトの承認段階と完了承認の変更
  app.post("/api/projects/:id/approvals", async (c) => {
    setRecurringApprovals(ctx(c), c.req.param("id"), (await json(c)) as never);
    return c.json(queries.project(db(), c.req.param("id")));
  });
  app.post("/api/projects/:id/cancel", async (c) => {
    const b = await json(c);
    cancelProject(ctx(c), c.req.param("id"), b.version, b.reason);
    return c.json(queries.project(db(), c.req.param("id")));
  });

  // 利用枠
  app.get("/api/usage", async (c) => c.json(usageOf(db(), await agentStatusOf())));

  // 設定（Claude Code・実行管理など）。版が古い保存は断る
  app.get("/api/settings", (c) => c.json(settingsOf(db())));
  // 設定 › 権限の送信先の一覧（承認済みの外部サービス）
  app.get("/api/access/safety", (c) => c.json(safetyDevices(db())));
  app.post("/api/settings", async (c) => {
    const b = await json(c);
    const before = settingsOf(db()).values["data.maskPatterns"];
    const res = updateSettings(
      ctx(c),
      { values: b.values as Record<string, unknown>, version: b.version },
      { device: deviceName(c.get("client")) },
    );
    // 決まった形を伏せる設定を変えたら伏せ方を付け直す。伏せるようにしたときは、保存済みのものからも伏せる
    const after = res.values["data.maskPatterns"];
    if (after !== before) {
      installMasker(deps.store);
      if (after === "1") maskEverywhere(deps.store, engine().ctx.dataDir);
    }
    return c.json(res);
  });

  /** PCでだけ行う操作（入口で決めた操作元を見て断る。要件「スマホからの操作」） */
  const pcOnlyRoute = (c: Context<Env>, what: string) => {
    if (c.get("client").kind !== "desktop") throw new OperationError(`${what}はPCで行います`, 403);
  };

  // 初回の案内（PCでだけ。要件定義書 Q011）。Claude Code の導入とログイン、作業フォルダの選択を案内する。
  // 閉じたら終えたことにし、設定 › 初回設定手順から開き直せる。部署がすでにある会社（更新した利用者）には出さない
  app.get("/api/setup", async (c) => {
    pcOnlyRoute(c, "初回の案内");
    const departments = (db().prepare("SELECT count(*) AS n FROM departments").get() as { n: number }).n;
    const body: SetupResponse = {
      done: deps.store.getSetting(SETUP_DONE_KEY) === "1" || departments > 0,
      agent: await agentStatusOf(true),
      dataDir: engine().ctx.dataDir,
    };
    return c.json(body);
  });
  // 新しい版のお知らせ（GitHub の最新リリースの版番号だけを確かめた結果）。閉じた版は、次の新しい版が出るまで示さない
  app.get("/api/update", (c) => {
    const u = deps.update?.current() ?? null;
    return c.json({
      update: u && deps.store.getSetting(UPDATE_DISMISSED_KEY) !== u.latest ? u : null,
      result: deps.updater?.result() ?? null,
    });
  });
  // アプリの中からの更新（PCでだけ。要件定義書 Q011）：確かめる、取り込む、再起動して入れ替える
  const updater = (c: Context<Env>) => {
    pcOnlyRoute(c, "アップデート");
    if (!deps.updater) throw new OperationError("開発用に起動しているため、アップデートは使えません", 409);
    return deps.updater;
  };
  const updateVersion = async (c: Context<Env>) => {
    const { version } = await json(c);
    if (typeof version !== "string" || !version) throw new OperationError("更新する版がありません", 400);
    return version;
  };
  app.get("/api/update/status", (c) => c.json(updater(c).status()));
  app.post("/api/update/check", async (c) => c.json(await updater(c).check()));
  app.post("/api/update/download", async (c) => c.json(updater(c).download(await updateVersion(c))));
  app.post("/api/update/install", async (c) => c.json(updater(c).install(await updateVersion(c))));
  app.post("/api/update/result/dismiss", (c) => {
    updater(c).dismissResult();
    return c.json({ result: null });
  });
  app.post("/api/update/dismiss", async (c) => {
    const { version } = await json(c);
    if (typeof version !== "string" || !version) throw new OperationError("閉じるお知らせの版がありません", 400);
    deps.store.setSetting(UPDATE_DISMISSED_KEY, version);
    deps.engine?.bus.emit({ topic: "settings" });
    return c.json({ update: null });
  });
  app.post("/api/setup/done", (c) => {
    pcOnlyRoute(c, "初回の案内");
    deps.store.setSetting(SETUP_DONE_KEY, "1");
    return c.json({ done: true });
  });

  // 設定 › モバイル（PCでだけ）：端末の一覧、登録用のQRコード、登録の許可・取りやめ、解除
  app.get("/api/devices", (c) => {
    pcOnlyRoute(c, "スマホ・タブレットからの操作の設定");
    return c.json(listDevices(db()));
  });
  app.get("/api/mobile", async (c) => {
    pcOnlyRoute(c, "スマホ・タブレットからの操作の設定");
    return c.json(deps.mobile ? await deps.mobile.status() : null);
  });
  // スマホからの受け付けをやめる（Tailscale の中継を外す。登録した端末は残し、「端末を追加」で再開する）
  app.post("/api/mobile/stop", async (c) => {
    pcOnlyRoute(c, "スマホ・タブレットからの操作の設定");
    if (!deps.mobile) throw new OperationError("この起動のしかたでは、スマホ・タブレットからの操作を使えません", 409);
    const s = await deps.mobile.stop();
    if (s.problem) throw new OperationError(s.problem, 409);
    cancelAllPairings(ctx(c));
    // プレビューは別の口で中継しているので、そちらも閉じる（Q122 (7)・(13)）
    await ctx(c).tryouts?.closeRemote();
    return c.json(s);
  });
  app.post("/api/devices/pairings", async (c) => {
    pcOnlyRoute(c, "端末の登録");
    // QRコードを出す前に、スマホから届くよう Tailscale の中継を整える
    let url = "";
    if (deps.mobile) {
      const s = await deps.mobile.prepare();
      if (!s.served || !s.url) throw new OperationError(s.problem ?? mobileProblem(s), 409);
      url = s.url;
    }
    const p = startPairing(ctx(c));
    return c.json({ ...p, url: url && `${url}#pair=${p.code}` }, 201);
  });
  app.post("/api/devices/:id/approve", async (c) =>
    c.json(approveDevice(ctx(c), c.req.param("id"), (await json(c)).version)),
  );
  app.delete("/api/devices/:id/pairing", (c) => {
    cancelPairing(ctx(c), c.req.param("id"));
    return c.json({ ok: true });
  });
  app.post("/api/devices/:id/revoke", async (c) =>
    c.json(revokeDevice(ctx(c), c.req.param("id"), (await json(c)).version)),
  );

  // スマホ：QRコードを読み取って登録を申し込み、PCの許可を待つ。合言葉はクッキーで渡す（画面のスクリプトからは読めない）
  app.post("/api/pair", async (c) => {
    if (!phoneHost(c)) throw new OperationError("スマホ・タブレットから登録してください", 404);
    const b = await json(c);
    const ua = c.req.header("user-agent") ?? "";
    const name = typeof b.name === "string" && b.name.trim() ? b.name : defaultDeviceName(ua, b.kind);
    const { device, token } = claimPairing(engine().ctx, { code: b.code, name, kind: b.kind, userAgent: ua });
    c.header(
      "set-cookie",
      `${DEVICE_COOKIE}=${token}; Path=/; Max-Age=${COOKIE_MAX_AGE}; HttpOnly; Secure; SameSite=Strict`,
    );
    return c.json(device, 201);
  });
  app.get("/api/pair/status", (c) => {
    const d = phoneHost(c) ? pairingStatus(db(), cookieOf(c, DEVICE_COOKIE)) : undefined;
    if (!d) throw new OperationError("登録の申し込みが見つかりません。PCでQRコードを表示し直してください", 404);
    return c.json(d);
  });
  // スマホ：この端末（設定 › この端末）
  app.get("/api/devices/me", (c) => {
    const cl = c.get("client");
    const d = cl.kind === "phone" ? deviceOf(db(), cl.deviceId) : undefined;
    if (!d) throw new OperationError("スマホ・タブレットから開いてください", 404);
    return c.json(d);
  });

  // スマホ：通知の受け先の登録と解除（設定 › この端末 の「通知を受け取る」）
  app.get("/api/devices/me/push", (c) => {
    if (c.get("client").kind !== "phone" || !deps.push)
      throw new OperationError("スマホ・タブレットから開いてください", 404);
    return c.json({ publicKey: deps.push.publicKey });
  });
  app.put("/api/devices/me/push", async (c) => {
    const cl = c.get("client");
    if (cl.kind !== "phone") throw new OperationError("通知の受け先は、スマホ・タブレットから登録します", 403);
    return c.json(setPush(ctx(c), cl.deviceId, (await json(c)) as never));
  });
  app.delete("/api/devices/me/push", (c) => {
    const cl = c.get("client");
    if (cl.kind !== "phone") throw new OperationError("通知の受け先は、スマホ・タブレットから外します", 403);
    return c.json(setPush(ctx(c), cl.deviceId, null));
  });
  // スマホ：本人確認の問い。鍵がなければ登録の、あれば確認の問いを返す
  app.get("/api/devices/me/passkey/options", (c) => {
    const cl = c.get("client");
    const d = cl.kind === "phone" ? deviceOf(db(), cl.deviceId) : undefined;
    if (cl.kind !== "phone" || !d) throw new OperationError("スマホ・タブレットから開いてください", 404);
    const key = passkeyOf(db(), cl.deviceId);
    const value = newChallenge();
    challenges.set(cl.deviceId, { value, expires: Date.now() + CHALLENGE_MS });
    return c.json({
      mode: key ? "assert" : "register",
      challenge: value,
      rpId: (c.req.header("host") ?? "").replace(/:\d+$/, ""),
      userId: Buffer.from(cl.deviceId).toString("base64url"),
      userName: d.name,
      credentialId: key?.credentialId ?? null,
    });
  });
  // スマホ：本人確認の鍵を登録する（まだ鍵がない端末だけ）
  app.post("/api/devices/me/passkey", async (c) => {
    const cl = c.get("client");
    if (cl.kind !== "phone") throw new OperationError("パスキーは、スマホ・タブレットから登録します", 403);
    if (passkeyOf(db(), cl.deviceId))
      throw new OperationError(
        "この端末には本人確認の鍵がすでにあります。作り直すには、PCで登録を解除して登録し直してください",
        409,
      );
    let key: { credentialId: string; publicKey: string };
    try {
      key = verifyRegistration((await json(c)) as never, expectOf(c, cl.deviceId));
    } catch (e) {
      if (e instanceof WebAuthnError) throw new OperationError(e.message, 400);
      throw e;
    }
    return c.json(setPasskey(ctx(c), cl.deviceId, key), 201);
  });

  // 設定 › データ：バックアップの一覧と手動のバックアップ（PCでだけ行う）
  const data = () => {
    if (!deps.data) throw new OperationError("データの操作が使えません", 409);
    return deps.data;
  };
  app.get("/api/data/backups", (c) => c.json(data().list()));
  app.post("/api/data/backups", async (c) => {
    pcOnlyRoute(c, "バックアップ");
    return c.json(await data().backup("manual", deviceName(c.get("client"))), 201);
  });
  app.delete("/api/data/backups/:id", (c) => {
    pcOnlyRoute(c, "バックアップの削除");
    if (!data().remove(c.req.param("id"), deviceName(c.get("client"))))
      throw new OperationError("バックアップが見つかりません", 404);
    return c.json({ ok: true });
  });

  // 設定 › ツールの GitHub（PCでだけ。要件 Q112）。トークンは保存庫（キーチェーン）に置き、画面には前後の数文字だけを返す
  // 見るだけならスマホからも（社員・部署の権限の表示に使う）。トークンは返さない
  app.get("/api/connections/github", (c) => c.json(githubView(ctx(c))));
  app.post("/api/connections/github", async (c) => {
    pcOnlyRoute(c, "接続の設定");
    const x = ctx(c);
    return c.json(saveGithub(x, await json(c), registerTokenSecret(x, deps.store)));
  });
  app.post("/api/connections/github/check", async (c) => {
    pcOnlyRoute(c, "接続の設定");
    return c.json(await checkGithub(ctx(c)));
  });
  app.delete("/api/connections/github", (c) => {
    pcOnlyRoute(c, "接続の設定");
    deleteGithub(ctx(c));
    return c.json({ ok: true });
  });

  // 設定 › ツールの Expo（PCでだけ。Q112）。社員には使わせない。トークンは保存庫に置き、前後の数文字だけを返す
  app.get("/api/connections/expo", (c) => c.json(expoAccountView(ctx(c))));
  app.post("/api/connections/expo", async (c) => {
    pcOnlyRoute(c, "接続の設定");
    const x = ctx(c);
    return c.json(
      await saveExpoAccount(x, await json(c), (token) => {
        try {
          registerSecret(x, deps.store, { name: "Expo のトークン", value: token });
        } catch (e) {
          if (!(e instanceof OperationError) || !/すでに登録/.test(e.message)) throw e;
        }
      }),
    );
  });
  app.post("/api/connections/expo/check", async (c) => {
    pcOnlyRoute(c, "接続の設定");
    return c.json(await checkExpoAccount(ctx(c)));
  });
  // 設定 › ツールの「iPhone・iPad の実機」の状態（Q122 (9)）。名前・ID は返さない
  app.get("/api/connections/iphone", async (c) => c.json(await iphoneSetupView(ctx(c), c.req.query("fresh") === "1")));
  // 設定 › ツールの「Godot」（Q122 (10)）：CEO が入れた Godot の状態と、AIDC のスキル「godot」の中身
  app.get("/api/connections/chrome", (c) => c.json(chromeSetupView()));
  app.get("/api/connections/godot", async (c) => c.json(await godotSetupView(ctx(c), c.req.query("fresh") === "1")));
  // 設定 › ツールの「Unity」（Q122 (11)）
  app.get("/api/connections/unity", (c) => c.json(unitySetupView(ctx(c), c.req.query("fresh") === "1")));
  app.delete("/api/connections/expo", (c) => {
    pcOnlyRoute(c, "接続の設定");
    deleteExpoAccount(ctx(c));
    return c.json({ ok: true });
  });

  // 設定 › ツールの「iOS シミュレーター」（Q119）：要るものの状態。Expo Go は、CEOがPCでボタンを押したときだけ取る
  const ios = (c: Context<Env>) => {
    const host = ctx(c).ios;
    if (!host) throw new OperationError("iOS での確認を使えません", 404);
    return host;
  };
  app.get("/api/ios", async (c) => c.json(await ios(c).status(c.req.query("fresh") === "1")));
  app.post("/api/ios/expo-go", async (c) => {
    pcOnlyRoute(c, "Expo Go の取り込み");
    const s = await ios(c).download();
    engine().recordData(
      "ios_expo_go",
      `Expo Go ${s.expoGoVersion} を Expo の配布元から取り始めました`,
      { version: s.expoGoVersion, source: s.expoGoSource },
      deviceName(c.get("client")),
    );
    return c.json(s);
  });

  // 設定 › データ：機密値の登録（値そのものは保存しない）、業務履歴の出力と削除、診断ログ
  app.get("/api/data/secrets", (c) => c.json(secretsOf(db())));
  app.post("/api/data/secrets", async (c) => {
    pcOnlyRoute(c, "機密値の登録");
    return c.json(registerSecret(ctx(c), deps.store, await json(c)), 201);
  });
  app.delete("/api/data/secrets/:id", (c) => {
    pcOnlyRoute(c, "機密値の削除");
    deleteSecret(ctx(c), deps.store, c.req.param("id"));
    return c.json({ ok: true });
  });
  app.get("/api/data/history/export", (c) => {
    const q = c.req.query();
    return c.json(
      exportHistory(db(), {
        from: q.from || undefined,
        to: q.to || undefined,
        category: q.category || undefined,
        departmentId: q.departmentId || undefined,
        format: q.format,
      }),
    );
  });
  app.get("/api/data/history/count", (c) => c.json({ count: historyCountBefore(db(), c.req.query("before") ?? "") }));
  app.post("/api/data/history/delete", async (c) => {
    pcOnlyRoute(c, "業務履歴の削除");
    const before = (await json(c)).before;
    return c.json({ deleted: deleteHistoryBefore(ctx(c), typeof before === "string" ? before : "") });
  });
  app.get("/api/data/diagnostics", async (c) =>
    c.json(
      diagnostics(db(), {
        appVersion: deps.appVersion,
        agent: await agentStatusOf(),
        dataDir: deps.data?.dataDir ?? "",
        backups: (deps.data?.list().backups ?? []).map((b) => ({
          id: b.id,
          reason: b.reason,
          schemaVersion: b.schemaVersion,
          bytes: b.counts.bytes,
        })),
      }),
    ),
  );

  // 記録 › 業務履歴
  app.get("/api/history/:id", (c) => {
    const id = Number(c.req.param("id"));
    const d = Number.isInteger(id) ? historyDetail(db(), id) : undefined;
    return d ? c.json(d) : c.json({ error: "記録が見つかりません（保存期間を過ぎて消えた可能性があります）" }, 404);
  });
  app.get("/api/history", (c) => {
    const q = c.req.query();
    const num = (v?: string) => (v && /^\d+$/.test(v) ? Number(v) : undefined);
    return c.json(
      searchHistory(db(), {
        departmentId: q.departmentId || undefined,
        projectId: q.projectId || undefined,
        employeeId: q.employeeId || undefined,
        category: q.category || undefined,
        hideRuns: q.runs === "0",
        q: q.q || undefined,
        before: num(q.before),
        limit: num(q.limit),
      }),
    );
  });

  // CEOへの依頼（受信箱）
  app.get("/api/inbox", (c) => c.json(queries.requests(db())));

  // 権限プロンプトと権限モード（Q123）
  app.get("/api/op-confirms", (c) => c.json(opConfirms(db(), { projectId: c.req.query("projectId") || undefined })));
  const ruleAnswer = (v: unknown): RuleAnswer | undefined => {
    if (v === undefined || v === null) return undefined;
    const r = v as { kind?: unknown; to?: unknown; rules?: unknown };
    if (r.kind === "allow") return { kind: "allow" };
    if (r.kind !== "add" || !Array.isArray(r.rules)) throw new OperationError("許可ルールの形が正しくありません");
    return {
      kind: "add",
      to: r.to === "employee" ? "employee" : "project",
      rules: r.rules.map((x) => ({ command: String(x?.command ?? ""), pattern: String(x?.pattern ?? "") })),
    };
  };
  const answerOp = async (c: Context<Env>, outside: boolean) => {
    const b = await json(c);
    const id = c.req.param("id") ?? "";
    const allow = b.allow === true;
    const view = opConfirmView(db(), id);
    if (!view) throw new OperationError("確認が見つかりません", 404);
    // サンドボックスの外で動く操作を許すときは、スマホでは本人確認を求める（本人確認の付いた入口だけで受け付ける）
    if (allow && (view.unsandboxed || view.domains.length > 0) && !outside && c.get("client").kind !== "desktop")
      throw new OperationError(
        "サンドボックスの外で動く操作と、通信先を足す操作の許可は、本人確認をしてから行います",
        403,
      );
    // 許可ルールを一緒に変えるのは、制限を緩める変更なので PC だけで行う（Q135 (6)）
    const rule = allow ? ruleAnswer(b.rule) : undefined;
    if (rule) pcOnlyRoute(c, "許可ルールへの追加");
    return c.json(
      answerOpConfirm(ctx(c), id, {
        rule,
        version: Number(b.version),
        allow,
        scope: typeof b.scope === "string" ? (b.scope as OpScope) : undefined,
        comment: typeof b.comment === "string" ? b.comment : "",
      }),
    );
  };
  app.post("/api/op-confirms/:id/answer", (c) => answerOp(c, false));
  app.post("/api/op-confirms/:id/allow-outside", (c) => answerOp(c, true));
  app.get("/api/projects/:id/op-rules", (c) => c.json(opRules(db(), c.req.param("id"))));
  app.delete("/api/op-rules/:id", (c) => {
    revokeOpRule(ctx(c), c.req.param("id"));
    return c.json({ ok: true });
  });
  app.put("/api/projects/:id/permission-mode", async (c) => {
    const b = await json(c);
    const mode = typeof b.mode === "string" ? b.mode : "";
    // Manual（毎回CEOに聞く）へ狭めるのはスマホからも行える。広げる・既定に戻すのはPCで行う
    if (mode !== "ask") pcOnlyRoute(c, "権限モードを広げる操作");
    setProjectPermissionMode(ctx(c), c.req.param("id"), mode);
    return c.json(queries.project(db(), c.req.param("id")));
  });
  // 設定 › ツール › スキル・プラグイン・MCP（Q125）。スキルとプラグインは開くたびに探し直す。MCP は CEO が探すときだけ
  app.get("/api/claude-tools", async (c) => {
    scanLocalTools(ctx(c), { plugins: await deps.agent.listPlugins?.() });
    return c.json(claudeToolsView(db()));
  });
  app.post("/api/claude-tools/scan", async (c) => {
    pcOnlyRoute(c, "スキル・プラグイン・MCP を探す操作");
    scanLocalTools(ctx(c), { plugins: await deps.agent.listPlugins?.() });
    recordMcp(ctx(c), await deps.agent.listMcp?.());
    return c.json(claudeToolsView(db()));
  });
  app.put("/api/claude-tools", async (c) => {
    pcOnlyRoute(c, "社員に許可する道具の変更");
    const b = await json(c);
    setCompanyTools(ctx(c), { allowed: b.allowed, off: b.off, version: Number(b.version) });
    return c.json(claudeToolsView(db()));
  });
  // CEO が自分で入れたものの使う人（Q125）
  app.put("/api/claude-tools/audience", async (c) => {
    changeOwnAudience(ctx(c), await json(c));
    return c.json(claudeToolsView(db()));
  });
  // 社員が導入したもの（Q139）。使う人の変更・削除・新しい版を使う決定は PC で行う
  app.get("/api/tool-installs", (c) => c.json(toolInstalls(db())));
  app.put("/api/tool-installs/:id/audience", async (c) => {
    const b = await json(c);
    changeToolAudience(ctx(c), c.req.param("id"), b.audience as DecisionInput["audience"], b.revision);
    return c.json(toolInstalls(db()));
  });
  app.post("/api/tool-installs/:id/remove", async (c) => {
    await removeTool(ctx(c), c.req.param("id"), (await json(c)).revision);
    return c.json(toolInstalls(db()));
  });
  app.post("/api/tool-installs/:id/accept", async (c) => {
    acceptHeldTool(ctx(c), c.req.param("id"), (await json(c)).revision);
    return c.json(toolInstalls(db()));
  });
  // CEOへの1回だけのお知らせ
  app.get("/api/notices", (c) => c.json(notices(db())));
  app.post("/api/notices/:id/close", (c) => {
    closeNotice(ctx(c), c.req.param("id"));
    return c.json({ ok: true });
  });
  app.put("/api/projects/:id/fence", async (c) => {
    const b = await json(c);
    const fence = typeof b.fence === "string" ? b.fence : "";
    // サンドボックス「強化」へ狭めるのはスマホからも行える。広げる・既定に戻すのはPCで行う（Q124）
    if (fence !== "standard") pcOnlyRoute(c, "サンドボックスを広げる操作");
    const before = fenceOfProject(db(), c.req.param("id"));
    // サンドボックスなしは、守られなくなるものを示してCEOが確かめてから選ぶ（画面で確かめたことを送る）
    if (fence === "none" && before !== "none" && b.confirmed !== true)
      return c.json({ error: "サンドボックスなしを選ぶには、守られなくなるものを確認してください" }, 400);
    setProjectFence(ctx(c), c.req.param("id"), fence);
    return c.json(queries.project(db(), c.req.param("id")));
  });
  // 許可ルールと、サンドボックスの外で動かすコマンド（Q135・Q136）。制限を緩める変更はPCでだけ行う（確かめは保存の中で行う）
  const ruleTarget = (c: Context<Env>) => {
    const scope = c.req.param("scope");
    if (scope !== "company" && scope !== "employee" && scope !== "project")
      throw new OperationError("許可ルールを持たせる所が正しくありません", 404);
    return { scope: scope as RuleScope, id: scope === "company" ? "" : (c.req.query("id") ?? "") };
  };
  app.get("/api/permission-rules/:scope", (c) => c.json(permissionRules(db(), ruleTarget(c))));
  app.put("/api/permission-rules/:scope", async (c) => {
    const b = await json(c);
    return c.json(
      savePermissionRules(
        ctx(c),
        ruleTarget(c),
        { rules: b.rules, mcp: b.mcp, version: b.version },
        { desktop: c.get("client").kind === "desktop" },
      ),
    );
  });
  app.get("/api/command-uses", async (c) => {
    const { unity, godot } = ctx(c);
    return c.json(commandUses({ unity: unity?.check().use?.bin, godot: (await godot?.check())?.use?.bin }));
  });
  // 標準で試す（Q137）
  app.put("/api/projects/:id/trials", async (c) => {
    pcOnlyRoute(c, "標準で試す道具の変更");
    setProjectTrials(ctx(c), c.req.param("id"), (await json(c)).trials);
    return c.json(queries.project(db(), c.req.param("id")));
  });
  app.post("/api/requests/:id/decide", async (c) => {
    await decideRequest(ctx(c), c.req.param("id"), (await json(c)) as never);
    return c.json(queries.requests(db(), { id: c.req.param("id") })[0]);
  });

  // 部署の部屋
  app.get("/api/rooms/:departmentId/messages", (c) => c.json(queries.messages(db(), c.req.param("departmentId"))));
  app.post("/api/rooms/:departmentId/messages", async (c) => {
    postCeoMessage(ctx(c), c.req.param("departmentId"), (await json(c)).body);
    return c.json({ ok: true }, 201);
  });

  // 相談役の部屋（スレッドごとの相談と、操作の案の実行・取り下げ）
  app.get("/api/advisor/threads", (c) => c.json(threads(db())));
  app.post("/api/advisor/threads", (c) => c.json({ id: createThread(ctx(c)) }, 201));
  app.get("/api/advisor/threads/:id", (c) => {
    const t = threadDetail(db(), c.req.param("id"));
    return t ? c.json(t) : c.json({ error: "スレッドが見つかりません" }, 404);
  });
  app.delete("/api/advisor/threads/:id", (c) => c.json(deleteThread(ctx(c), c.req.param("id"))));
  app.post("/api/advisor/threads/:id/messages", async (c) => {
    postToAdvisor(ctx(c), c.req.param("id"), (await json(c)).body);
    return c.json({ ok: true }, 201);
  });
  app.post("/api/advisor/threads/:id/retry", (c) => {
    retryThread(ctx(c), c.req.param("id"));
    return c.json({ ok: true });
  });
  app.post("/api/proposals/:id/execute", async (c) => {
    const id = c.req.param("id");
    const { version, confirmed } = await json(c);
    const detail = proposalOf(db(), id);
    const op = detail && restoreOpOf(detail);
    if (!op) return c.json(executeProposal(ctx(c), id, version, { confirmed: confirmed === true }));
    // バックアップからの復元（PCでだけ行う）。案を実行したことにしてから、保存データを置き換える
    if (c.get("client").kind !== "desktop") throw new OperationError("復元はPCで行います", 403);
    const host = data();
    if (!host.find(op.backup.id))
      throw new OperationError("バックアップが見つかりません。相談役にもう一度頼んでください", 404);
    const device = deviceName(c.get("client"));
    const started = startRestoreProposal(ctx(c), id, version);
    try {
      const restore = await host.restore(op.backup.id, {
        threadId: started.proposal.threadId ?? undefined,
        request: started.request,
        device,
      });
      return c.json({ ...started.proposal, restore });
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      restoreFailed(ctx(c), id, reason);
      throw new OperationError(`復元に失敗しました：${reason}`, 409);
    }
  });
  app.post("/api/proposals/:id/withdraw", async (c) => {
    withdrawProposal(ctx(c), c.req.param("id"), (await json(c)).version);
    return c.json({ ok: true });
  });

  // 資料室（要件「資料室」「資料の閲覧」）
  app.get("/api/library", (c) => c.json(libraryPlaces(db())));
  app.get("/api/library/:place", (c) => c.json(documentsIn(db(), c.req.param("place"))));
  app.get("/api/library/:place/applications", (c) => c.json(applicationsIn(db(), c.req.param("place"))));
  app.post("/api/documents", async (c) => c.json(addDocument(ctx(c), await json(c)), 201));
  // 素材棚（Q126）。試験では AIDC_ASSET_HOME を、Unity のダウンロードを探すホームフォルダにする
  const assetHome = () => process.env.AIDC_ASSET_HOME || homedir();
  app.get("/api/assets", (c) => c.json(assetShelf(db(), assetHome())));
  app.post("/api/assets", async (c) => c.json({ id: addAsset(ctx(c), await json(c), assetHome()) }, 201));
  app.patch("/api/assets/:id", async (c) => {
    updateAsset(ctx(c), c.req.param("id"), await json(c));
    return c.json({ ok: true });
  });
  app.delete("/api/assets/:id", async (c) => {
    removeAsset(ctx(c), c.req.param("id"), (await json(c)).version);
    return c.json({ ok: true });
  });
  app.put("/api/projects/:id/assets", async (c) => {
    changeProjectAssets(ctx(c), c.req.param("id"), await json(c));
    return c.json(queries.project(db(), c.req.param("id")));
  });
  // ゴミ箱（要件「資料の削除とゴミ箱」）
  const idsOf = (b: Record<string, unknown>) =>
    Array.isArray(b.ids) ? b.ids.filter((x): x is string => typeof x === "string") : [];
  // CEO向けの印（要件 Q129 (3)）
  app.put("/api/documents/:id/for-ceo", async (c) => {
    setForCeo(ctx(c), c.req.param("id"), (await json(c)).forCeo);
    return c.json(documentDetail(db(), c.req.param("id")));
  });
  app.post("/api/documents/trash-check", async (c) => c.json(trashCheck(db(), idsOf(await json(c)))));
  app.post("/api/documents/trash", async (c) => c.json(moveToTrash(ctx(c), idsOf(await json(c)))));
  app.get("/api/trash", (c) => c.json(trashItems(db())));
  app.post("/api/trash/:id/restore", (c) => {
    restoreFromTrash(ctx(c), c.req.param("id"));
    return c.json({ ok: true });
  });
  app.delete("/api/trash/:id", (c) => {
    deleteForever(ctx(c), c.req.param("id"));
    return c.json({ ok: true });
  });
  app.delete("/api/trash", (c) => c.json({ deleted: emptyTrash(ctx(c)) }));
  app.get("/api/documents/:id", (c) => {
    const v = Number(c.req.query("version")) || undefined;
    const d = documentDetail(db(), c.req.param("id"), v);
    return d ? c.json(d) : c.json({ error: "資料が見つかりません" }, 404);
  });
  // 版のファイル。動画の早送りに使う範囲の指定（Range）に応える
  app.get("/api/documents/:id/versions/:version/file", (c) => {
    const f = versionFile(db(), c.req.param("id"), Number(c.req.param("version")) || undefined);
    if (!f) return c.json({ error: "資料のファイルが見つかりません" }, 404);
    const size = statSync(f.path).size;
    const headers: Record<string, string> = {
      "content-type": f.mime,
      "accept-ranges": "bytes",
      "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
    };
    const range = /^bytes=(\d*)-(\d*)$/.exec(c.req.header("range") ?? "");
    if (range && size > 0) {
      const start = range[1] ? Number(range[1]) : Math.max(size - Number(range[2]), 0);
      const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      if (start > end || start >= size) return c.body(null, 416, { "content-range": `bytes */${size}` });
      const stream = Readable.toWeb(createReadStream(f.path, { start, end })) as ReadableStream;
      return c.body(stream, 206, {
        ...headers,
        "content-range": `bytes ${start}-${end}/${size}`,
        "content-length": String(end - start + 1),
      });
    }
    const stream = Readable.toWeb(createReadStream(f.path)) as ReadableStream;
    return c.body(stream, 200, { ...headers, "content-length": String(size) });
  });

  // 状態の変化を知らせる（Server-Sent Events）。画面は受け取ったら読み直す
  app.get("/api/events", (c) =>
    streamSSE(c, async (stream) => {
      const queue: ChangeEvent[] = [];
      let wake: (() => void) | undefined;
      const off = engine().bus.subscribe((e) => {
        queue.push(e);
        wake?.();
      });
      stream.onAbort(() => {
        off();
        wake?.();
      });
      // スマホは、登録を解除された・スマホからの操作を止められたら知らせるのをやめる
      const cl = c.get("client");
      const alive = () => cl.kind !== "phone" || (deviceActive(db(), cl.deviceId) && mobileEnabled());
      await stream.writeSSE({ event: "ready", data: "{}" });
      while (!stream.aborted && alive()) {
        if (queue.length === 0) {
          await Promise.race([new Promise<void>((r) => (wake = r)), stream.sleep(25_000)]);
          wake = undefined;
          if (queue.length === 0 && !stream.aborted) await stream.writeSSE({ event: "ping", data: "{}" });
          continue;
        }
        const batch = queue.splice(0);
        await stream.writeSSE({ event: "change", data: JSON.stringify(batch) });
      }
      off();
    }),
  );

  // スマホに画面（ビルドした apps/web）を配る。PCは Electron がファイルから読むので、スマホの Host にだけ配る。
  // 画面の部品は名前に内容の印が付くので長く覚えさせ、入口の index.html と Service Worker は毎回確かめさせる
  app.get("*", async (c) => {
    if (!deps.webDir || !phoneHost(c) || /^\/(api|mcp|hook)(\/|$)/.test(c.req.path))
      return c.json({ error: "見つかりません" }, 404);
    const root = resolve(deps.webDir);
    const rel = decodeURIComponent(new URL(c.req.url).pathname).replace(/^\/+/, "");
    let file = resolve(root, rel || "index.html");
    if (file !== root && !file.startsWith(root + sep)) return c.json({ error: "見つかりません" }, 404);
    if (!existsFile(file)) {
      // 拡張子のない道のり（/pair など）は画面の入口を返す
      if (extname(file)) return c.json({ error: "見つかりません" }, 404);
      file = join(root, "index.html");
    }
    const name = basename(file);
    const fresh = name === "index.html" || name === "sw.js" || name.endsWith(".webmanifest");
    // 画面は枠を使わない指定（frame-src 'none'）で作ってある。スマホに配るときだけ、プレビュー（Q122）の住所を許す。
    // 枠の中のアプリは、この指定により、ほかの住所へ移れない
    const frames = name === "index.html" ? deps.mobile?.tryOrigins?.(c.req.header("host") ?? "").join(" ") : "";
    const body = frames
      ? readFileSync(file, "utf8").replace(/frame-src (?:'|&#39;)none(?:'|&#39;)/, `frame-src ${frames}`)
      : readFileSync(file);
    return c.body(body, 200, {
      "content-type": CONTENT_TYPES[extname(file)] ?? "application/octet-stream",
      "cache-control": fresh
        ? "no-cache"
        : rel.startsWith("assets/")
          ? "public, max-age=31536000, immutable"
          : "public, max-age=3600",
      "x-content-type-options": "nosniff",
      ...(name === "index.html" && { "content-security-policy": "frame-ancestors 'none'" }),
      ...(name === "sw.js" ? { "service-worker-allowed": "/" } : {}),
    });
  });

  return app;
}

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".bcmap": "application/octet-stream",
  ".pfb": "application/octet-stream",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
};

const existsFile = (p: string) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};
