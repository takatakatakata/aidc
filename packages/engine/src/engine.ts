import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { AgentConnector, AgentRunRequest, Effort, FinishReason, FoundPlugin } from "@aidc/agent";
import {
  type AuthorityDraft,
  type AuthorityDraftInput,
  type Capability,
  type Fence,
  type HireDraft,
  type HireDraftInput,
  WORKFLOW_MAX_CONCURRENT,
} from "@aidc/shared";
import type { Store } from "@aidc/store";
import { ADVISOR_TOOLS, advisorHandover, advisorOf, advisorPrompt, advisorSystem, ensureThread } from "./advisor.ts";
import { areaWithCache, outsideEntries, resultEntries, stepArea } from "./areas.ts";
import { runHasAssets } from "./assets.ts";
import { BROWSER_LIMIT_SECONDS } from "./browser.ts";
import { ChangeBus } from "./bus.ts";
import {
  claudeToolsFor,
  foundNewMcp,
  learnMcpTools,
  learnUsedMcpTool,
  mcpToolLabel,
  scanLocalTools,
  unexpectedMcpTool,
  unexpectedServers,
} from "./claude-tools.ts";
import { type FenceInput, fenceOf, fencePlan, otherProjectFolders } from "./command-fence.ts";
import { holdRun, pauseForBudget, usedMinutes } from "./commands.ts";
import { githubLevels } from "./connections.ts";
import { commandEnv, freePort, type Listener, playwrightEnv, ServerWatch } from "./devenv.ts";
import { DEVICE_LIMIT_SECONDS, DEVICE_WAIT_SECONDS, deviceCheckAllowed } from "./device-check.ts";
import { authorityPrompt, DRAFT_SYSTEM, hirePrompt, parseAuthorityDraft, parseHireDraft } from "./drafts.ts";
import { ExpoDeliveries, type ExpoTool, easTool } from "./expo-go.ts";
import { githubToolDefs } from "./github.ts";
import { type GodotChecks, type GodotUse, godotFor } from "./godot.ts";
import { GODOT_SKILL, GODOT_SKILL_NAME } from "./godot-skill.ts";
import { purgeHistory } from "./history.ts";
import { IOS_LIMIT_SECONDS, IOS_WAIT_SECONDS, IosSimulators } from "./ios.ts";
import { IphoneInstalls, type IphoneTool, MacIphone } from "./iphone.ts";
import { CLEAN_ENV, userPath } from "./mac-tools.ts";
import { handleRpc } from "./mcp.ts";
import { tokenizeLegacy } from "./names.ts";
import { settleOffice } from "./office.ts";
import {
  hookDecision,
  isMcpOp,
  OP_WAIT_MS,
  PROMPT_TOOL,
  permissionModeOf,
  policyRules,
  withdrawForRun,
  withdrawStale,
  workflowMeta,
} from "./op-confirm.ts";
import {
  addHistory,
  addManagerEvent,
  type Ctx,
  createCeoRequest,
  finishCancelled,
  postMessage,
  workspaceDir,
} from "./ops.ts";
import { matchesPlain, outsideBins, rulesForRun, trialsOfRun, withoutTried } from "./permission-rules.ts";
import { capabilitiesOf, capabilityList, externalMode, toolsFor } from "./permissions.ts";
import { draftBlock, managerHandover, managerPrompt, managerSystem, memberPrompt, memberSystem } from "./prompts.ts";
import { ACTIVE_PHASES, company, employeeById, limitedUntil } from "./queries.ts";
import { restoredAt } from "./restore.ts";
import { tickSchedules } from "./schedule.ts";
import { installMasker, maskText } from "./secrets.ts";
import { backfillAppearance, seedIfEmpty, syncBuiltinSkills } from "./seed.ts";
import { workflowSize } from "./setting-values.ts";
import { settingsVersion, settingValue } from "./settings.ts";
import { macTempDir, ownTmpDir } from "./temp.ts";
import { moveOldSkills, stageDrafts, toolsToCheck, watchInstalls } from "./tool-install.ts";
import { type Caller, callTool, callToolAsync, MANAGER_TOOLS, MEMBER_TOOLS } from "./tools.ts";
import { purgeExpiredTrash } from "./trash.ts";
import { copyTree, Tryouts } from "./tryout.ts";
import { type UnityChecks, type UnityUse, unityFor } from "./unity.ts";
import { UNITY_LIMIT_SECONDS, UNITY_WAIT_SECONDS, UnityHost } from "./unity-run.ts";
import { UNITY_SKILL, UNITY_SKILL_NAME } from "./unity-skill.ts";
import { clearLimited, markLimited, recordLimit } from "./usage.ts";
import { all, newId, now, OperationError, one, realOf, run } from "./util.ts";
import {
  collectStep,
  commitMemberChanges,
  identityEnv,
  isRepo,
  memberIdentity,
  prepareStep,
  snapshotMain,
} from "./workspaces.ts";

export interface EngineOptions {
  store: Store;
  agent: AgentConnector;
  /** 利用者のデータ領域 */
  dataDir: string;
  /** ブラウザでの確認の代わり（試験用。なければ Chrome を起動する） */
  checkInBrowser?: Ctx["checkInBrowser"];
  /** iOS での確認の代わり（試験用。なければ iOS シミュレーターを使う） */
  ios?: Ctx["ios"];
  /** Expo に公開する道具（試験では偽物。false なら届けない。なければ実際の eas-cli を使う） */
  expo?: ExpoTool | false;
  /** iPhone に入れる道具（試験では偽物。false なら入れない。なければこの Mac の Xcode・devicectl を使う） */
  iphone?: IphoneTool | false;
  /**
   * Godot の確かめ。なければ（または false なら）Godot を使わない。アプリは GodotChecks（この Mac の「アプリケーション」
   * フォルダを見る）を渡す。試験がこの Mac に入っている Godot に左右されないよう、既定では見ない
   */
  godot?: GodotChecks | false;
  /** Unity の確かめ（Godot と同じく、なければ使わない） */
  unity?: UnityChecks | false;
  /** Unity を動かす人とゲームの画面を写す人（試験では偽物） */
  unityHost?: Ctx["unityHost"];
  captureApp?: Ctx["captureApp"];
  /** 道具が入っているかの確かめ（試験用） */
  checkTool?: Ctx["checkTool"];
  /** スキル・プラグイン・MCP を入れる・外す（なければ接続先のもの。Q139） */
  toolInstaller?: Ctx["toolInstaller"];
  /** 接続の認証情報の保存庫（Mac のキーチェーン。Q112） */
  vault?: Ctx["vault"];
  /** GitHub の API と git（試験用） */
  github?: Ctx["github"];
  /** 試験用の応答を再生するときの一連の流れの名前（fixtures/<名前>/<@ID>-<回>.jsonl） */
  replayScenario?: string;
  /** 実際のAIの出力を記録するフォルダ（試験用の応答を作るとき） */
  recordDir?: string;
  /** 自動で実行を始めない（試験で1つずつ進めるとき） */
  manual?: boolean;
  /** 一時的な失敗のあと、やり直すまでの最初の待ち時間（2回目からは倍にする）。既定は30秒 */
  retryDelayMs?: number;
  /** 部長の会話をこの回数まで続けたら、引き継ぎを付けて新しい会話にする。既定は MANAGER_SESSION_TURNS */
  managerTurns?: number;
  /** 初めて起動したときの初期データ。empty は CEO と相談役だけ、sample は試験・開発用の企画部も作る。既定は empty */
  seed?: "empty" | "sample";
  /** 画面への知らせの通り道。復元で実行管理を作り直しても、画面とのつながりを保つために引き継ぐ */
  bus?: ChangeBus;
  /** 1回の作業の時間の上限（試験用。指定がなければ設定 › 実行の分数） */
  taskLimitMs?: number;
}

/** 終わり方。時間の上限で止めたものは timeout にする */
/**
 * AIDC の道具の返事を Claude Code が待つ時間。書かないと60秒で打ち切られる（2.1.337 で確かめた）ため、
 * いちばん長いもの（Unity を動かす道具の順番待ち＋実行、iOS での確認の順番待ち＋確認＋端末の片付けなど）より長くする
 */
export const TOOL_TIMEOUT_MS =
  (Math.max(
    IOS_WAIT_SECONDS + IOS_LIMIT_SECONDS,
    BROWSER_LIMIT_SECONDS,
    UNITY_WAIT_SECONDS + UNITY_LIMIT_SECONDS,
    DEVICE_WAIT_SECONDS + DEVICE_LIMIT_SECONDS,
  ) +
    90) *
  1000;

type RunEnd = FinishReason | "timeout";
/** 時間の上限で止めたときの合図（AbortController の reason） */
const TIMEOUT = "aidc-timeout";
/** 失敗の言い方（時間の上限はやり直さないため回数を言わない） */
const failed = (tries: number, reason: RunEnd) =>
  reason === "timeout" ? "時間の上限を超えた" : `${tries}回続けて失敗した`;

/**
 * 部長の会話を新しくするまでの回数（仮置き）。出来事ごとに同じ会話を再開すると、読み込む会話が伸びて
 * 1回あたりの利用量が増える（M2の実測で0.07→0.39ドル相当）。超えたら AIDC の記録から引き継ぎを作って新しい会話にする
 */
export const MANAGER_SESSION_TURNS = 12;

/** 時刻を「15:04」の形にする */
const hm = (iso: string) => new Date(iso).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
/** ログインしていないときに、もう一度試すまでの待ち時間 */
const LOGIN_WAIT_MS = 60_000;

const INTERRUPTED_MANAGER = `【前回の対応が途中で止まりました】
AIDCが止まったため、この出来事への前回の対応が途中で止まりました。下の「いまの状況」と、作業フォルダ・部屋のやり取りを確認し、まだ済んでいないことだけを行ってください。済んだ操作をもう一度行う必要はありません（行っても、AIDCは重ねて登録しません）。

`;
const INTERRUPTED_MEMBER = `【前回の作業が途中で止まりました】
AIDCが止まったため、この依頼への前回の作業が途中で止まりました。作業フォルダのファイルを確認し、続きから仕上げて submit_report で報告してください。

`;

const activeIn = `(${ACTIVE_PHASES.map((p) => `'${p}'`).join(", ")})`;
const MANAGER_BUILTIN_TOOLS = ["Read", "Glob", "Grep"];
const MEMBER_BUILTIN_TOOLS = ["Read", "Write", "Edit", "Glob", "Grep"];
/** 書き込み先で止めるファイルの道具（M13 段階C） */
const FILE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

const INTERRUPTED_ADVISOR = `【前回の回答が途中で止まりました】
AIDCが止まったため、この相談への前回の回答が途中で止まりました。用意した操作の案は下の「この相談で用意した操作の案」にあります。同じ案を重ねて出さず、答えを書いてください。

`;

/** 相談役の実行を見分ける名前（running の鍵）。プロジェクトの回とは別に、相談役は1件ずつ動かす */
const ADVISOR_KEY = "advisor:";

type Job =
  | { kind: "manager"; eventId: string; runId: string; body: string }
  | { kind: "member"; taskId: string; runId: string; employeeId: string }
  | { kind: "advisor"; threadId: string; runId: string };

/** 動いている仕事の鍵（M13 段階B）。部長は回ごとに1つ、メンバーは依頼ごと、相談役はスレッドごと */
const jobKey = (job: Job) =>
  job.kind === "manager" ? `manager:${job.runId}` : job.kind === "member" ? `task:${job.taskId}` : job.runId;

/** 動いている仕事（止める合図と、どの回・どの社員のものか） */
type Running = { ac: AbortController; job: Job };

/**
 * 実行管理。部長に届いた出来事と、メンバーへの依頼をAIに渡す。
 * 同時に動かす数は設定の全体の数（run.concurrency、既定1）と、1つのプロジェクトのメンバーの作業の数
 * （run.perProject、既定3）で決める。部長は回ごとに1件（同じ会話を続けるため）、社員は1人1件まで。
 * メンバーが作業している間も、部長は届いた報告を確かめられる（要件 Q012・Q115）。
 * 部長は常駐させず、出来事ごとに同じ会話を再開して短く動かす。状態は AIDC が持つ。
 * 利用枠の上限に達したら新しい作業を始めず、リセット予定を過ぎたら回復を確かめて再開する。
 */
/**
 * 1回の実行の料金。Claude Code が知らせる料金（total_cost_usd）は、続けた会話（--resume）では会話の通算になるため、
 * 同じ会話の前の回に記録した分を引く（M13 段階D で、記録から見つけた。保存済みの記録は移行25で直した）
 */
function ownCost(db: DatabaseSync, agentRunId: string, total: number) {
  const before = one<{ sum: number | null }>(
    db,
    `SELECT sum(b.cost_usd) AS sum FROM agent_runs a JOIN agent_runs b ON b.session_id = a.session_id AND b.id != a.id
      WHERE a.id = ? AND a.session_id IS NOT NULL`,
    agentRunId,
  )?.sum;
  return Math.max(0, total - (before ?? 0));
}

export class Engine {
  readonly bus: ChangeBus;
  readonly ctx: Ctx;
  private mcpUrl?: string;
  /** いま入っているプラグイン（社員を動かす前に調べる。Q125） */
  private plugins?: FoundPlugin[];
  private readonly callers = new Map<string, Caller>();
  private scheduled = false;
  private stopped = false;
  /** 動いている仕事（鍵 → 止める合図と仕事） */
  private readonly running = new Map<string, Running>();
  private idleWaiters: (() => void)[] = [];
  private wakeTimer?: NodeJS.Timeout;
  /** 時刻で動く仕事（ゴミ箱の自動削除、定期実行の予定）を1分ごとに確かめる */
  private minuteTimer?: NodeJS.Timeout;
  private lastPurge = 0;

  constructor(private readonly opts: EngineOptions) {
    this.bus = opts.bus ?? new ChangeBus();
    const tryouts = this.tryouts();
    this.ctx = {
      tryouts,
      expo:
        opts.expo === false
          ? undefined
          : new ExpoDeliveries({
              tool: opts.expo ?? easTool(opts.dataDir),
              tryouts,
              onChange: (projectId) => this.bus.emit({ topic: "tryout", projectId }),
              mask: (text) => maskText(opts.store.db, text),
            }),
      iphone:
        opts.iphone === false
          ? undefined
          : new IphoneInstalls({
              tool: opts.iphone ?? new MacIphone({ denyRead: [realOf(opts.dataDir)] }),
              copy: copyTree,
              onChange: (projectId) => this.bus.emit({ topic: "tryout", projectId: projectId ?? undefined }),
            }),
      godot: opts.godot || undefined,
      unity: opts.unity || undefined,
      unityHost: opts.unity ? (opts.unityHost ?? new UnityHost()) : undefined,
      captureApp: opts.captureApp,
      db: opts.store.db,
      bus: this.bus,
      dataDir: opts.dataDir,
      kick: () => this.kick(),
      // その回の仕事（部長とメンバー）をすべて止める。相談役はスレッドの鍵（advisor:…）で止める
      abortRun: (runId) => {
        for (const r of this.running.values()) if (r.job.runId === runId) r.ac.abort();
      },
      checkInBrowser: opts.checkInBrowser,
      checkTool: opts.checkTool,
      toolInstaller: opts.toolInstaller ?? opts.agent.installer,
      ios: opts.ios ?? this.simulators(),
      vault: opts.vault,
      github: opts.github,
    };
    installMasker(opts.store);
    seedIfEmpty(opts.store.db, opts.seed ?? "empty");
    syncBuiltinSkills(opts.store.db);
    backfillAppearance(opts.store.db);
    settleOffice(opts.store.db);
    tokenizeLegacy(opts.store.db);
    ensureThread(opts.store.db);
    this.recover();
    if (!opts.manual) {
      this.moved = moveOldSkills(this.ctx);
      this.onMinute();
      this.minuteTimer = setInterval(() => this.onMinute(), 60_000);
      this.minuteTimer.unref?.();
    }
  }

  /** iOS での確認（Q119）。前に動いていた AIDC が端末を残していれば、裏で片付ける */
  private simulators() {
    const ios = new IosSimulators({
      dataDir: this.opts.dataDir,
      onChange: () => this.bus.emit({ topic: "settings" }),
    });
    if (!this.opts.manual)
      void ios.cleanLeftovers().catch((e) => console.error("[engine] 残ったシミュレーターを片付けられませんでした", e));
    return ios;
  }

  /** プレビュー（Q122）。前に動いていた AIDC が写しを残していれば、裏で片付ける */
  private tryouts() {
    const t = new Tryouts({
      onChange: (projectId) => this.bus.emit({ topic: "tryout", projectId }),
      mask: (text) => maskText(this.opts.store.db, text),
    });
    void t.cleanLeftovers().catch((e) => console.error("[engine] プレビューのコピーを片付けられませんでした", e));
    return t;
  }

  /** 1分ごとの確認。ゴミ箱の自動削除は1時間に1回 */
  onMinute(at = Date.now()) {
    if (this.stopped) return;
    try {
      if (at - this.lastPurge >= 60 * 60_000) {
        this.lastPurge = at;
        purgeExpiredTrash(this.ctx, at);
        // 保存期間を過ぎた業務履歴（設定 › データ）
        const days = Number(settingValue(this.opts.store.db, "data.historyDays"));
        const n = purgeHistory(this.opts.store.db, days, at);
        if (n > 0)
          this.recordData("data_history_purged", `保存期間（${days}日）を過ぎた業務履歴${n}件を削除しました`, {
            days,
            n,
          });
      }
      // 定期プロジェクトの予定回と、待機中の回
      if (tickSchedules(this.ctx, at)) this.kick();
    } catch (e) {
      console.error("[engine] 時刻の確認で問題が起きました", e);
    }
  }

  /** データ管理（バックアップ・復元・履歴の整理）の出来事を業務履歴に残す。device があればCEOの操作として残す */
  recordData(kind: string, summary: string, data?: unknown, device?: string) {
    addHistory(this.ctx, {
      kind,
      summary,
      actorId: device ? company(this.opts.store.db).ceoId : null,
      device: device ?? null,
      data,
    });
    this.bus.emit({ topic: "data" });
  }

  /** 前の版の入れ方のスキルを新しい置き場へ移す（起動ごとに1回。Q139 (8)） */
  private moved?: Promise<void>;

  /** CEOのスキルとプラグインを探し直す。初めから全員が使えるため、社員を動かす前に、後から入れたものも見つける（Q125） */
  private async refreshTools() {
    this.moved ??= moveOldSkills(this.ctx);
    await this.moved;
    this.plugins = scanLocalTools(this.ctx, { plugins: await this.opts.agent.listPlugins?.().catch(() => undefined) });
    watchInstalls(this.ctx, this.plugins);
  }

  /** 実行サービスの MCP の受け口（http://127.0.0.1:<port>/mcp） */
  setMcpUrl(url: string) {
    this.mcpUrl = url;
    this.kick();
  }

  /** MCP の要求に答える。合言葉が実行中のものでなければ undefined */
  async handleMcp(token: string, body: unknown): Promise<{ found: boolean; response?: unknown }> {
    const caller = this.callers.get(token);
    if (!caller) return { found: false };
    if (Array.isArray(body)) {
      const out = (await Promise.all(body.map((b) => handleRpc(this.ctx, caller, b)))).filter(Boolean);
      return { found: true, response: out.length ? out : undefined };
    }
    return { found: true, response: await handleRpc(this.ctx, caller, body as Record<string, unknown>) };
  }

  /** フック（PreToolUse）の問い合わせに答える。合言葉が実行中のものでなければ undefined（Q123） */
  async handleHook(token: string, body: unknown): Promise<{ found: boolean; response?: unknown }> {
    const caller = this.callers.get(token);
    if (!caller?.confirm) return { found: false };
    return { found: true, response: await hookDecision(this.ctx, caller, (body ?? {}) as Record<string, unknown>) };
  }

  /**
   * 再起動のときの復旧（T3）。AIDCが止まったときに実行中だったものは、結果が分からないため「確認待ち」にする。
   * 残ったプロセスがあれば止め、次の実行では同じ会話を再開して、状況を確かめてから続きを行わせる。
   * AIDCの道具による登録は1回ごとにまとめて保存しているため、途中まで登録されることはない。
   */
  private recover() {
    const db = this.opts.store.db;
    // 社員が待っていた権限プロンプトは、待つ社員がもういないので取り下げる（区切ったものは残す。Q123 (5)）
    withdrawStale(this.ctx);
    const left = all<{
      id: string;
      pid: number | null;
      task_id: string | null;
      event_id: string | null;
      run_id: string | null;
      employee_id: string;
      advisor_thread_id: string | null;
    }>(
      db,
      "SELECT id, pid, task_id, event_id, run_id, employee_id, advisor_thread_id FROM agent_runs WHERE status = 'running'",
    );
    for (const a of left) {
      const stopped = a.pid ? (this.opts.agent.stopLeftover?.(a.pid) ?? false) : false;
      run(
        db,
        "UPDATE agent_runs SET status = 'aborted', reason = 'interrupted', error = ?, ended_at = ? WHERE id = ?",
        stopped ? "AIDCが止まったため中断しました（残っていた実行を止めました）" : "AIDCが止まったため中断しました",
        now(),
        a.id,
      );
      if (a.event_id) {
        run(db, "UPDATE manager_events SET interrupted = 1 WHERE id = ? AND handled_at IS NULL", a.event_id);
      }
      if (a.advisor_thread_id) {
        run(
          db,
          "UPDATE advisor_messages SET interrupted = 1 WHERE thread_id = ? AND handled_at IS NULL AND kind = 'text'",
          a.advisor_thread_id,
        );
      }
      if (a.task_id) {
        run(
          db,
          "UPDATE tasks SET status = 'queued', interrupted = 1, updated_at = ? WHERE id = ? AND status = 'running'",
          now(),
          a.task_id,
        );
      }
      const dept = a.run_id
        ? one<{ department_id: string }>(db, "SELECT department_id FROM project_runs WHERE id = ?", a.run_id)
        : undefined;
      const who = employeeById(db, a.employee_id);
      if (dept) {
        postMessage(this.ctx, {
          departmentId: dept.department_id,
          runId: a.run_id,
          senderId: a.employee_id,
          kind: "system",
          body: `AIDCが止まったため、${who?.name ?? ""}の${a.task_id ? "作業" : "対応"}が途中で止まりました。状況を確認してから続けます。`,
        });
      }
      addHistory(this.ctx, {
        kind: "recovered",
        summary: `${who?.name ?? ""}（@${who?.handle ?? ""}）の実行を確認待ちにしました${stopped ? "（残っていた実行を止めました）" : ""}`,
        actorId: a.employee_id,
        runId: a.run_id,
        taskId: a.task_id,
        data: { agentRunId: a.id, pid: a.pid },
      });
    }
    // 実行の記録がないまま作業中になっているもの（記録の前に止まった場合）
    run(db, "UPDATE tasks SET status = 'queued', interrupted = 1, updated_at = ? WHERE status = 'running'", now());
    // 設定 › 実行の「起動したときの再開」が「中断して待つ」なら、進めていたプロジェクトを中断する
    if (settingValue(db, "run.resumeOnStart") === "hold") this.holdOnStart(left.map((a) => a.run_id));
  }

  /** 起動したときに、続きの仕事がある進行中のプロジェクトを中断する（CEOが再開するまで待つ） */
  private holdOnStart(interrupted: (string | null)[]) {
    const db = this.opts.store.db;
    const pending = all<{ id: string; title: string }>(
      db,
      `SELECT r.id, p.title FROM project_runs r JOIN projects p ON p.id = r.project_id
        WHERE r.phase IN ${activeIn} AND r.paused_at IS NULL AND r.cancel_requested_at IS NULL
          AND (r.id IN (SELECT value FROM json_each(?))
            OR EXISTS (SELECT 1 FROM tasks t WHERE t.run_id = r.id AND t.status = 'queued')
            OR EXISTS (SELECT 1 FROM manager_events e WHERE e.run_id = r.id AND e.handled_at IS NULL AND e.failed_at IS NULL))`,
      JSON.stringify(interrupted.filter(Boolean)),
    );
    for (const r of pending) {
      holdRun(this.ctx, r.id, {
        message:
          "AIDCを起動したため、設定（起動したときの再開：中断して待つ）に従ってプロジェクトを中断しました。「再開」を押すと、続きから進めます。",
        summary: `プロジェクト「${r.title}」を中断（起動したときの再開：中断して待つ）`,
      });
    }
  }

  private retries() {
    return Number(settingValue(this.opts.store.db, "run.retries"));
  }

  private concurrency() {
    return Math.max(1, Number(settingValue(this.opts.store.db, "run.concurrency")) || 1);
  }

  /** 1つのプロジェクトで同時に動かすメンバーの作業の数 */
  private perProject() {
    return Math.max(1, Number(settingValue(this.opts.store.db, "run.perProject")) || 1);
  }

  /** やり直しの時刻が来たら動き出すように、いちばん早い時刻に合わせて起こす */
  private scheduleWake() {
    if (this.opts.manual || this.stopped) return;
    const db = this.opts.store.db;
    const next = one<{ t: string | null }>(
      db,
      `SELECT min(t) AS t FROM (
         SELECT not_before AS t FROM manager_events WHERE handled_at IS NULL AND failed_at IS NULL AND not_before > ?1
         UNION ALL SELECT not_before FROM tasks WHERE status = 'queued' AND not_before > ?1
         UNION ALL SELECT not_before FROM advisor_messages WHERE handled_at IS NULL AND failed_at IS NULL AND not_before > ?1
         UNION ALL SELECT limited_until FROM usage_state WHERE limited_until > ?1)`,
      now(),
    )?.t;
    if (this.wakeTimer) clearTimeout(this.wakeTimer);
    this.wakeTimer = undefined;
    if (!next) return;
    const ms = Math.max(0, Date.parse(next) - Date.now()) + 50;
    this.wakeTimer = setTimeout(() => this.kick(), ms);
    this.wakeTimer.unref?.();
  }

  kick() {
    if (this.opts.manual || this.stopped || this.scheduled) return;
    this.scheduled = true;
    setImmediate(() => {
      this.scheduled = false;
      void this.tick();
    });
  }

  /** 次の1件を実行する。試験では manual にして、これを順に呼ぶ */
  async step(): Promise<boolean> {
    const job = this.nextJob();
    if (!job) return false;
    await this.runJob(job);
    return true;
  }

  /**
   * いまの動き（常駐の表示とスリープの抑止に使う）。running は実行中の数、waiting は始められるのを待っている仕事の数、
   * limitedUntil は利用枠の上限で止めているときの再開予定
   */
  activity(): { running: number; waiting: number; limitedUntil?: string } {
    const db = this.opts.store.db;
    const waiting =
      one<{ n: number }>(
        db,
        `SELECT (SELECT count(*) FROM manager_events e JOIN project_runs r ON r.id = e.run_id
                  WHERE e.handled_at IS NULL AND e.failed_at IS NULL AND r.phase IN ${activeIn} AND r.paused_at IS NULL)
              + (SELECT count(*) FROM tasks t JOIN project_runs r ON r.id = t.run_id
                  WHERE t.status = 'queued' AND t.hold = '' AND r.phase IN ${activeIn} AND r.paused_at IS NULL)
              + (SELECT count(DISTINCT thread_id) FROM advisor_messages
                  WHERE handled_at IS NULL AND failed_at IS NULL AND kind = 'text') AS n`,
      )?.n ?? 0;
    return { running: this.running.size, waiting, limitedUntil: limitedUntil(db) };
  }

  /** 実行中のものがなくなるまで待つ */
  idle(): Promise<void> {
    if (this.running.size === 0 && !this.scheduled && !this.nextJob()) return Promise.resolve();
    return new Promise((r) => this.idleWaiters.push(r));
  }

  async stop() {
    this.stopped = true;
    if (this.wakeTimer) clearTimeout(this.wakeTimer);
    if (this.minuteTimer) clearInterval(this.minuteTimer);
    for (const r of this.running.values()) r.ac.abort();
    while (this.running.size > 0) await new Promise((r) => setTimeout(r, 50));
    this.ctx.unityHost?.stop();
    await Promise.all([this.ctx.ios?.stop(), this.ctx.expo?.close(), this.ctx.tryouts?.stop()]);
  }

  /** 空きがあるだけ、次の仕事を始める（同じ回の仕事は重ねない） */
  private async tick() {
    if (this.stopped) return;
    for (;;) {
      const job = this.nextJob(this.projectRunning() < this.concurrency());
      if (!job) break;
      void this.runJob(job)
        .catch((e) => console.error("[engine]", e))
        .finally(() => this.kick());
    }
    if (this.running.size === 0) {
      this.scheduleWake();
      for (const w of this.idleWaiters.splice(0)) w();
    } else {
      this.scheduleWake();
    }
  }

  /** 実行中のプロジェクトの仕事の数（相談役は同時実行の数に含めない。CEOが部屋で待っているため） */
  private projectRunning() {
    return [...this.running.values()].filter((r) => r.job.kind !== "advisor").length;
  }

  private async runJob(job: Job) {
    const ac = new AbortController();
    const key = jobKey(job);
    this.running.set(key, { ac, job });
    // 1回の作業の時間の上限（設定 › 実行）。超えたら止めて失敗として扱う
    const limit = this.taskLimitMs();
    const timer = setTimeout(() => ac.abort(TIMEOUT), limit);
    timer.unref?.();
    try {
      if (job.kind === "manager") await this.runManager(job, ac);
      else if (job.kind === "advisor") await this.runAdvisor(job, ac);
      else await this.runMember(job, ac);
    } finally {
      clearTimeout(timer);
      this.running.delete(key);
    }
    if (job.kind !== "advisor") this.checkBudget(job.runId);
  }

  private taskLimitMs() {
    return this.opts.taskLimitMs ?? Number(settingValue(this.opts.store.db, "run.taskMinutes")) * 60_000;
  }

  /** 1回のプロジェクトの総実行時間の上限（設定 › 実行）に達したら、中断してCEOに知らせる */
  private checkBudget(runId: string) {
    const db = this.opts.store.db;
    const limit = Number(settingValue(db, "run.totalMinutes"));
    const used = usedMinutes(db, runId);
    if (used < limit) return;
    try {
      pauseForBudget(this.ctx, runId, limit, used);
    } catch (e) {
      console.error("[engine] 総実行時間の上限で中断できませんでした", e);
    }
  }

  /**
   * 次に動かす仕事。利用枠の上限に達している間は始めない。実行中の回の仕事は選ばない。
   * 相談役への相談を先に選び、1件ずつ動かす。project が false ならプロジェクトの仕事は選ばない（同時実行の数に達している）
   */
  private nextJob(project = true): Job | undefined {
    const db = this.opts.store.db;
    if (limitedUntil(db)) return undefined;
    const t = now();
    if (![...this.running.values()].some((r) => r.job.kind === "advisor")) {
      const ask = one<{ thread_id: string }>(
        db,
        `SELECT thread_id FROM advisor_messages
          WHERE handled_at IS NULL AND failed_at IS NULL AND kind = 'text' AND (not_before IS NULL OR not_before <= ?)
          ORDER BY created_at, rowid LIMIT 1`,
        t,
      );
      if (ask) return { kind: "advisor", threadId: ask.thread_id, runId: `${ADVISOR_KEY}${ask.thread_id}` };
    }
    if (!project) return undefined;
    const jobs = [...this.running.values()].map((r) => r.job);
    // 部長が動いている回（部長は回ごとに1件）、作業中の社員（1人1件）、メンバーの作業が上限に達した回
    const managing = JSON.stringify(jobs.filter((j) => j.kind === "manager").map((j) => j.runId));
    const working = JSON.stringify(jobs.flatMap((j) => (j.kind === "member" ? [j.employeeId] : [])));
    const perRun = new Map<string, number>();
    for (const j of jobs) if (j.kind === "member") perRun.set(j.runId, (perRun.get(j.runId) ?? 0) + 1);
    const cap = this.perProject();
    const full = JSON.stringify([...perRun].filter(([, n]) => n >= cap).map(([id]) => id));
    const event = one<{ id: string; run_id: string; body: string }>(
      db,
      `SELECT e.id, e.run_id, e.body FROM manager_events e JOIN project_runs r ON r.id = e.run_id
        WHERE e.handled_at IS NULL AND e.failed_at IS NULL AND (e.not_before IS NULL OR e.not_before <= ?)
          AND r.phase IN ${activeIn} AND (r.paused_at IS NULL OR r.cancel_requested_at IS NOT NULL)
          AND r.id NOT IN (SELECT value FROM json_each(?))
          AND (r.cancel_requested_at IS NULL OR r.id NOT IN (SELECT value FROM json_each(?)))
        ORDER BY e.created_at, e.rowid LIMIT 1`,
      t,
      managing,
      // 中止の手続き中は、メンバーの作業がすべて止まってから部長に中止時点の実績書を作らせる
      JSON.stringify(jobs.flatMap((j) => (j.kind === "member" ? [j.runId] : []))),
    );
    if (event) return { kind: "manager", eventId: event.id, runId: event.run_id, body: event.body };
    const task = one<{ id: string; run_id: string; assignee_id: string }>(
      db,
      `SELECT t.id, t.run_id, t.assignee_id FROM tasks t JOIN project_runs r ON r.id = t.run_id
        WHERE t.status = 'queued' AND t.hold = '' AND (t.not_before IS NULL OR t.not_before <= ?)
          AND r.phase IN ${activeIn} AND r.paused_at IS NULL AND r.cancel_requested_at IS NULL
          AND t.assignee_id NOT IN (SELECT value FROM json_each(?))
          AND r.id NOT IN (SELECT value FROM json_each(?))
        ORDER BY t.created_at LIMIT 1`,
      t,
      working,
      full,
    );
    if (task) return { kind: "member", taskId: task.id, runId: task.run_id, employeeId: task.assignee_id };
    return undefined;
  }

  private async runManager(job: Extract<Job, { kind: "manager" }>, ac: AbortController) {
    const db = this.opts.store.db;
    const r = one<{ department_id: string; manager_session: string | null; project_id: string }>(
      db,
      "SELECT department_id, manager_session, project_id FROM project_runs WHERE id = ?",
      job.runId,
    );
    const dept =
      r && one<{ manager_id: string | null }>(db, "SELECT manager_id FROM departments WHERE id = ?", r.department_id);
    if (!r || !dept?.manager_id) {
      run(db, "UPDATE manager_events SET handled_at = ? WHERE id = ?", now(), job.eventId);
      return;
    }
    const ev = one<{ interrupted: number; tries: number }>(
      db,
      "SELECT interrupted, tries FROM manager_events WHERE id = ?",
      job.eventId,
    );
    let session = r.manager_session;
    let handover = "";
    const turns = session
      ? (one<{ n: number }>(
          db,
          "SELECT count(*) AS n FROM agent_runs WHERE session_id = ? AND status = 'completed'",
          session,
        )?.n ?? 0)
      : 0;
    // 会話が長くなったら、引き継ぎを付けて新しい会話にする。途中で止まった対応の続きは、同じ会話で確かめさせる
    if (session && !ev?.interrupted && turns >= (this.opts.managerTurns ?? MANAGER_SESSION_TURNS)) {
      handover = managerHandover(db, job.runId);
      session = null;
      addHistory(this.ctx, {
        kind: "manager_handover",
        summary: `部長の会話が${turns}回に達したため、引き継ぎを付けて新しい会話にしました`,
        actorId: dept.manager_id,
        runId: job.runId,
      });
    }
    if (!session) {
      // 復元で会話を始め直したとき（この回の部長の実行が前にある）も、記録から引き継ぎを渡す
      if (
        !handover &&
        one<{ id: string }>(
          db,
          "SELECT id FROM agent_runs WHERE run_id = ? AND event_id IS NOT NULL AND status = 'completed' LIMIT 1",
          job.runId,
        )
      ) {
        handover = managerHandover(db, job.runId);
      }
      session = randomUUID();
      run(db, "UPDATE project_runs SET manager_session = ? WHERE id = ?", session, job.runId);
    }
    // 会話が実際に始まっていれば再開する（最初の実行がログイン前などで始まらなかった場合は新しく始める）
    const fresh = !one<{ id: string }>(db, "SELECT id FROM agent_runs WHERE session_id = ? LIMIT 1", session);
    const system = managerSystem(db, dept.manager_id, r.department_id, trialsOfRun(db, job.runId));
    // 標準で試す道具は、AIDC の道具・権限・説明を渡さない（Q137）
    await this.refreshTools();
    const trials = trialsOfRun(db, job.runId);
    const godot = trials.includes("unity") ? undefined : (await this.ctx.godot?.check())?.use;
    const unity = trials.includes("unity") ? undefined : this.ctx.unity?.check().use;
    const result = await this.invoke({
      employeeId: dept.manager_id,
      runId: job.runId,
      role: "manager",
      eventId: job.eventId,
      prompt:
        (ev?.interrupted ? INTERRUPTED_MANAGER : "") +
        handover +
        managerPrompt(db, job.runId, job.body, godot, unity, deviceCheckAllowed(this.ctx, job.runId)),
      godot,
      unity,
      system: system.text,
      skillVersion: system.skillVersion,
      personalSkillVersion: system.personalSkillVersion,
      builtinTools: MANAGER_BUILTIN_TOOLS,
      toolNames: MANAGER_TOOLS.map((t) => t.name),
      capabilities: withoutTried(trials, capabilitiesOf(db, { employeeId: dept.manager_id, runId: job.runId })),
      session: fresh ? { newSessionId: session } : { sessionId: session },
      ac,
    });
    const cancelling = () =>
      one<{ c: string | null }>(db, "SELECT cancel_requested_at AS c FROM project_runs WHERE id = ?", job.runId)?.c;
    if (result.ok) {
      run(
        db,
        "UPDATE manager_events SET handled_at = ?, interrupted = 0, wait_reason = '' WHERE id = ?",
        now(),
        job.eventId,
      );
      // 中止の対応で実績書を出さずに終えた場合は、AIDCが記録からまとめる（部長の最後の返答を添える）
      if (cancelling()) this.closeCancelled(job.runId, dept.manager_id, result.text);
      return;
    }
    if (result.reason === "aborted") {
      // 中止で止めた対応は、中止の受付の時点で片付けている
      if (cancelling()) return;
      // 止められた（AIDCの終了など）。結果が分からないので確認待ちにして、次に続きから行う
      run(db, "UPDATE manager_events SET interrupted = 1 WHERE id = ?", job.eventId);
      return;
    }
    const say = (body: string) =>
      postMessage(this.ctx, {
        departmentId: r.department_id,
        runId: job.runId,
        senderId: dept.manager_id as string,
        kind: "system",
        body,
      });
    const next = this.afterFailure(result, ev?.tries ?? 0);
    if (next.kind === "wait") {
      // ログインしていないときは何も始まっていないので、確認待ちにはしない。
      // 利用枠の上限は途中で止まった場合もあるため、再開のときに状況を確かめさせる
      run(
        db,
        "UPDATE manager_events SET not_before = ?, wait_reason = ?, interrupted = CASE WHEN ? = 'limit' THEN 1 ELSE interrupted END WHERE id = ?",
        next.until,
        next.reason,
        next.reason,
        job.eventId,
      );
      say(next.message);
      return;
    }
    if (next.kind === "retry") {
      run(
        db,
        "UPDATE manager_events SET tries = ?, not_before = ?, interrupted = 1, wait_reason = 'retry', error = ? WHERE id = ?",
        next.tries,
        next.until,
        result.error,
        job.eventId,
      );
      say(`部長の実行が止まりました：${result.error}\n${next.message}`);
      return;
    }
    run(
      db,
      "UPDATE manager_events SET tries = ?, failed_at = ?, error = ? WHERE id = ?",
      next.tries,
      now(),
      result.error,
      job.eventId,
    );
    if (cancelling()) {
      // 中止は止めずに締めくくる
      this.closeCancelled(job.runId, dept.manager_id);
      return;
    }
    say(
      `部長の実行が${failed(next.tries, result.reason)}ため止めました：${result.error}\n部屋で指示を送ると、止まった対応からやり直します。`,
    );
    const title = one<{ title: string }>(db, "SELECT title FROM projects WHERE id = ?", r.project_id)?.title ?? "";
    createCeoRequest(this.ctx, {
      runId: job.runId,
      departmentId: r.department_id,
      fromId: dept.manager_id,
      kind: "report",
      title: `部長の実行が止まっています：${title}`,
      body: `部長の実行が${failed(next.tries, result.reason)}ため止めました。\n理由：${result.error}\n部署の部屋で指示を送ると、止まった対応からやり直します。`,
    });
  }

  /** ステップの作業場所を用意する。git の操作に失敗したら部屋に知らせ、専用フォルダで続ける */
  private prepareWorkspace(
    runId: string,
    taskId: string,
    stepId: string,
    employeeId: string,
    say: (body: string) => void,
  ) {
    let main: string;
    try {
      main = workspaceDir(this.ctx, runId);
    } catch {
      return undefined; // 専用フォルダが見つからないときは、実行の失敗として記録される
    }
    const me = employeeById(this.opts.store.db, employeeId);
    try {
      // 取り込みの前に、利用者の commit されていない変更を控える（実行のあとに社員の変更だけを commit するため）
      snapshotMain(main, taskId);
    } catch (e) {
      say(`専用フォルダの変更を確認できませんでした：${e instanceof Error ? e.message : String(e)}`);
    }
    try {
      const p = prepareStep(this.opts.store.db, main, stepId, { name: me?.name ?? "", handle: me?.handle ?? "" });
      for (const n of p.notices) say(n);
      if (p.cwd !== main) this.bus.emit({ topic: "projects" });
      return p;
    } catch (e) {
      say(
        `作業フォルダを分けられませんでした：${e instanceof Error ? e.message : String(e)}。専用フォルダで作業します`,
      );
      return { cwd: main, note: "", notices: [] };
    }
  }

  /**
   * メンバーの変更を commit する。写しでは残った変更を commit して作業用ブランチを専用フォルダに取り込み（CEOが確かめられるように）、
   * 専用フォルダでは実行の前後で変わったファイルだけを社員の名前で commit する（利用者の変更は commit しない）
   */
  private collectWorkspace(
    runId: string,
    taskId: string,
    stepId: string,
    employeeId: string,
    cwd: string | undefined,
    say: (body: string) => void,
  ) {
    const db = this.opts.store.db;
    const s = one<{ seq: number; title: string; branch: string; workdir: string }>(
      db,
      "SELECT seq, title, branch, workdir FROM plan_steps WHERE id = ?",
      stepId,
    );
    if (!s) return;
    let main: string;
    try {
      main = workspaceDir(this.ctx, runId);
    } catch {
      return;
    }
    if (!s.workdir || cwd === main) {
      const me = employeeById(db, employeeId);
      try {
        const r = commitMemberChanges(
          main,
          taskId,
          s,
          memberIdentity({ name: me?.name ?? "", handle: me?.handle ?? "" }),
        );
        if (r.skipped.length) {
          say(
            `ステップ${s.seq}で、commit されていない変更があったファイル（${r.skipped.join("、")}）をメンバーも変えました。利用者の変更と分けられないため commit していません。確認して commit してください`,
          );
        }
      } catch (e) {
        say(`ステップ${s.seq}の変更を commit できませんでした：${e instanceof Error ? e.message : String(e)}`);
      }
      return;
    }
    try {
      collectStep(main, s);
    } catch (e) {
      say(
        `作業用ブランチ ${s.branch} を専用フォルダに取り込めませんでした：${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /**
   * 書き込み先の外への書き込みを止めたことを、部屋と業務履歴に残す（M13 段階C）。
   * メンバーには依頼文で、場所の外を変える必要があれば report_blocker で部長に知らせるよう伝えている
   */
  private recordDenied(
    job: { runId: string; taskId: string },
    employeeId: string,
    departmentId: string,
    stepId: string,
    paths: string[],
  ) {
    const db = this.opts.store.db;
    const step = one<{ seq: number; area: string }>(db, "SELECT seq, area FROM plan_steps WHERE id = ?", stepId);
    const me = employeeById(db, employeeId);
    const list = paths.slice(0, 5).join("、") + (paths.length > 5 ? ` ほか${paths.length - 5}件` : "");
    postMessage(this.ctx, {
      departmentId,
      runId: job.runId,
      senderId: employeeId,
      kind: "system",
      taskId: job.taskId,
      body: `ステップ${step?.seq}の書き込み先（${step?.area}）の外への書き込みを止めました：${list}`,
    });
    addHistory(this.ctx, {
      kind: "area_denied",
      summary: `${me?.name ?? ""}（@${me?.handle ?? ""}）の、ステップ${step?.seq}の書き込み先の外への書き込みを止めた：${list}`,
      actorId: employeeId,
      runId: job.runId,
      taskId: job.taskId,
      data: { stepId, paths },
    });
  }

  /**
   * 社員のサーバーが、この Mac の外からつながる住所で待ち受けたので止めた（Q117）。
   * 業務履歴に残し、プロジェクトの作業なら部署の部屋にも知らせる（社員には、作業の指示文で 127.0.0.1 で立てるよう伝えている）
   */
  private serverBlocked(
    a: { runId?: string; taskId?: string; employeeId: string },
    me: { name: string; handle: string },
    l: Listener,
  ) {
    const db = this.opts.store.db;
    const where = `${l.host === "*" ? "すべての住所" : l.host}のポート ${l.port}`;
    const dept = a.runId
      ? one<{ department_id: string }>(db, "SELECT department_id FROM project_runs WHERE id = ?", a.runId)
      : undefined;
    if (dept && a.runId)
      postMessage(this.ctx, {
        departmentId: dept.department_id,
        runId: a.runId,
        senderId: a.employeeId,
        kind: "system",
        taskId: a.taskId,
        body: `${where}で待ち受けたサーバーを止めました。この Mac の外からつながるためです。サーバーは 127.0.0.1 で立ててください`,
      });
    addHistory(this.ctx, {
      kind: "server_stopped",
      summary: `${me.name}（@${me.handle}）のサーバーが${where}で待ち受けたため止めた（この Mac の外からつながるため）`,
      actorId: a.employeeId,
      runId: a.runId,
      taskId: a.taskId,
      data: { host: l.host, port: l.port },
    });
  }

  /** 中止を締めくくる（すでに中止になっていれば何もしない） */
  private closeCancelled(runId: string, managerId: string, note?: string) {
    const phase = one<{ phase: string }>(
      this.opts.store.db,
      "SELECT phase FROM project_runs WHERE id = ?",
      runId,
    )?.phase;
    if (!phase || phase === "cancelled") return;
    finishCancelled(this.ctx, runId, managerId, undefined, note);
  }

  /**
   * 失敗のあとどうするかを決める。ログインしていないとき・利用枠の上限に達したときは待ってから試す（回数に数えない）。
   * それ以外は一時的な障害として、設定の回数までやり直す
   */
  private afterFailure(
    result: { reason: RunEnd; error: string },
    tries: number,
  ):
    | { kind: "wait"; reason: "login" | "limit"; until: string; message: string }
    | { kind: "retry"; tries: number; until: string; message: string }
    | { kind: "fail"; tries: number } {
    if (result.reason === "not-logged-in") {
      return {
        kind: "wait",
        reason: "login",
        until: new Date(Date.now() + LOGIN_WAIT_MS).toISOString(),
        message: "Claude Code にログインしていないため止まっています。ログインすると続きから進めます。",
      };
    }
    if (result.reason === "limit") {
      const until = markLimited(this.opts.store.db);
      this.bus.emit({ topic: "usage" }, { topic: "org" });
      return {
        kind: "wait",
        reason: "limit",
        until,
        message: `使用制限に達したため、新しい作業を止めています。${hm(until)}ごろのリセット後、回復を確認してから続きを進めます。`,
      };
    }
    const n = tries + 1;
    // 時間の上限で止めたものは、同じ指示でやり直しても超える見込みが高いため、やり直さない
    if (result.reason === "timeout") return { kind: "fail", tries: n };
    const max = this.retries();
    if (n > max) return { kind: "fail", tries: n };
    const ms = (this.opts.retryDelayMs ?? 30_000) * 2 ** (n - 1);
    return {
      kind: "retry",
      tries: n,
      until: new Date(Date.now() + ms).toISOString(),
      message: `一時的な問題の可能性があるため、${ms >= 60_000 ? `${Math.round(ms / 60_000)}分` : `${Math.round(ms / 1000)}秒`}後にやり直します（${n}/${max}回目）。`,
    };
  }

  private async runMember(job: Extract<Job, { kind: "member" }>, ac: AbortController) {
    const db = this.opts.store.db;
    const t = one<{
      assignee_id: string;
      step_id: string;
      attempt: number;
      tries: number;
      interrupted: number;
      grants: string;
      resume_note: string;
      try_skills: string;
    }>(
      db,
      "SELECT assignee_id, step_id, attempt, tries, interrupted, grants, resume_note, try_skills FROM tasks WHERE id = ?",
      job.taskId,
    );
    const r = one<{ department_id: string; project_id: string }>(
      db,
      "SELECT department_id, project_id FROM project_runs WHERE id = ?",
      job.runId,
    );
    if (!t || !r) return;
    run(
      db,
      "UPDATE tasks SET status = 'running', interrupted = 0, resume_note = '', wait_reason = '', updated_at = ? WHERE id = ?",
      now(),
      job.taskId,
    );
    // プロジェクトの詳細のフロー図（作業中の札）と、オフィスの部署の札をすぐに変える
    const changed = { topic: "projects", projectId: r.project_id } as const;
    this.bus.emit({ topic: "org" }, { topic: "runs" }, changed);
    // 差し戻しのやり直しは、同じステップの前回の会話を続ける
    // 復元したときは、それより前の会話を続けない（バックアップより後の会話が混ざるため）
    const prev = one<{ session_id: string }>(
      db,
      `SELECT a.session_id FROM agent_runs a JOIN tasks x ON x.id = a.task_id
        WHERE x.step_id = ? AND a.employee_id = ? AND a.session_id IS NOT NULL AND a.started_at > ?
        ORDER BY a.started_at DESC LIMIT 1`,
      t.step_id,
      t.assignee_id,
      restoredAt(db) ?? "",
    );
    const system = memberSystem(db, t.assignee_id, r.department_id, trialsOfRun(db, job.runId));
    const say = (body: string) =>
      postMessage(this.ctx, {
        departmentId: r.department_id,
        runId: job.runId,
        senderId: t.assignee_id,
        kind: "system",
        taskId: job.taskId,
        body,
      });
    // コードの仕事で同時に進むステップは、写しの作業用ブランチで作業し、先に終えたステップのブランチを取り込む（M13 段階C）
    const place = this.prepareWorkspace(job.runId, job.taskId, t.step_id, t.assignee_id, say);
    // 標準で試す道具は、AIDC の道具・権限・説明を渡さない（Q137）
    await this.refreshTools();
    const trials = trialsOfRun(db, job.runId);
    const godot = trials.includes("unity") ? undefined : (await this.ctx.godot?.check())?.use;
    const unity = trials.includes("unity") ? undefined : this.ctx.unity?.check().use;
    // 試すスキルの下書き（Q139 (3)）：この作業の間だけ、写しを渡す
    const draftsDir = join(this.opts.dataDir, "run", `${job.taskId}.drafts`);
    const tried = stageDrafts(this.ctx, job.runId, JSON.parse(t.try_skills) as string[], draftsDir);
    const result = await this.invoke({
      employeeId: t.assignee_id,
      runId: job.runId,
      role: "member",
      drafts: tried.drafts,
      taskId: job.taskId,
      cwd: place?.cwd,
      gitAs: employeeById(db, t.assignee_id) ?? undefined,
      prompt:
        (t.interrupted ? INTERRUPTED_MEMBER : "") +
        (t.resume_note ? `${t.resume_note}\n\n` : "") +
        memberPrompt(db, job.taskId, godot, unity, deviceCheckAllowed(this.ctx, job.runId)) +
        draftBlock(tried.drafts, tried.problems) +
        (place?.note ? `\n\n${place.note}` : ""),
      godot,
      unity,
      system: system.text,
      skillVersion: system.skillVersion,
      personalSkillVersion: system.personalSkillVersion,
      builtinTools: MEMBER_BUILTIN_TOOLS,
      toolNames: MEMBER_TOOLS.map((x) => x.name),
      // 部署・社員・プロジェクトの権限（Q110）。いまの仕組みに移る前に部長が渡した権限は、この作業の間だけ足す
      capabilities: withoutTried(
        trials,
        capabilitiesOf(db, { employeeId: t.assignee_id, runId: job.runId, extra: capabilityList(t.grants) }),
      ),
      session: prev ? { sessionId: prev.session_id } : { newSessionId: randomUUID() },
      permissionMode: "acceptEdits",
      area: stepArea(db, t.step_id),
      ac,
    }).finally(() => rmSync(draftsDir, { recursive: true, force: true }));
    if (result.denied.length) this.recordDenied(job, t.assignee_id, r.department_id, t.step_id, result.denied);
    this.collectWorkspace(job.runId, job.taskId, t.step_id, t.assignee_id, place?.cwd, say);
    // 報告の道具を使わずに終えた場合は、最後の返答を報告として扱う
    const still = one<{ status: string }>(db, "SELECT status FROM tasks WHERE id = ?", job.taskId);
    if (still?.status !== "running") return;
    const me = employeeById(db, t.assignee_id);
    const step = one<{ seq: number; title: string }>(db, "SELECT seq, title FROM plan_steps WHERE id = ?", t.step_id);
    if (result.ok) {
      callTool(
        this.ctx,
        {
          agentRunId: result.agentRunId,
          employeeId: t.assignee_id,
          runId: job.runId,
          role: "member",
          taskId: job.taskId,
        },
        "submit_report",
        {
          summary: result.text || "（報告の本文がありません）",
        },
      );
      return;
    }
    if (result.reason === "aborted") {
      // 止められた。結果が分からないので確認待ちに戻し、次に続きから行う
      run(db, "UPDATE tasks SET status = 'queued', interrupted = 1, updated_at = ? WHERE id = ?", now(), job.taskId);
      this.bus.emit({ topic: "org" }, changed);
      return;
    }
    const next = this.afterFailure(result, t.tries);
    if (next.kind === "wait" || next.kind === "retry") {
      run(
        db,
        "UPDATE tasks SET status = 'queued', interrupted = ?, tries = ?, not_before = ?, wait_reason = ?, updated_at = ? WHERE id = ?",
        next.kind === "retry" || next.reason === "limit" ? 1 : t.interrupted,
        next.kind === "retry" ? next.tries : t.tries,
        next.until,
        next.kind === "retry" ? "retry" : next.reason,
        now(),
        job.taskId,
      );
      say(next.kind === "retry" ? `${me?.name}の作業が止まりました：${result.error}\n${next.message}` : next.message);
      this.bus.emit({ topic: "org" }, changed);
      return;
    }
    run(
      db,
      "UPDATE tasks SET status = 'failed', tries = ?, report = ?, updated_at = ? WHERE id = ?",
      next.tries,
      result.error,
      now(),
      job.taskId,
    );
    addManagerEvent(
      this.ctx,
      job.runId,
      "task_failed",
      `@${me?.handle} のステップ${step?.seq}「${step?.title}」の作業が${failed(next.tries, result.reason)}ため止めました：${result.error}\n状況を判断し、${result.reason === "timeout" ? "作業を分けて request_work で依頼し直すか" : "request_work で依頼し直すか"}、message_ceo でCEOに相談してください。`,
    );
    this.bus.emit({ topic: "org" }, changed);
  }

  /**
   * 相談役の部屋で、届いた相談に答える。スレッドに溜まったCEOの相談をまとめて渡し、スレッドの会話を再開する。
   * 返答の文を相談役のメッセージとして部屋に出す。操作の案は道具（propose_operations）が部屋に出す
   */
  private async runAdvisor(job: Extract<Job, { kind: "advisor" }>, ac: AbortController) {
    const db = this.opts.store.db;
    const thread = one<{ id: string; session_id: string | null }>(
      db,
      "SELECT id, session_id FROM advisor_threads WHERE id = ?",
      job.threadId,
    );
    const asks = all<{ id: string; body: string; interrupted: number; tries: number }>(
      db,
      `SELECT id, body, interrupted, tries FROM advisor_messages
        WHERE thread_id = ? AND handled_at IS NULL AND failed_at IS NULL AND kind = 'text' ORDER BY created_at, rowid`,
      job.threadId,
    );
    if (!thread || !asks.length) return;
    const ids = JSON.stringify(asks.map((a) => a.id));
    const mark = (sql: string, ...params: (string | number | null)[]) =>
      run(db, `UPDATE advisor_messages SET ${sql} WHERE id IN (SELECT value FROM json_each(?))`, ...params, ids);
    const note = (kind: "text" | "system", body: string, senderId: string) => {
      run(
        db,
        "INSERT INTO advisor_messages (id, thread_id, sender_id, kind, body, created_at, handled_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        newId("am"),
        job.threadId,
        senderId,
        kind,
        body,
        now(),
        now(),
      );
      run(db, "UPDATE advisor_threads SET updated_at = ? WHERE id = ?", now(), job.threadId);
    };
    const adv = advisorOf(db);
    if (!adv) {
      mark("handled_at = ?", now());
      note("system", "相談役がいないため、答えられません。", company(db).ceoId);
      this.bus.emit({ topic: "advisor" });
      return;
    }
    let session = thread.session_id;
    let handover = "";
    if (!session) {
      // 復元で会話を始め直したとき（スレッドに前のやり取りがある）は、記録から引き継ぎを渡す
      handover = advisorHandover(
        db,
        job.threadId,
        asks.map((a) => a.id),
      );
      session = randomUUID();
      run(db, "UPDATE advisor_threads SET session_id = ? WHERE id = ?", session, job.threadId);
    }
    const fresh = !one<{ id: string }>(db, "SELECT id FROM agent_runs WHERE session_id = ? LIMIT 1", session);
    const system = advisorSystem(db, adv.id);
    this.bus.emit({ topic: "advisor" });
    const result = await this.invoke({
      employeeId: adv.id,
      threadId: job.threadId,
      role: "advisor",
      prompt:
        (asks.some((a) => a.interrupted) ? INTERRUPTED_ADVISOR : "") + handover + advisorPrompt(db, job.threadId, asks),
      system: system.text,
      skillVersion: system.skillVersion,
      personalSkillVersion: system.personalSkillVersion,
      builtinTools: [],
      toolNames: ADVISOR_TOOLS.map((t) => t.name),
      capabilities: [],
      session: fresh ? { newSessionId: session } : { sessionId: session },
      ac,
    });
    // 答えている間にスレッドが削除された
    if (!one(db, "SELECT id FROM advisor_threads WHERE id = ?", job.threadId)) return;
    try {
      if (result.ok) {
        mark("handled_at = ?, interrupted = 0, wait_reason = '', not_before = NULL", now());
        note("text", result.text.trim() || "（返答の文はありませんでした）", adv.id);
        return;
      }
      if (result.reason === "aborted") {
        mark("interrupted = 1");
        return;
      }
      const next = this.afterFailure(result, Math.max(...asks.map((a) => a.tries)));
      if (next.kind === "wait") {
        mark(
          "not_before = ?, wait_reason = ?, interrupted = CASE WHEN ? = 'limit' THEN 1 ELSE interrupted END",
          next.until,
          next.reason,
          next.reason,
        );
        return;
      }
      if (next.kind === "retry") {
        mark("tries = ?, not_before = ?, interrupted = 1, wait_reason = 'retry'", next.tries, next.until);
        return;
      }
      mark("tries = ?, failed_at = ?", next.tries, now());
      note(
        "system",
        `相談役の回答が${failed(next.tries, result.reason)}ため止めました：${result.error}\n「再試行」でやり直せます。`,
        adv.id,
      );
    } finally {
      this.bus.emit({ topic: "advisor" }, { topic: "org" });
    }
  }

  /** 新規雇用の案（名前・読み・ID・個別スキル・見た目の条件）。相談役が担当業務と人材像から作る */
  async draftHire(input: HireDraftInput): Promise<HireDraft> {
    const db = this.opts.store.db;
    const text = await this.oneShot("hire_draft", hirePrompt(db, input), "雇用の案");
    return parseHireDraft(db, text);
  }

  /** 部長の権限の案。CEOが書いた文章から、実行時に確かめられる項目を選ぶ */
  async draftAuthority(input: AuthorityDraftInput): Promise<AuthorityDraft> {
    const db = this.opts.store.db;
    const text = await this.oneShot("authority_draft", authorityPrompt(db, input), "権限の案");
    return parseAuthorityDraft(db, input, text);
  }

  /**
   * 相談役を道具なしで1回だけ動かし、返答の文を返す（案づくり）。実行記録には目的（purpose）を残し、
   * 利用量は相談役に数える。プロジェクトの実行とは別に、すぐ動かす（CEOが画面で待っているため）
   */
  private async oneShot(purpose: string, prompt: string, label: string): Promise<string> {
    const db = this.opts.store.db;
    const adv = one<{
      id: string;
      name: string;
      handle: string;
      model: string | null;
      effort: string | null;
      skill_version: number;
    }>(
      db,
      "SELECT id, name, handle, model, effort, skill_version FROM employees WHERE position = 'advisor' AND status = 'active' LIMIT 1",
    );
    if (!adv) throw new OperationError("相談役がいないため、案を作れません", 409);
    if (limitedUntil(db)) throw new OperationError("使用制限に達しているため、現在は案を作れません", 409);
    const model = adv.model || settingValue(db, "ai.manager.model") || null;
    const effort = adv.effort || settingValue(db, "ai.manager.effort") || null;
    const agentRunId = newId("ar");
    run(
      db,
      `INSERT INTO agent_runs (id, employee_id, model, effort, personal_skill_version, permissions, connector, settings_version, purpose, status, started_at)
       VALUES (?, ?, ?, ?, ?, '[]', ?, ?, ?, 'running', ?)`,
      agentRunId,
      adv.id,
      model,
      effort,
      adv.skill_version,
      this.opts.agent.mode,
      settingsVersion(db),
      purpose,
      now(),
    );
    this.bus.emit({ topic: "runs" });
    const cwd = join(this.opts.dataDir, "drafts");
    mkdirSync(cwd, { recursive: true, mode: 0o700 });
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 3 * 60_000);
    let text = "";
    let error = "";
    let ok = false;
    let reason: FinishReason = "error";
    let cost: number | undefined;
    try {
      for await (const e of this.opts.agent.run({
        prompt,
        cwd,
        model: model ?? undefined,
        effort: (effort ?? undefined) as Effort | undefined,
        tools: [],
        appendSystemPrompt: DRAFT_SYSTEM,
        replayKey: `draft/${purpose.replace("_", "-")}`,
        recordPath: this.opts.recordDir ? join(this.opts.recordDir, `draft-${purpose}.jsonl`) : undefined,
        signal: ac.signal,
      })) {
        if (e.kind === "text" && !e.parentToolUseId) text = e.text;
        if (e.kind === "limit") {
          recordLimit(db, e.status, e.windows);
          run(db, "UPDATE agent_runs SET usage = ? WHERE id = ?", JSON.stringify(e.windows), agentRunId);
          this.bus.emit({ topic: "usage" });
        }
        if (e.kind === "finished") {
          ok = e.ok;
          reason = e.reason ?? (e.ok ? "completed" : "error");
          error = e.error ?? "";
          cost = e.costUsd;
          if (e.result) text = e.result;
        }
      }
    } catch (e) {
      ok = false;
      reason = ac.signal.aborted ? "aborted" : "error";
      error = ac.signal.aborted ? "時間がかかりすぎたため止めました" : e instanceof Error ? e.message : String(e);
    } finally {
      clearTimeout(timer);
    }
    run(
      db,
      "UPDATE agent_runs SET status = ?, reason = ?, result = ?, error = ?, cost_usd = ?, ended_at = ? WHERE id = ?",
      ok ? "completed" : reason === "aborted" ? "aborted" : "failed",
      reason,
      text,
      error,
      cost ?? null,
      now(),
      agentRunId,
    );
    addHistory(this.ctx, {
      kind: "agent_run",
      summary: `${adv.name}（相談役）が${label}を作成：${ok ? "完了" : `失敗（${error}）`}`,
      actorId: adv.id,
      data: { agentRunId, cost, purpose },
    });
    this.bus.emit({ topic: "runs" }, { topic: "usage" });
    if (!ok) throw new OperationError(`${label}を作れませんでした：${error || "AIの実行に失敗しました"}`, 502);
    return text;
  }

  private taskRunning(taskId: string): boolean {
    return one<{ status: string }>(this.ctx.db, "SELECT status FROM tasks WHERE id = ?", taskId)?.status === "running";
  }

  /** AIを1回動かし、実行記録を残す */
  private async invoke(a: {
    employeeId: string;
    /** プロジェクトの回（相談役は持たない） */
    runId?: string;
    /** 相談役が答えるスレッド */
    threadId?: string;
    role: "manager" | "member" | "advisor";
    eventId?: string;
    taskId?: string;
    /** 動かす場所（省くとプロジェクトの作業フォルダ） */
    cwd?: string;
    /** この作業でだけ試すスキルの下書きの写し（Q139 (3)） */
    drafts?: { name: string; dir: string }[];
    /** git のリポジトリで動かすメンバーの commit の作者 */
    gitAs?: { name: string; handle: string };
    prompt: string;
    /** この Mac で使える Godot（Q122 (10)）。条件に合えば、AIDC のスキル「godot」を付ける */
    godot?: GodotUse;
    /** この Mac で使える Unity（Q122 (11)）。条件に合えば、Unity を動かす道具とスキル「unity」を渡す */
    unity?: UnityUse;
    system: string;
    skillVersion?: number;
    personalSkillVersion?: number;
    builtinTools: string[];
    toolNames: string[];
    /** この実行に使わせる権限（社員とプロジェクトの権限で決まったもの。Q110） */
    capabilities: Capability[];
    session: { sessionId?: string; newSessionId?: string };
    permissionMode?: AgentRunRequest["permissionMode"];
    /** 書き込み先と、同時に進むほかのステップの場所（作業フォルダからの相対。M13 段階C） */
    area?: { paths: string[]; others: string[] };
    /** 止めるための合図（中止・AIDCの終了） */
    ac: AbortController;
  }): Promise<{
    ok: boolean;
    reason: RunEnd;
    text: string;
    error: string;
    agentRunId: string;
    /** 書き込み先の外への書き込みで断られたファイル（作業フォルダからの相対） */
    denied: string[];
  }> {
    const db = this.opts.store.db;
    const me = employeeById(db, a.employeeId);
    if (!me) throw new Error("社員が見つかりません");
    // 記録した応答の名前。プロジェクトでは回ごとに「@ID-回」、相談役は「advisor/advisor-回」（流れの名前によらない）
    const n =
      (a.runId
        ? one<{ n: number }>(
            db,
            "SELECT count(*) AS n FROM agent_runs WHERE run_id = ? AND employee_id = ?",
            a.runId,
            a.employeeId,
          )?.n
        : one<{ n: number }>(db, "SELECT count(*) AS n FROM agent_runs WHERE purpose = 'advisor'")?.n) ?? 0;
    const turnKey = `${a.runId ? me.handle : "advisor"}-${String(n + 1).padStart(2, "0")}`;
    const replayKey = a.runId
      ? this.opts.replayScenario && `${this.opts.replayScenario}/${turnKey}`
      : `advisor/${turnKey}`;
    const agentRunId = newId("ar");
    const runStarted = Date.now();
    const perm = a.runId
      ? toolsFor(db, a.capabilities)
      : { tools: [], allowed: [], sandbox: false, browser: false, ios: false, workflow: false };
    // サンドボックスの選択（Q124）。相談役はコマンドを持たない
    const fence: Fence = a.runId && a.role !== "advisor" ? fenceOf(db, a.runId) : "standard";
    const external = settingValue(db, "access.external");
    // ローカルサーバー：サンドボックス「標準」とサンドボックスなしのコマンド（「強化」は待ち受けない。Q117・Q124。見張りはどのサンドボックスでも続ける）
    const servers = perm.sandbox && fence !== "standard";
    const tried = a.runId ? trialsOfRun(db, a.runId) : [];
    const github = a.runId && a.role !== "advisor" ? githubLevels(a.capabilities) : {};
    const githubTools = githubToolDefs(github).map((t) => `mcp__aidc__${t.name}`);
    // UltraCode（Q127）：権限のある部長・メンバーの起動だけで渡す（相談役と案づくりには渡さない）。規模は設定 › 実行
    const size = workflowSize(db);
    const workflow: AgentRunRequest["workflow"] =
      perm.workflow && a.runId && a.role !== "advisor"
        ? { sizeGuideline: size, maxConcurrentAgents: WORKFLOW_MAX_CONCURRENT[size] }
        : undefined;
    // 社員ごとのモデルと effort レベルがなければ、設定の管理役・実務役の初期値を使う（要件「認証と使用量」）。相談役は管理役の値
    const kind = a.role === "member" ? "member" : "manager";
    const model = me.model || settingValue(db, `ai.${kind}.model`) || null;
    const effort = me.effort || settingValue(db, `ai.${kind}.effort`) || null;
    run(
      db,
      `INSERT INTO agent_runs (id, run_id, task_id, event_id, employee_id, session_id, model, effort, role_skill_version, personal_skill_version, permissions, connector, settings_version, purpose, advisor_thread_id, status, started_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?)`,
      agentRunId,
      a.runId ?? null,
      a.taskId ?? null,
      a.eventId ?? null,
      a.employeeId,
      null,
      model,
      effort,
      a.skillVersion ?? null,
      a.personalSkillVersion ?? null,
      JSON.stringify(a.capabilities),
      this.opts.agent.mode,
      settingsVersion(db),
      a.role === "advisor" ? "advisor" : "",
      a.threadId ?? null,
      now(),
    );
    this.bus.emit({ topic: "org" }, { topic: "runs" });

    const caller: Caller = {
      agentRunId,
      employeeId: a.employeeId,
      runId: a.runId ?? "",
      role: a.role,
      taskId: a.taskId,
      threadId: a.threadId,
      browser: perm.browser && a.role !== "advisor",
      // ローカルサーバーを許した社員（部長もメンバーも）が使う道具（サーバーを止める、iOS での確認。Q117・Q119）
      servers: servers && a.role !== "advisor",
      tried,
      ios: perm.ios && servers && a.role !== "advisor",
      signal: a.ac.signal,
      // GitHub の接続の権限（リポジトリごとの段階）。道具は AIDC が sandbox の外で動かす（Q112）
      github: Object.keys(github).length ? github : undefined,
      // スキル・道具の導入の申請と、導入したあとの確認の報告（Q139）
      install: a.role !== "advisor" && a.capabilities.includes("install") && external === "all",
      checking: a.role !== "advisor" && !!a.runId && toolsToCheck(db, a.employeeId, a.runId).length > 0,
      // 範囲外の操作はCEOに確認する（部長・メンバーのプロジェクトの実行。相談役は断るまま。Q123）
      confirm: a.role !== "advisor" && !!a.runId,
    };
    const token = randomBytes(24).toString("base64url");
    this.callers.set(token, caller);
    const runDir = join(this.opts.dataDir, "run");
    mkdirSync(runDir, { recursive: true, mode: 0o700 });
    const mcpFile = join(runDir, `${agentRunId}.mcp.json`);
    writeFileSync(
      mcpFile,
      JSON.stringify({
        mcpServers: {
          aidc: {
            type: "http",
            url: this.mcpUrl ?? "http://127.0.0.1:0/mcp",
            headers: { Authorization: `Bearer ${token}` },
            // 確認の道具はCEOの返事を30分まで待つ（短いと時間切れの誤りになり、操作は断られる。技術検証 M18 t2 H2）
            timeout: caller.confirm ? Math.max(TOOL_TIMEOUT_MS, OP_WAIT_MS + 120_000) : TOOL_TIMEOUT_MS,
          },
        },
      }),
      { mode: 0o600 },
    );
    // フックから AIDC に問い合わせるときの合言葉（コマンドの引数に出さないよう、ファイルで渡す。Q123）
    const hookFile = join(runDir, `${agentRunId}.hook`);
    // 社員に渡すスキルの置き場。合言葉を置く run は社員に読ませないため、分けて置く（中にすると、スキルの付属のファイルを
    // 社員が読めない。M27）。サンドボックス「標準」で書かせない場所に入るよう、先に作っておく
    const skillsDir = join(this.opts.dataDir, "run-skills");
    mkdirSync(skillsDir, { recursive: true, mode: 0o700 });
    const toolsDir = join(skillsDir, `${agentRunId}.tools`);
    if (caller.confirm) writeFileSync(hookFile, `Authorization: Bearer ${token}\n`, { mode: 0o600 });
    const mode = caller.confirm && a.runId ? permissionModeOf(this.ctx, a.runId) : undefined;
    // 許可ルールと、サンドボックスの外で動かすコマンド（Q135・Q136）。部長とメンバーのプロジェクトの実行だけに効く
    const rules =
      caller.confirm && a.runId
        ? rulesForRun(db, { employeeId: a.employeeId, runId: a.runId, manual: mode === "ask", fence, external })
        : undefined;
    caller.rules = rules;
    const bash = (list: string[]) => list.map((c) => `Bash(${c})`);
    const ac = a.ac;
    let text = "";
    let error = "";
    let ok = false;
    let reason: RunEnd = "error";
    let cost: number | undefined;
    let workdir = "";
    const deniedPaths: string[] = [];
    // UltraCode のワークフロー（Q127）：裏で動いているタスク、終わったタスクの数、サブエージェントのトークン数の合計
    const background = new Set<string>();
    let backgroundDone = 0;
    let finishedCount = 0;
    let subagentTokens: number | undefined;
    let watch: ServerWatch | undefined;
    let runEnded: (() => void) | undefined;
    try {
      // 作業フォルダ（専用フォルダが見つからない・登録した場所の外にあるときは、失敗として記録する）
      let cwd = join(this.opts.dataDir, "advisor");
      if (a.cwd) cwd = a.cwd;
      else if (a.runId) cwd = workspaceDir(this.ctx, a.runId);
      else mkdirSync(cwd, { recursive: true, mode: 0o700 });
      workdir = cwd;
      caller.cwd = cwd;
      // 書き込み先：ファイルの道具は許可の決まりで、sandbox の中の Bash は場所の外にあるものを並べて止める
      const area = a.area?.paths.length ? { ...a.area, paths: areaWithCache(a.area.paths) } : undefined;
      const abs = (p: string) => join(cwd, p).replace(/\/+$/, "");
      const writeArea = area?.paths.map(abs);
      caller.writeArea = writeArea;
      // 部長のコマンドは確かめるためだけに使う。いまある成果のファイルは書かせない（直しはメンバーに差し戻す。Q120、技術検証 t18）
      const areaDeny = !perm.sandbox
        ? []
        : a.role === "manager"
          ? resultEntries(cwd).map(abs)
          : area
            ? [...new Set([...area.others, ...outsideEntries(cwd, area.paths)])].map(abs)
            : [];
      // AIDC の合言葉（MCP）・保存データ・保存庫を、ファイルの道具にもコマンドにも読ませない（M15。ローカルサーバーを許すと、
      // sandbox の中から 127.0.0.1 の AIDC にもつながるため）。コマンドにはデータ領域ごと読ませず、作業フォルダだけ読み直せる
      const dataDir = realOf(this.opts.dataDir);
      const secret = ["run", "vault", "backups", "aidc.sqlite", "aidc.sqlite-wal", "aidc.sqlite-shm"].map((x) =>
        join(dataDir, x),
      );
      // Expo にログインしていると、ホームフォルダの .expo にその情報が残る（Q119）
      const expoHome = join(homedir(), ".expo");
      const fenceInput: FenceInput = {
        fence,
        external,
        home: homedir(),
        dataDir,
        cwd: realOf(cwd),
        workspace: a.runId ? join(dataDir, "workspaces", a.runId) : undefined,
        skills: join(realOf(skillsDir), `${agentRunId}.tools`),
        otherFolders: a.runId ? otherProjectFolders(db, a.runId) : [],
        macTmp: macTempDir(),
        ownTmp: ownTmpDir(),
      };
      const plan = fencePlan(fenceInput);
      const denyWrite = [...areaDeny, ...plan.denyWrite];
      caller.askDomains = plan.askDomains;
      // Unity を動かす道具と、ゲームの画面を写す道具（Q122 (11)・(12)）。AIDC が自分のサンドボックスで囲むので、
      // 読ませない場所は、プロジェクトがサンドボックスなしでも「標準」と同じにする
      const on = perm.sandbox && a.role !== "advisor";
      const godot = on ? godotFor(a.godot, a.capabilities, fence) : undefined;
      const unity = on ? unityFor(a.unity, a.capabilities, fence) : undefined;
      if (godot || unity) {
        const w = fencePlan({ ...fenceInput, fence: "wide" });
        const seal = { denyRead: w.denyRead, allowRead: w.allowRead };
        caller.capture = { ...seal, godot };
        if (unity && a.role === "member")
          caller.unity = {
            use: unity,
            scope: { ...seal, denyWrite: areaDeny.map(realOf), main: a.runId && workspaceDir(this.ctx, a.runId) },
          };
      }
      // 素材を使う道具（Q126）：プロジェクトで使う素材が選ばれているメンバーに渡す
      if (a.role === "member" && a.runId && runHasAssets(db, a.runId)) caller.assets = true;
      // 実機で確かめる道具（Q128）：CEO がプロジェクトで端末を許し、外部送信の制限が「権限に従う」のとき、部長とメンバーに渡す
      if (a.role !== "advisor" && a.runId && deviceCheckAllowed(this.ctx, a.runId)) caller.device = true;
      // コマンドの環境：道具の一時ファイルを作業フォルダに置かせる。ローカルサーバーを許すときは、社員ごとのポートを渡す
      const port = servers ? await freePort().catch(() => undefined) : undefined;
      const env = {
        // Finder から開いたアプリは PATH が短いため、利用者のシェルと同じ場所から道具を探せるようにする
        ...(perm.sandbox && { ...commandEnv(cwd, port), ...CLEAN_ENV, PATH: await userPath() }),
        ...(a.gitAs && isRepo(cwd) && identityEnv(a.gitAs)),
      };
      // CEOのスキル・プラグイン・MCP（Q125）：起動のたびに、いまある道具から社員に付いたものを決めて渡す
      const claudeTools =
        a.role === "advisor"
          ? undefined
          : claudeToolsFor(db, a.capabilities, {
              plugins: this.plugins,
              dir: toolsDir,
              external: externalMode(db),
              drafts: a.drafts,
              own: [
                ...(godot ? [{ name: GODOT_SKILL_NAME, content: GODOT_SKILL }] : []),
                ...(unity ? [{ name: UNITY_SKILL_NAME, content: UNITY_SKILL }] : []),
              ],
            });
      // 許していない MCP がつながっていたら、社員が動く前に止め、使わせないものに足してもう一度だけ始める（Q125）
      let blocked: string[] = [];
      const start = (session: typeof a.session) =>
        this.opts.agent.run({
          prompt: a.prompt,
          cwd,
          ...(claudeTools && {
            claudeTools: {
              pluginDirs: claudeTools.pluginDirs,
              skills: claudeTools.skills,
              readDirs: claudeTools.readDirs,
              ...(claudeTools.mcp && { mcp: { denied: [...claudeTools.mcp.denied, ...blocked] } }),
            },
          }),
          ...(workflow && { workflow }),
          model: model ?? undefined,
          effort: (effort ?? undefined) as Effort | undefined,
          // 「サーバーを止める」を標準で試すときは、裏で動かした Bash を止める Claude Code の道具を渡す（Q137。技術検証 M27 t10）
          tools: [...a.builtinTools, ...perm.tools, ...(servers && tried.includes("server") ? ["TaskStop"] : [])],
          allowedTools: [...a.toolNames.map((x) => `mcp__aidc__${x}`), ...githubTools, ...perm.allowed],
          sandbox: (perm.sandbox && plan.sandbox) || undefined,
          appendSystemPrompt: a.system,
          mcpConfig: mcpFile,
          permissionMode: mode === "auto" ? "auto" : a.permissionMode,
          ...(rules && {
            permissionRules: {
              allow: [...bash(rules.allow), ...rules.mcp.allow],
              ask: [...bash([...rules.ask, ...rules.promptOnly]), ...rules.mcp.ask],
              deny: [...bash(rules.deny), ...rules.mcp.deny],
            },
            outsideCommands: rules.outside,
          }),
          ...(caller.confirm && {
            permissionPromptTool: `mcp__aidc__${PROMPT_TOOL}`,
            askUnsandboxed: true,
            askDomains: plan.askDomains,
            // サンドボックスの外の実行などは、フックの中でCEOの返事を30分まで待つ
            hookCommand: hookCommand(
              hookFile,
              (this.mcpUrl ?? "http://127.0.0.1:0/mcp").replace(/\/mcp$/, "/hook"),
              HOOK_WAIT_SEC,
            ),
            hookTimeout: HOOK_WAIT_SEC + 60,
            ...(mode === "auto" && { autoModeRules: policyRules(db) }),
          }),
          writeArea,
          allowWrite: plan.allowWrite.length ? plan.allowWrite : undefined,
          denyWrite: denyWrite.length ? denyWrite : undefined,
          denyReadFiles: [...secret, expoHome],
          ...(perm.sandbox && plan.sandbox && { denyRead: plan.denyRead, allowRead: plan.allowRead }),
          network: plan.sandbox ? plan.network : undefined,
          ...((Object.keys(env).length || claudeTools?.mcp) && {
            env: { ...env, ...(claudeTools?.mcp && playwrightEnv(cwd)) },
          }),
          ...session,
          replayKey: replayKey || undefined,
          recordPath: this.opts.recordDir ? join(this.opts.recordDir, `${turnKey}.jsonl`) : undefined,
          toolHandler: async (name, input) => callToolAsync(this.ctx, caller, name, input),
          signal: ac.signal,
        });
      // 5秒を過ぎて遅れてつながったものは始まりの知らせに出ないので、使おうとした時点で断る（Q125）
      if (claudeTools?.mcp) caller.mcpExpected = claudeTools.expected;
      let stream = start(a.session);
      let again = true;
      while (again) {
        again = false;
        for await (const e of stream) {
          if (e.kind === "started" && e.mcpServers) {
            const extra = unexpectedServers(claudeTools, e.mcpServers);
            if (extra.length) {
              if (blocked.length)
                throw new Error(
                  `許可していない MCP（${extra.join("、")}）がつながったため、作業を始めませんでした。設定 › ツールで確認してください`,
                );
              blocked = extra;
              foundNewMcp(this.ctx, extra, { actorId: a.employeeId, runId: a.runId, taskId: a.taskId });
              // 新しく始める会話は、始めかけた番号をもう使えない
              const old = a.session.newSessionId;
              const session = old ? { newSessionId: randomUUID() } : a.session;
              // 部長の次の対応が、始め直した会話を再開できるようにする
              if (old)
                run(
                  db,
                  "UPDATE project_runs SET manager_session = ? WHERE manager_session = ?",
                  session.newSessionId ?? null,
                  old,
                );
              stream = start(session);
              again = true;
              break;
            }
            learnMcpTools(db, e.mcpServers, e.tools ?? [], rules?.mcp.deny ?? []);
          }
          if (e.kind === "process") {
            run(db, "UPDATE agent_runs SET pid = ? WHERE id = ?", e.pid, agentRunId);
            // 同じフォルダで動くほかの社員の見張りに、この実行を止めさせない（見張りの付かない実行も知らせる）
            runEnded?.();
            runEnded = ServerWatch.running(e.pid);
            // ローカルサーバーの見張り：外からつながる住所で待ち受けたものは止め、終わったら残りを止める（Q117）
            if (servers) {
              watch?.stop();
              watch = new ServerWatch({
                rootPid: e.pid,
                cwd: realOf(cwd),
                onBlocked: (l) => this.serverBlocked(a, me, l),
                allowed: outsideBins(rules?.outside ?? []),
              }).start();
              // 見張りは1秒おきなので、立てたばかりのサーバーも見つかるよう、聞かれたときに見直す
              caller.serverPorts = () => {
                watch?.tick();
                return watch?.ports() ?? [];
              };
              caller.stopServer = (port) => watch?.stopPort(port) ?? false;
            }
          }
          if (e.kind === "started" && e.sessionId) {
            run(db, "UPDATE agent_runs SET session_id = ? WHERE id = ?", e.sessionId, agentRunId);
          }
          if (e.kind === "text" && !e.parentToolUseId) text = e.text;
          // 操作の記録：実行しようとしたコマンド（Q123 (7)）
          if (e.kind === "tool" && e.name === "Bash" && caller.confirm) recordCommand(this.ctx, caller, e.input);
          if (e.kind === "tool" && isMcpOp(e.name) && caller.confirm) recordMcpUse(this.ctx, caller, e.name);
          // 操作の記録：起動したワークフロー（確認なしで許すため、名前・説明・段階を残す。Q127）
          if (e.kind === "tool" && e.name === "Workflow" && !e.parentToolUseId)
            recordWorkflow(this.ctx, caller, e.input);
          if (e.kind === "background") {
            if (e.state === "started") background.add(e.taskId);
            if (e.state === "done") {
              // 始まりを見ていないタスク（ワークフローでない裏のコマンドなど）の知らせでは、切り上げの判断を変えない
              if (background.delete(e.taskId)) backgroundDone++;
              if (e.tokens !== undefined) subagentTokens = (subagentTokens ?? 0) + e.tokens;
            }
          }
          if (e.kind === "limit") {
            recordLimit(db, e.status, e.windows);
            run(db, "UPDATE agent_runs SET usage = ? WHERE id = ?", JSON.stringify(e.windows), agentRunId);
            this.bus.emit({ topic: "usage" });
          }
          if (e.kind === "finished") {
            finishedCount++;
            // ワークフローを使った回では result が2回以上来る（起動した回と、完了の知らせを受けた回）。結果の文・成否・料金は
            // 最後のものを使う（料金は会話の通算で、どの result も同じ値。前の回の分は最後に1回だけ引く）
            ok = e.ok;
            reason = e.reason ?? (e.ok ? "completed" : "error");
            error = e.error ?? "";
            cost = e.costUsd;
            if (e.result) text = e.result;
            for (const d of e.denied ?? []) if (FILE_TOOLS.has(d.tool) && d.target) deniedPaths.push(d.target);
            if (caller.confirm) recordDenied(this.ctx, caller, e.denied ?? []);
            // Claude Code は、裏で動かしたコマンド（ローカルサーバーなど）が残っていると、最後の返答のあとも終わるのを
            // 10分ほど待つ。報告を出し終えた作業では待たずに切り上げる（読むのをやめると接続がグループごと止め、
            // 残ったサーバーは下の見張りが止める）。まだ報告していないときは、裏の試験などの続きがありうるので待つ
            // ワークフローが裏で動いている間と、完了の知らせを受けた回の result がまだ来ていない間は切り上げない（Q127）
            const settled = background.size === 0 && finishedCount > backgroundDone;
            if (settled && e.ok && a.taskId && !this.taskRunning(a.taskId)) break;
            // 部長は、自分で立てたサーバーだけが残っていれば待たずに切り上げる（ほかの報告を待たせないため。Q120）
            if (settled && e.ok && a.role === "manager" && watch?.ports().length) break;
          }
        }
      }
    } catch (e) {
      ok = false;
      reason = ac.signal.aborted ? "aborted" : "error";
      error = e instanceof Error ? e.message : String(e);
    } finally {
      this.callers.delete(token);
      rmSync(mcpFile, { force: true });
      rmSync(hookFile, { force: true });
      rmSync(toolsDir, { recursive: true, force: true });
      withdrawForRun(this.ctx, agentRunId);
      watch?.stop();
      runEnded?.();
      // サンドボックスの中で起動した Xcode の常駐の道具は、制限を引き継いで残り、CEO の Xcode の組み立てまで壊すため止める
      // （Q122 (9)、技術検証 M19 t7）
      if (perm.sandbox && a.capabilities.includes("command"))
        void this.ctx.iphone?.o.tool.stopHelpers(runStarted).catch(() => {});
    }
    // ワークフローの完了の知らせが来ないまま終わったら、中断として扱う（止めたときも Claude Code は成功の result を返す。
    // 技術検証 UltraCode t2）
    if (background.size > 0) {
      ok = false;
      if (reason === "completed") reason = "error";
      error ||= "ワークフローが完了する前に実行が終わりました";
    }
    const timedOut = !ok && ac.signal.aborted && ac.signal.reason === TIMEOUT;
    if (timedOut) {
      reason = "timeout";
      error = `1回の作業の時間の上限（${Math.round(this.taskLimitMs() / 60_000)}分）を超えたため止めました`;
    }
    // 上限で止まらずに終わったら、利用枠は回復している
    if (ok) clearLimited(db);
    if (cost !== undefined) cost = ownCost(db, agentRunId, cost);
    run(
      db,
      "UPDATE agent_runs SET status = ?, reason = ?, result = ?, error = ?, cost_usd = ?, subagent_tokens = ?, ended_at = ? WHERE id = ?",
      ok ? "completed" : timedOut ? "failed" : reason === "aborted" || ac.signal.aborted ? "aborted" : "failed",
      ac.signal.aborted && !ok && !timedOut ? "aborted" : reason,
      text,
      error,
      cost ?? null,
      subagentTokens ?? null,
      now(),
      agentRunId,
    );
    addHistory(this.ctx, {
      kind: "agent_run",
      summary: `${me.name}（@${me.handle}）の${a.role === "advisor" ? "相談への回答" : "実行"}：${ok ? "完了" : `失敗（${error}）`}`,
      actorId: a.employeeId,
      runId: a.runId,
      taskId: a.taskId,
      data: {
        agentRunId,
        cost,
        ...(subagentTokens !== undefined && { subagentTokens }),
        ...(a.threadId && { threadId: a.threadId }),
      },
    });
    this.bus.emit({ topic: "org" }, { topic: "runs" }, { topic: "usage" });
    if (!ok && ac.signal.aborted && !timedOut) reason = "aborted";
    const denied = [...new Set(deniedPaths.map((p) => (workdir ? relative(workdir, p) || p : p)))];
    return { ok, reason, text, error, agentRunId, denied };
  }
}

/** フックのコマンド：AIDC に道具の入力を送り、返った決まり（許可・拒否）をそのまま返す。失敗しても止めない（Q123） */
/** フックが AIDC の答えを待つ時間（秒）。CEOの返事を待つ時間に余裕を足す */
const HOOK_WAIT_SEC = Math.ceil((OP_WAIT_MS + 60_000) / 1000);

export function hookCommand(headerFile: string, url: string, maxSec = 20): string {
  const q = (v: string) => `'${v.replace(/'/g, "'\\''")}'`;
  return `/usr/bin/curl -s -m ${maxSec} -H ${q(`@${headerFile}`)} -H 'content-type: application/json' --data-binary @- ${q(url)}; exit 0`;
}

/** 操作の記録：社員が実行しようとしたコマンド（Q123 (7)） */
function recordCommand(ctx: Ctx, caller: Caller, input: unknown) {
  const i = (input ?? {}) as { command?: unknown; dangerouslyDisableSandbox?: unknown };
  if (typeof i.command !== "string") return;
  const outside = i.dangerouslyDisableSandbox === true || matchesPlain(caller.rules?.outside ?? [], i.command);
  addHistory(ctx, {
    kind: "op:command",
    summary: `${outside ? "サンドボックスの外で" : ""}コマンド：${i.command.slice(0, 300)}`,
    actorId: caller.employeeId,
    runId: caller.runId,
    taskId: caller.taskId,
    data: { unsandboxed: outside },
  });
}

/** 操作の記録：社員が使った MCP の操作（名前だけ。渡した内容は残さない） */
function recordMcpUse(ctx: Ctx, caller: Caller, tool: string) {
  // 許していない MCP の操作は、断ったことだけを残す（op-confirm.ts）
  if (unexpectedMcpTool(caller.mcpExpected, tool)) return;
  learnUsedMcpTool(ctx.db, tool);
  addHistory(ctx, {
    kind: "op:mcp",
    summary: `${mcpToolLabel(ctx.db, tool)} を使用`,
    actorId: caller.employeeId,
    runId: caller.runId,
    taskId: caller.taskId,
    data: { tool },
  });
}

/** 操作の記録：社員が起動したワークフロー（Q127）。スクリプトの meta の名前・説明・段階を残す */
function recordWorkflow(ctx: Ctx, caller: Caller, input: unknown) {
  // 保存したスクリプトのファイル（scriptPath）や名前（name）での起動も、確認なしで許すため記録から漏らさない
  const raw = (input ?? {}) as { script?: unknown };
  const script = typeof raw.script === "string" ? raw.script : JSON.stringify(raw);
  const meta = workflowMeta(script);
  const summary = meta.name
    ? `ワークフロー：${meta.name}${meta.description ? `（${meta.description}）` : ""}${meta.phases.length ? ` 段階：${meta.phases.join("・")}` : ""}`
    : `ワークフロー：${script.slice(0, 200)}`;
  addHistory(ctx, {
    kind: "op:workflow",
    summary: summary.slice(0, 500),
    actorId: caller.employeeId,
    runId: caller.runId,
    taskId: caller.taskId,
    data: meta.name ? { name: meta.name, description: meta.description, phases: meta.phases } : {},
  });
}

/** 操作の記録：許されずに実行されなかった操作（分類器が止めたもの、CEOが却下したものなど） */
function recordDenied(ctx: Ctx, caller: Caller, denied: { tool: string; target: string }[]) {
  for (const d of denied)
    addHistory(ctx, {
      kind: "op:blocked",
      summary: `実行されなかった操作：${isMcpOp(d.tool) ? mcpToolLabel(ctx.db, d.tool) : d.tool}${d.target ? `（${d.target.slice(0, 200)}）` : ""}`,
      actorId: caller.employeeId,
      runId: caller.runId,
      taskId: caller.taskId,
      data: { tool: d.tool },
    });
}
