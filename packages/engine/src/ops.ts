import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { ToolInstaller } from "@aidc/agent";
import {
  addCapability,
  type Capability,
  type CeoRequestKind,
  type MessageKind,
  type PermissionScope,
} from "@aidc/shared";
import type { captureApp } from "./app-capture.ts";
import type { checkInBrowser } from "./browser.ts";
import type { ChangeBus } from "./bus.ts";
import type { SecretVault } from "./connections.ts";
import type { ExpoDeliveries } from "./expo-go.ts";
import type { GithubDeps } from "./github.ts";
import type { GodotChecks } from "./godot.ts";
import type { IosHost } from "./ios.ts";
import type { IphoneInstalls } from "./iphone.ts";
import type { ToolCheck } from "./mac-tools.ts";
import { tokenize } from "./names.ts";
import { capabilityLabel, folderAllowed, isDefaultTool, ownCapabilities } from "./permissions.ts";
import { company, currentPlan, employeeRows, latestRun } from "./queries.ts";
import { afterRunEnded } from "./schedule.ts";
import { maskText, textOf } from "./secrets.ts";
import { audienceOf, gateOf } from "./tool-gate.ts";
import type { Tryouts } from "./tryout.ts";
import type { UnityChecks } from "./unity.ts";
import type { UnityHost } from "./unity-run.ts";
import { all, newId, now, one, run } from "./util.ts";
import { cleanupWorkspaces } from "./workspaces.ts";

/** 書き込みに使う共通の文脈 */
export interface Ctx {
  db: DatabaseSync;
  bus: ChangeBus;
  /** 利用者のデータ領域（資料室・作業フォルダを置く） */
  dataDir: string;
  /** 次の実行を検討させる（実行管理） */
  kick(): void;
  /** 回の実行中のAIに終了を求める（中止のとき） */
  abortRun?(runId: string): void;
  /** CEOが操作した端末（APIの入口で決める。AIの道具による操作では空） */
  device?: string;
  /** ブラウザでの確認の代わり（試験用。なければ Chrome を起動する） */
  checkInBrowser?: typeof checkInBrowser;
  /** iOS での確認（Q119） */
  ios?: IosHost;
  /** プレビュー（Q122） */
  tryouts?: Tryouts;
  /** Expo Go に届ける（Q122 (8)） */
  expo?: ExpoDeliveries;
  /** iPhone に入れる（Q122 (9)） */
  iphone?: IphoneInstalls;
  /** Godot の確かめ（Q122 (10)） */
  godot?: GodotChecks;
  /** Unity の確かめと、Unity を動かす人（Q122 (11)） */
  unity?: UnityChecks;
  unityHost?: Pick<UnityHost, "run" | "stop">;
  /** ゲームの画面を写す（試験では差し替える。Q122 (12)） */
  captureApp?: typeof captureApp;
  /** 道具がこの Mac に入っているかの確かめ（試験では差し替える。Q118） */
  checkTool?: (command: string) => Promise<ToolCheck>;
  /** スキル・プラグイン・MCP を、Claude Code の標準のコマンドで入れる・外す（試験では差し替える。Q139） */
  toolInstaller?: ToolInstaller;
  /** 接続の認証情報の保存庫（Mac のキーチェーン。なければ接続を登録できない。Q112） */
  vault?: SecretVault;
  /** GitHub の API と git（試験用。なければ実際の GitHub を使う） */
  github?: GithubDeps;
}

export const ceoId = (ctx: Ctx) => company(ctx.db).ceoId;

/** 本文の @ID から、メンションした社員の id を取り出す */
export function parseMentions(db: DatabaseSync, body: string): string[] {
  const handles = new Set([...body.matchAll(/@([a-z0-9][a-z0-9.-]*)/g)].map((m) => m[1]));
  return employeeRows(db)
    .filter((e) => e.status === "active" && handles.has(e.handle))
    .map((e) => e.id);
}

export function postMessage(
  ctx: Ctx,
  m: {
    departmentId: string;
    runId?: string | null;
    senderId: string;
    kind: MessageKind;
    body: string;
    mentions?: string[];
    taskId?: string | null;
    requestId?: string | null;
    documentId?: string | null;
    tag?: "celebrate";
  },
) {
  const id = newId("msg");
  const mentions = [...new Set([...(m.mentions ?? []), ...parseMentions(ctx.db, m.body)])];
  run(
    ctx.db,
    `INSERT INTO messages (id, department_id, run_id, sender_id, kind, body, mentions, task_id, request_id, document_id, created_at, tokens, tag)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
    id,
    m.departmentId,
    m.runId ?? null,
    m.senderId,
    m.kind,
    tokenize(ctx.db, m.body),
    JSON.stringify(mentions),
    m.taskId ?? null,
    m.requestId ?? null,
    m.documentId ?? null,
    now(),
    m.tag ?? "",
  );
  ctx.bus.emit({ topic: "messages", departmentId: m.departmentId });
  return id;
}

export function addHistory(
  ctx: Ctx,
  h: {
    kind: string;
    summary: string;
    actorId?: string | null;
    departmentId?: string | null;
    projectId?: string | null;
    runId?: string | null;
    taskId?: string | null;
    /** 操作した端末（CEOの操作のとき） */
    device?: string | null;
    data?: unknown;
  },
) {
  // 業務履歴を部署・プロジェクトで絞り込めるよう、回から部署とプロジェクトを補う
  const r = h.runId
    ? one<{ department_id: string; project_id: string }>(
        ctx.db,
        "SELECT department_id, project_id FROM project_runs WHERE id = ?",
        h.runId,
      )
    : undefined;
  run(
    ctx.db,
    `INSERT INTO history (at, kind, actor_id, department_id, project_id, run_id, task_id, summary, data, device, tokens)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    now(),
    h.kind,
    h.actorId ?? null,
    h.departmentId ?? r?.department_id ?? null,
    h.projectId ?? r?.project_id ?? null,
    h.runId ?? null,
    h.taskId ?? null,
    tokenize(ctx.db, h.summary),
    JSON.stringify(h.data ?? {}),
    h.device ?? ctx.device ?? null,
  );
}

/** 部長に出来事を届ける。部長は出来事ごとに短く動く（実行管理が拾う）。taskId は、報告の届いた作業 */
export function addManagerEvent(ctx: Ctx, runId: string, kind: string, body: string, taskId?: string) {
  run(
    ctx.db,
    "INSERT INTO manager_events (id, run_id, kind, body, task_id, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    newId("evt"),
    runId,
    kind,
    body,
    taskId ?? null,
    now(),
  );
  ctx.kick();
}

export function createCeoRequest(
  ctx: Ctx,
  r: {
    runId: string;
    departmentId: string;
    fromId: string;
    kind: CeoRequestKind;
    title: string;
    body: string;
    planId?: string;
    stepId?: string;
    options?: { label: string; impact: string }[];
    data?: object;
  },
) {
  const id = newId("req");
  run(
    ctx.db,
    `INSERT INTO ceo_requests (id, run_id, department_id, from_id, kind, title, body, plan_id, step_id, options, data, created_at, tokens)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    id,
    r.runId,
    r.departmentId,
    r.fromId,
    r.kind,
    tokenize(ctx.db, r.title),
    tokenize(ctx.db, r.body),
    r.planId ?? null,
    r.stepId ?? null,
    JSON.stringify(r.options ?? []),
    JSON.stringify(r.data ?? {}),
    now(),
  );
  ctx.bus.emit({ topic: "inbox" });
  return id;
}

/** 資料に「CEO向け」の印を付ける・外す（要件 Q129 (3)） */
export function markForCeo(ctx: Ctx, ids: readonly string[], forCeo: boolean) {
  for (const id of ids)
    run(ctx.db, "UPDATE documents SET for_ceo = ? WHERE id = ? AND for_ceo <> ?", forCeo ? 1 : 0, id, forCeo ? 1 : 0);
  if (ids.length) ctx.bus.emit({ topic: "library" });
}

/** CEOへの依頼に資料を添える。添えた資料はCEO向けにする（要件 Q129 (3)） */
export function attachToRequest(ctx: Ctx, requestId: string, docs: readonly { id: string; version: number }[]) {
  for (const [i, d] of docs.entries())
    run(
      ctx.db,
      "INSERT OR IGNORE INTO ceo_request_documents (request_id, document_id, version, seq) VALUES (?, ?, ?, ?)",
      requestId,
      d.id,
      d.version,
      i,
    );
  markForCeo(
    ctx,
    docs.map((d) => d.id),
    true,
  );
}

export function setPhase(ctx: Ctx, runId: string, phase: string) {
  run(ctx.db, "UPDATE project_runs SET phase = ?, version = version + 1 WHERE id = ?", phase, runId);
  const r = one<{ project_id: string; department_id: string }>(
    ctx.db,
    "SELECT project_id, department_id FROM project_runs WHERE id = ?",
    runId,
  );
  ctx.bus.emit({ topic: "projects", projectId: r?.project_id }, { topic: "org" });
}

/**
 * プロジェクトの回の作業フォルダ（メンバーが成果物を作り、部長が読む）。
 * プロジェクトに専用フォルダを指定していれば、各回はそのフォルダで作業する（要件「作業場所」）
 */
export function workspaceDir(ctx: Ctx, runId: string) {
  const folder = projectFolder(ctx.db, runId);
  if (folder) {
    if (!existsSync(folder)) throw new Error(`専用フォルダが見つかりません：${folder}`);
    if (!folderAllowed(ctx.db, folder))
      throw new Error(`専用フォルダが設定 › データの「専用フォルダの範囲」の外にあります：${folder}`);
    return folder;
  }
  const dir = join(ctx.dataDir, "workspaces", runId);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** 回のプロジェクトの専用フォルダ（指定していなければ空） */
export function projectFolder(db: DatabaseSync, runId: string) {
  return (
    one<{ folder: string }>(
      db,
      "SELECT p.folder FROM project_runs r JOIN projects p ON p.id = r.project_id WHERE r.id = ?",
      runId,
    )?.folder ?? ""
  );
}

/** 資料室の版の置き場所。会社の資料室は libraries/company/ に置く */
export function libraryDir(ctx: Ctx, departmentId: string | null, documentId: string, version: number) {
  return join(ctx.dataDir, "libraries", departmentId ?? "company", documentId, String(version));
}

/** 版のファイル名に使えない文字を除く（外を指す名前にしない） */
export function safeFileName(name: string) {
  const base = [...basename(name)]
    .map((ch) => (ch.charCodeAt(0) < 0x20 || '\\/:*?"<>|'.includes(ch) ? "_" : ch))
    .join("")
    .trim();
  return base && base !== "." && base !== ".." ? base : "content.md";
}

/**
 * 資料室に保存する。同じ回（回のない資料は同じ置き場所）・同じ名前・同じ種類の資料は新しい版にする。
 * 本文（Markdown）か、ファイル（作業フォルダの成果物・CEOが選んだファイル）を版ごとにコピーして持つ
 */
export function saveDocument(
  ctx: Ctx,
  d: {
    departmentId: string | null;
    runId: string | null;
    title: string;
    kind: string;
    authorId: string | null;
    body?: string;
    /** コピーするファイル（絶対パス）。body の代わり */
    file?: string;
    /** 作業フォルダの中の場所（資料室のフォルダの表示に使う。要件 Q129） */
    path?: string;
  },
) {
  // 文章のファイルは、資料室に保存する時点で機密値を伏せる（要件定義書 Q018）
  const raw = d.file !== undefined ? readFileSync(d.file) : Buffer.from(d.body ?? "");
  const text = textOf(raw);
  const content = text === undefined ? raw : Buffer.from(maskText(ctx.db, text));
  const fileName = d.file !== undefined ? safeFileName(d.file) : "content.md";
  const existing = one<{ id: string; version: number; department_id: string | null }>(
    ctx.db,
    `SELECT id, version, department_id FROM documents
      WHERE run_id IS ? AND title = ? AND kind = ? AND trashed_at IS NULL
        AND (run_id IS NOT NULL OR department_id IS ?) AND folder = ''`,
    d.runId,
    d.title,
    d.kind,
    d.departmentId,
  );
  if (existing) {
    // 同じ内容をもう一度保存しても版を増やさない（止まったあとのやり直しで二重に残さない。T3）
    const latest = one<{ path: string }>(
      ctx.db,
      "SELECT path FROM document_versions WHERE document_id = ? AND version = ?",
      existing.id,
      existing.version,
    );
    if (latest && existsSync(latest.path) && readFileSync(latest.path).equals(content))
      return { id: existing.id, version: existing.version, unchanged: true };
  }
  const id = existing?.id ?? newId("doc");
  const version = (existing?.version ?? 0) + 1;
  const dir = libraryDir(ctx, existing ? existing.department_id : d.departmentId, id, version);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, fileName);
  writeFileSync(path, content);
  if (existing) {
    run(
      ctx.db,
      "UPDATE documents SET version = ?, updated_at = ?, path = coalesce(?, path) WHERE id = ?",
      version,
      now(),
      d.path ?? null,
      id,
    );
  } else {
    const projectId = d.runId
      ? one<{ project_id: string }>(ctx.db, "SELECT project_id FROM project_runs WHERE id = ?", d.runId)?.project_id
      : undefined;
    run(
      ctx.db,
      `INSERT INTO documents (id, department_id, run_id, project_id, title, kind, author_id, version, path)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      id,
      d.departmentId,
      d.runId,
      projectId ?? null,
      d.title,
      d.kind,
      d.authorId,
      d.path ?? "",
    );
  }
  run(
    ctx.db,
    "INSERT INTO document_versions (document_id, version, path, author_id, created_at, size) VALUES (?, ?, ?, ?, ?, ?)",
    id,
    version,
    path,
    d.authorId,
    now(),
    content.length,
  );
  ctx.bus.emit({ topic: "library" });
  return { id, version, unchanged: false };
}

/**
 * 回を完了する。部屋のメッセージを整理し（業務履歴は残る）、部署は次のプロジェクトを待つ。
 * 実績書は部長が report_completion で出したものを資料室に保管済み。
 */
export function finishRun(ctx: Ctx, runId: string, status: "completed" | "cancelled") {
  const r = one<{ project_id: string; department_id: string }>(
    ctx.db,
    "SELECT project_id, department_id FROM project_runs WHERE id = ?",
    runId,
  );
  if (!r) return;
  const t = now();
  run(ctx.db, "UPDATE project_runs SET phase = ?, ended_at = ?, version = version + 1 WHERE id = ?", status, t, runId);
  run(
    ctx.db,
    "UPDATE projects SET status = ?, updated_at = ?, version = version + 1 WHERE id = ?",
    status,
    t,
    r.project_id,
  );
  run(ctx.db, "UPDATE messages SET cleared_at = ? WHERE department_id = ? AND cleared_at IS NULL", t, r.department_id);
  run(
    ctx.db,
    "UPDATE ceo_requests SET status = 'withdrawn', version = version + 1 WHERE run_id = ? AND status = 'open'",
    runId,
  );
  run(ctx.db, "UPDATE manager_events SET handled_at = ? WHERE run_id = ? AND handled_at IS NULL", t, runId);
  // コードの仕事の作業場所（写し）を片付ける。変更は作業用ブランチとして専用フォルダに残す（M13 段階C）
  try {
    for (const p of cleanupWorkspaces(ctx.db, workspaceDir(ctx, runId), runId)) {
      addHistory(ctx, {
        kind: "workspace_problem",
        summary: `作業フォルダの片付けで取り込めなかった変更：${p}`,
        runId,
      });
    }
  } catch {
    // 専用フォルダが見つからないときは片付けるものがない
  }
  const recurring = one<{ seq: number }>(
    ctx.db,
    "SELECT r.seq FROM project_runs r JOIN projects p ON p.id = r.project_id WHERE r.id = ? AND p.schedule != ''",
    runId,
  );
  addHistory(ctx, {
    kind: status === "completed" ? "project_completed" : "project_cancelled",
    summary:
      status === "completed"
        ? recurring
          ? `定期プロジェクトの第${recurring.seq}回が完了しました`
          : "プロジェクトが完了しました"
        : recurring
          ? `定期プロジェクトを中止しました（第${recurring.seq}回の途中。以後の回も始めません）`
          : "プロジェクトを中止しました",
    departmentId: r.department_id,
    projectId: r.project_id,
    runId,
  });
  if (status === "completed" && !recurring) celebrate(ctx, r.department_id, r.project_id);
  // 定期プロジェクトの次の回、部署で待機中の回を始める
  afterRunEnded(ctx, runId, status);
  ctx.bus.emit(
    { topic: "projects", projectId: r.project_id },
    { topic: "messages", departmentId: r.department_id },
    { topic: "inbox" },
    { topic: "org" },
  );
}

/** 完了の労いの文面（AIを使わず、プロジェクトごとに決まった1つを選ぶ） */
const CELEBRATE = [
  (t: string) =>
    `おつかれさまでした！プロジェクト「${t}」が完了しました。みなさんのおかげです。ありがとうございました。`,
  (t: string) => `プロジェクト「${t}」、無事に完了です。一つひとつ丁寧に進めてくれて助かりました。おつかれさまでした！`,
  (t: string) => `「${t}」が完了しました！最後までやり切ってくれてありがとうございます。ゆっくり休んでください。`,
];

/**
 * プロジェクトの完了の直後に、部長が部署の部屋でメンバー全員にメンションして労う（Q032「状態ごとの行動」）。
 * オフィスではこの投稿を目印に、メンバーが万歳し、部長の吹き出しを長く出す。メンバーや部長がいなければ行わない
 */
function celebrate(ctx: Ctx, departmentId: string, projectId: string) {
  const dept = one<{ manager_id: string | null }>(
    ctx.db,
    "SELECT manager_id FROM departments WHERE id = ?",
    departmentId,
  );
  if (!dept?.manager_id) return;
  const members = all<{ id: string; handle: string }>(
    ctx.db,
    `SELECT id, handle FROM employees WHERE department_id = ? AND position = 'member' AND status = 'active' ORDER BY created_at, rowid`,
    departmentId,
  );
  if (!members.length) return;
  const title = one<{ title: string }>(ctx.db, "SELECT title FROM projects WHERE id = ?", projectId)?.title ?? "";
  let h = 0;
  for (const c of projectId) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const say = CELEBRATE[h % CELEBRATE.length] ?? CELEBRATE[0];
  postMessage(ctx, {
    departmentId,
    senderId: dept.manager_id,
    kind: "text",
    body: `${members.map((m) => `@${m.handle}`).join(" ")} ${say?.(title)}`,
    mentions: members.map((m) => m.id),
    tag: "celebrate",
  });
}

/**
 * 中止を締めくくる。部長が作った中止時点の実績書（なければ AIDC が記録からまとめたもの）を資料室に保管し、回を中止にする。
 */
export function finishCancelled(ctx: Ctx, runId: string, authorId: string, record?: string, note?: string) {
  const r = one<{ project_id: string; department_id: string; started_at: string; cancel_requested_at: string | null }>(
    ctx.db,
    "SELECT project_id, department_id, started_at, cancel_requested_at FROM project_runs WHERE id = ?",
    runId,
  );
  if (!r) return undefined;
  const title = one<{ title: string }>(ctx.db, "SELECT title FROM projects WHERE id = ?", r.project_id)?.title ?? "";
  const doc = saveDocument(ctx, {
    departmentId: r.department_id,
    runId,
    title: `プロジェクト実績書：${title}（中止）`,
    kind: "record",
    authorId,
    body:
      record?.trim() ||
      cancellationRecord(ctx, runId, title, r.started_at, r.cancel_requested_at ?? now()) +
        (note?.trim() ? `\n## 部長の最後の返答\n\n${note.trim()}\n` : ""),
  });
  finishRun(ctx, runId, "cancelled");
  return doc;
}

/** 部長が実績書を作れなかったときに、AIDC が記録から中止時点の実績書をまとめる */
function cancellationRecord(ctx: Ctx, runId: string, title: string, startedAt: string, cancelledAt: string) {
  const plan = currentPlan(ctx.db, runId);
  const steps = plan?.steps ?? [];
  const label: Record<string, string> = {
    pending: "未着手",
    in_progress: "途中",
    awaiting_approval: "承認待ち",
    done: "完了",
  };
  const docs = all<{ title: string; version: number }>(
    ctx.db,
    "SELECT title, version FROM documents WHERE run_id = ? AND kind != 'record' ORDER BY title",
    runId,
  );
  return [
    `# プロジェクト実績書：${title}（中止）`,
    "",
    "部長が実績書を作れなかったため、AIDCが記録からまとめました。",
    "",
    `- 依頼：${startedAt.slice(0, 10)}`,
    `- 中止：${cancelledAt.slice(0, 10)}`,
    "",
    "## 計画書のステップ",
    ...(steps.length
      ? steps.map((s) => `${s.seq}. ${s.title}：${label[s.status] ?? s.status}`)
      : ["計画書は承認前でした。"]),
    "",
    "## 資料室に残した資料",
    ...(docs.length ? docs.map((d) => `- ${d.title}（第${d.version}版）`) : ["なし"]),
    "",
  ].join("\n");
}

/** 権限を持たせる先の呼び名 */
export const scopeLabel = (scope: PermissionScope) =>
  scope === "run"
    ? "このプロジェクトの間"
    : scope === "employee"
      ? "社員の権限として常に"
      : "現在の部署の全員の社員の権限として常に";

/** 権限を持たせる（CEOが権限の追加の依頼を承認したとき。Q111） */
export function grantCapability(
  ctx: Ctx,
  g: {
    scope: PermissionScope;
    runId: string;
    employeeId: string;
    departmentId: string;
    capability: Capability;
    permissionId?: string;
  },
) {
  if (g.scope === "run") {
    run(
      ctx.db,
      "INSERT INTO run_grants (id, run_id, employee_id, capability, permission_id, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      newId("grant"),
      g.runId,
      g.employeeId,
      g.capability,
      g.permissionId ?? null,
      now(),
    );
  } else {
    // いまの部署の全員：承認した時点で部署にいる部長とメンバーの1人ずつに持たせる（後から入る社員には持たせない）
    const people =
      g.scope === "employee"
        ? [g.employeeId]
        : all<{ id: string }>(
            ctx.db,
            "SELECT id FROM employees WHERE department_id = ? AND status = 'active'",
            g.departmentId,
          ).map((x) => x.id);
    for (const id of new Set([...people, g.employeeId])) {
      // 社員ごとに外していた道具なら、外した印を消す（残すと、持たせても使えない）
      const off = one<{ tools_off: string }>(ctx.db, "SELECT tools_off FROM employees WHERE id = ?", id)?.tools_off;
      const rest = (JSON.parse(off || "[]") as string[]).filter((c) => c !== g.capability);
      if (off && rest.length !== (JSON.parse(off) as string[]).length)
        run(ctx.db, "UPDATE employees SET tools_off = ?, version = version + 1 WHERE id = ?", JSON.stringify(rest), id);
      // 使う人を決めたスキルとプラグイン（Q125・Q139）は、使う人にこの社員を加える。MCP は、下で社員に付ける
      const gate = isDefaultTool(g.capability) ? gateOf(ctx.db, g.capability) : undefined;
      if (gate) {
        const a = audienceOf(gate.audience);
        if (!a.all && !a.employees.includes(id))
          run(
            ctx.db,
            `UPDATE ${gate.id ? "tool_installs" : "tool_audiences"} SET audience = ?, revision = revision + 1 WHERE ${gate.id ? "id" : "capability"} = ?`,
            JSON.stringify({ ...a, employees: [...a.employees, id] }),
            gate.id || g.capability,
          );
        continue;
      }
      // スキルとプラグインは初めから使えるもので、外した印だけを覚える
      if (isDefaultTool(g.capability)) continue;
      const own = ownCapabilities(ctx.db, id);
      const next = addCapability(own, g.capability);
      if (JSON.stringify(next) !== JSON.stringify(own))
        run(
          ctx.db,
          "UPDATE employees SET capabilities = ?, version = version + 1 WHERE id = ?",
          JSON.stringify(next),
          id,
        );
    }
  }
}

/**
 * メンバーの権限の申請に結論を出す（部長の却下、またはCEOが権限の追加の依頼に答えたとき）。
 * 承認なら選んだ先（プロジェクト・社員・いまの部署の全員）に権限を持たせ、どちらでも作業を再開させる（同じ会話の続きで、結果を伝える）
 */
export function settlePermission(
  ctx: Ctx,
  permissionId: string,
  approve: boolean,
  deciderId: string,
  comment: string,
  scope: PermissionScope = "run",
) {
  const p = one<{ task_id: string; capability: string; requester_id: string; run_id: string }>(
    ctx.db,
    "SELECT task_id, capability, requester_id, run_id FROM permission_requests WHERE id = ?",
    permissionId,
  );
  if (!p) return;
  const by = deciderId === ceoId(ctx) ? "CEO" : "部長";
  const label = capabilityLabel(p.capability);
  if (approve) {
    const r = one<{ department_id: string }>(ctx.db, "SELECT department_id FROM project_runs WHERE id = ?", p.run_id);
    grantCapability(ctx, {
      scope,
      runId: p.run_id,
      employeeId: p.requester_id,
      departmentId: r?.department_id ?? "",
      capability: p.capability as Capability,
      permissionId,
    });
  }
  run(
    ctx.db,
    "UPDATE permission_requests SET status = ?, decided_by = ?, comment = ?, scope = ?, decided_at = ? WHERE id = ?",
    approve ? "approved" : "denied",
    deciderId,
    comment,
    approve ? scope : "",
    now(),
    permissionId,
  );
  run(
    ctx.db,
    "UPDATE tasks SET hold = '', resume_note = ?, updated_at = ? WHERE id = ? AND status = 'queued'",
    approve
      ? `【申請の結果】${by}が「${label}」を${scopeLabel(scope)}使えるようにしました。${comment ? `コメント：${comment}。` : ""}続きから作業してください。`
      : `【申請の結果】${by}が「${label}」の利用を却下しました。${comment ? `理由：${comment}。` : ""}いま使える道具で続けてください。それでも進められなければ report_blocker で部長に報告してください。`,
    now(),
    p.task_id,
  );
  addHistory(ctx, {
    kind: approve ? "permission_approved" : "permission_denied",
    summary: approve ? `${label}の申請をCEOが承認（${scopeLabel(scope)}）` : `${label}の申請を${by}が却下`,
    actorId: deciderId,
    runId: p.run_id,
    taskId: p.task_id,
    data: { permissionId, capability: p.capability, comment, ...(approve ? { scope } : {}) },
  });
  ctx.bus.emit({ topic: "org" }, { topic: "projects" });
  ctx.kick();
}

export { latestRun };
