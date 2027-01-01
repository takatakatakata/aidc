import type {
  Capability,
  CeoRequest,
  CeoRequestKind,
  CeoRequestStatus,
  DocumentInfo,
  MessageKind,
  OpConfirm,
  Org,
  Position,
  ProjectSummary,
  RunPhase,
  StepStatus,
  TaskStatus,
} from "@aidc/shared";
import {
  GITHUB_LEVEL_LABEL,
  missingCapabilities,
  neededFor,
  REQUEST_KIND_LABEL,
  REQUEST_STATUS_LABEL,
  splitGithubCapability,
  splitToolCapability,
  TOOL_KIND_LABEL,
} from "@aidc/shared";

// 画面の用語は要件定義書に合わせる

export const POSITION: Record<Position, string> = {
  ceo: "CEO",
  advisor: "相談役",
  manager: "部長",
  member: "メンバー",
};

export const PHASE: Record<RunPhase, string> = {
  planning: "計画書の作成中",
  plan_review: "計画書の確認待ち",
  running: "実行中",
  awaiting_approval: "承認待ち",
  completion_review: "完了承認待ち",
  completed: "完了",
  cancelled: "中止",
};

/** プロジェクトの状態を一言で */
export function projectState(
  p: Pick<ProjectSummary, "status" | "phase"> &
    Partial<Pick<ProjectSummary, "paused" | "cancelling" | "recurring" | "waiting">>,
) {
  if (p.status === "draft") return "未依頼";
  if (p.status === "cancelled") return "中止";
  if (p.status === "completed") return "完了";
  if (p.cancelling) return "中止の手続き中";
  // 定期プロジェクトの回の合間（前の回が終わり、次の予定を待っている）
  const between = p.recurring && (!p.phase || p.phase === "completed" || p.phase === "cancelled");
  const phase = between ? (p.waiting ? "待機中" : "次の回を待っています") : p.phase ? PHASE[p.phase] : "依頼済み";
  return p.paused ? `中断中（${phase}）` : phase;
}

/** CEOの対応を待っている段階か */
export const waitsForCeo = (phase: RunPhase | null) =>
  phase === "plan_review" || phase === "awaiting_approval" || phase === "completion_review";

/** プロジェクトごとの、CEOの対応待ちの件数（依頼と権限プロンプト） */
export const ceoItems = (p: ProjectSummary, ops: OpConfirm[] | undefined) =>
  p.openRequests +
  (ops ?? []).filter((c) => c.projectId === p.id && (c.status === "open" || c.status === "paused")).length;

/** 一覧と全体進捗の並び：CEOの対応待ち → 中断中 → 進行中 → 次の回を待っている → 未依頼 → 完了・中止 */
export function projectRank(p: ProjectSummary, ops: OpConfirm[] | undefined): number {
  if (p.status === "draft") return 4;
  if (p.status !== "requested") return 5;
  if (ceoItems(p, ops) > 0 || waitsForCeo(p.phase)) return 0;
  if (p.paused) return 1;
  const between = p.recurring && (!p.phase || p.phase === "completed" || p.phase === "cancelled");
  return between && !p.waiting ? 3 : 2;
}

export const STEP: Record<StepStatus, string> = {
  pending: "未着手",
  in_progress: "作業中",
  awaiting_approval: "承認待ち",
  done: "完了",
};

export const TASK: Record<TaskStatus, string> = {
  queued: "着手待ち",
  running: "作業中",
  reported: "報告あり",
  accepted: "受理",
  returned: "差し戻し",
  failed: "失敗",
  cancelled: "取消",
};

export const REQUEST_KIND: Record<CeoRequestKind, string> = REQUEST_KIND_LABEL;

export const REQUEST_STATUS: Record<CeoRequestStatus, string> = REQUEST_STATUS_LABEL;

export const MODEL_LABEL: Record<string, string> = { fable: "Fable", opus: "Opus", sonnet: "Sonnet", haiku: "Haiku" };
export const EFFORT_LABEL: Record<string, string> = {
  low: "低い",
  medium: "中くらい",
  high: "高い",
  xhigh: "とても高い",
  max: "最大",
};
/** モデルと effort レベルを一言で（指定がなければ —） */
export function modelText(m: { model: string | null; effort: string | null }) {
  if (!m.model) return "—";
  const name = MODEL_LABEL[m.model] ?? m.model;
  return m.effort ? `${name}・effort レベル ${EFFORT_LABEL[m.effort] ?? m.effort}` : name;
}

/** 権限の名前 */
export function capabilityLabel(c: string) {
  if (c === "web") return "WebSearch・WebFetch";
  if (c === "command") return "Bash";
  if (c === "browser") return "ブラウザでの確認";
  if (c === "packages") return "ライブラリの取得（除いた権限）";
  if (c === "ios") return "iOS での確認";
  if (c === "ultracode") return "UltraCode";
  if (c === "install") return "スキル・道具の導入";
  if (c.startsWith("service:")) return `外部サービス「${c.slice(8)}」の閲覧（除いた権限）`;
  const t = splitToolCapability(c);
  if (t) return t.name === "*" ? `${TOOL_KIND_LABEL[t.kind]}（すべて）` : `${TOOL_KIND_LABEL[t.kind]}「${t.name}」`;
  const g = splitGithubCapability(c);
  if (g) return `GitHub「${g.repo}」：${GITHUB_LEVEL_LABEL[g.level]}`;
  return c;
}

/** トークン数を桁区切りで（「12,345トークン」） */
export const tokensText = (n: number) => `${n.toLocaleString("ja-JP")}トークン`;

/** UltraCode のサブエージェントが使ったトークン数の注記。記録がない・0 のときは空（Q127） */
export const subagentText = (n: number | null | undefined) => (n ? `うちサブエージェント ${tokensText(n)}` : "");

/** 権限の短い呼び名（一覧の見出しや、並べて書くとき） */
export const shortCapability = (c: string) => capabilityLabel(c).replace("（sandbox の中）", "");

/** 持っている権限を並べた文 */
export const capabilitiesLabel = (list: readonly string[]) =>
  list.length ? list.map(shortCapability).join("、") : "なし（ファイルの読み書きだけ）";

/** 合わせて要る権限が足りないときの理由（Q121）。「iOS での確認を使うには、Bash も要ります」 */
export function missingReason(list: readonly Capability[]) {
  const lack = missingCapabilities(list);
  const who = list.filter((c) => neededFor(c).some((x) => lack.includes(x)));
  // Bash など英字で終わる名前のあとには空きを入れる
  const sp = (t: string) => (/[A-Za-z]$/.test(t) ? `${t} ` : t);
  return `${sp(who.map(shortCapability).join("、"))}を使うには、${sp(lack.map(shortCapability).join("、"))}も要ります`;
}

export const MESSAGE_KIND: Partial<Record<MessageKind, string>> = {
  request: "依頼",
  report: "報告",
  review: "レビュー",
  ceo_request: "CEOへの依頼",
  decision: "CEOの判断",
};

export const DOCUMENT_KIND: Record<DocumentInfo["kind"], string> = {
  deliverable: "成果物",
  working: "作業資料",
  record: "実績書",
  application: "申請書",
  reference: "参考資料",
};

export const isOpen = (r: CeoRequest) => r.status === "open";

/** 社員の名前（見つからなければ「不明」）。記録は内部の id でひも付けるので、名前は表示のたびに引く */
export function personName(org: Org | undefined, id: string | null | undefined) {
  if (!id) return "未定";
  return org?.employees.find((e) => e.id === id)?.name ?? "不明";
}

export function personHandle(org: Org | undefined, id: string | null | undefined) {
  const e = org?.employees.find((x) => x.id === id);
  return e ? `@${e.handle}` : "";
}

export function deptName(org: Org | undefined, id: string | null | undefined) {
  if (!id) return "—";
  return org?.departments.find((d) => d.id === id)?.name ?? "不明";
}

const pad = (n: number) => String(n).padStart(2, "0");

/** 日時。今日なら時刻だけ */
export function when(iso: string | null | undefined) {
  if (!iso) return "";
  const d = new Date(iso);
  const t = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === new Date().toDateString() ? t : `${d.getMonth() + 1}月${d.getDate()}日 ${t}`;
}
