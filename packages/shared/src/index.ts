// 画面と実行サービスで共有する型。画面は実行サービスのAPIだけを通して操作する（要件定義書 Q096）。

/** AIの接続方式。試験では記録済みの応答を再生し、実際の利用ではインストール済みのClaude Codeを起動する（Q010） */
export type AgentMode = "replay" | "claude-code";

export interface AgentStatus {
  mode: AgentMode;
  /** 接続先が使える状態か */
  available: boolean;
  /** 画面に出す説明。例：「試験用の応答を再生します」 */
  detail: string;
  /** Claude Codeのバージョン（検出できた場合） */
  version?: string;
  /** Claude Code にログインしているか（確かめられた場合） */
  loggedIn?: boolean;
  /** 認証の種類（claude.ai など）。ログイン情報そのものは扱わない（Q067） */
  authMethod?: string;
  /** サブスクリプションのプラン（max、pro など） */
  plan?: string;
}

export interface StoreStatus {
  ok: boolean;
  /** 保存データの版（移行のたびに上がる） */
  schemaVersion: number;
}

/** GET /api/health の応答 */
export interface HealthResponse {
  ok: true;
  appVersion: string;
  startedAt: string;
  store: StoreStatus;
  agent: AgentStatus;
}

/** 実行サービスへの接続情報。PCの画面にはpreload経由で渡す */
export interface ServiceConnection {
  baseUrl: string;
  token: string;
}

export const API_PREFIX = "/api";

/** 実行サービスのAPIの応答 */
export interface ApiResult<T = unknown> {
  status: number;
  body: T;
}

/**
 * PCの画面に preload が渡す橋渡し。合言葉（トークン）は画面に渡さず、
 * Electron のメインプロセスが実行サービスへ中継する。
 */
export interface AidcBridge {
  request<T = unknown>(
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    body?: unknown,
  ): Promise<ApiResult<T>>;
  /** 状態の変化の知らせを受け取る。戻り値の関数で受け取りをやめる */
  onChange(listener: (events: ChangeEvent[]) => void): () => void;
}

// ── 組織とプロジェクト（M2） ─────────────────────────────

/** 役職。指揮系統上の位置を表す（CEO・相談役・部長・メンバーに固定） */
export type Position = "ceo" | "advisor" | "manager" | "member";

/** 社員の状態（オフィスと一覧に出す） */
export type EmployeeState =
  | "担当なし"
  | "作業待ち"
  | "作業中"
  | "レビュー待ち"
  | "承認待ち"
  | "対応待ち"
  | "確認待ち"
  | "中断中"
  | "未配属"
  | "停止中";

export interface Employee {
  id: string;
  /** @ID（変更できる。ひも付けには id を使う） */
  handle: string;
  name: string;
  position: Position;
  roleId: string;
  roleName: string;
  departmentId: string | null;
  model: string | null;
  effort: string | null;
  dismissed: boolean;
  state: EmployeeState;
  /** 状態の補足（例：「ステップ2の作業」） */
  stateDetail?: string;
}

/**
 * 権限の単位。部署の許可範囲・部長の決裁範囲・作業ごとの委任をこの単位で扱う。
 * web = Web検索・閲覧、command = コマンド実行（砂場の中）、service:<名前> = 利用申請で承認された外部ツール・サービス
 */
export type Capability = "web" | "command" | `service:${string}`;

export interface Department {
  id: string;
  name: string;
  domain: string;
  managerId: string | null;
  memberIds: string[];
  /** 進行中のプロジェクト */
  activeProjectId: string | null;
  dissolved: boolean;
  /** 部署の許可範囲（部長が委任できる上限。越えるものはCEOの決裁） */
  allowed: Capability[];
  /** 部長の決裁範囲（メンバーの申請を部長だけで承認できるもの） */
  decisionRange: Capability[];
}

export interface Org {
  company: { name: string; ceoId: string };
  departments: Department[];
  employees: Employee[];
}

export type ProjectStatus = "draft" | "requested" | "completed" | "cancelled";

/** プロジェクトの回の段階 */
export type RunPhase =
  | "planning"
  | "plan_review"
  | "running"
  | "awaiting_approval"
  | "completion_review"
  | "completed"
  | "cancelled";

export interface ProjectInput {
  title: string;
  body: string;
  goal: string;
  completionApproval: boolean;
  refs?: string;
  notes?: string;
}

export interface ProjectSummary {
  id: string;
  title: string;
  status: ProjectStatus;
  departmentId: string | null;
  phase: RunPhase | null;
  stepsDone: number;
  stepsTotal: number;
  openRequests: number;
  /** CEOが中断している（新しい作業を始めない） */
  paused: boolean;
  /** 中止を受け付け、部長が中止時点の実績書を作っている */
  cancelling: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export type StepStatus = "pending" | "in_progress" | "awaiting_approval" | "done";

export interface PlanStep {
  id: string;
  seq: number;
  title: string;
  detail: string;
  assigneeId: string | null;
  deliverable: string;
  checkMethod: string;
  needsApproval: boolean;
  status: StepStatus;
  returnCount: number;
}

export interface Plan {
  id: string;
  revision: number;
  summary: string;
  status: "submitted" | "approved" | "returned";
  comment: string;
  steps: PlanStep[];
}

export type TaskStatus = "queued" | "running" | "reported" | "accepted" | "returned" | "failed" | "cancelled";

/** 実行管理での作業の状態（要件「状態の管理」）。確認待ちには理由と判断を担当する役職を持たせる */
export type TaskState = "待機" | "実行中" | "確認待ち" | "完了" | "失敗" | "取消";

export interface Task {
  id: string;
  stepId: string;
  assigneeId: string;
  attempt: number;
  instruction: string;
  status: TaskStatus;
  state: TaskState;
  /** 待機・確認待ち・失敗の理由 */
  stateReason?: string;
  /** 確認待ちを判断する役職 */
  stateOwner?: "メンバー" | "部長" | "CEO";
  /** 一時的な失敗のあとにやり直した回数 */
  tries: number;
  /** メンバーが報告した手詰まり（理由・影響・選択肢） */
  blocker: string;
  /** 部長が委任した権限（と、決裁で許可されたもの） */
  grants: Capability[];
  report: string;
  review: string;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentInfo {
  id: string;
  title: string;
  kind: "deliverable" | "working" | "record" | "application" | "reference";
  departmentId: string | null;
  runId: string | null;
  authorId: string | null;
  version: number;
  updatedAt: string;
}

export interface ProjectRun {
  id: string;
  seq: number;
  departmentId: string;
  phase: RunPhase;
  startedAt: string;
  endedAt: string | null;
  plan: Plan | null;
  /** 差し戻された計画書の数 */
  planRevisions: number;
  /** 実行中に出された計画の変更（CEOの確認待ち） */
  proposedPlan: Plan | null;
  tasks: Task[];
  documents: DocumentInfo[];
  usage: { runs: number; costUsd: number };
}

export interface ProjectDetail extends ProjectSummary {
  body: string;
  goal: string;
  completionApproval: boolean;
  refs: string;
  notes: string;
  run: ProjectRun | null;
  requests: CeoRequest[];
}

export type CeoRequestKind =
  | "plan_review"
  | "stage_approval"
  | "completion_approval"
  | "question"
  | "report"
  | "decision"
  | "application";
export type CeoRequestStatus = "open" | "approved" | "returned" | "answered" | "acknowledged" | "withdrawn" | "decided";

/** 決裁依頼の選択肢 */
export interface DecisionOption {
  label: string;
  /** 選んだときの影響 */
  impact: string;
}

/** 利用申請の内容（部長の目線で書く） */
export interface ApplicationData {
  /** 使うツール・サービス */
  service: string;
  purpose: string;
  /** 利用量の見込み */
  usage: string;
  period: string;
  /** 有料か。初版では有料のものは使わず、無料の代案を示す */
  paid: boolean;
  freeAlternative?: string;
  /** 使う場所（Webのドメイン）。承認されると、そのドメインに限って閲覧できる */
  domains: string[];
  /** CEOが決めた承認範囲 */
  approvedScope?: string;
}

export interface CeoRequest {
  id: string;
  kind: CeoRequestKind;
  title: string;
  body: string;
  fromId: string;
  departmentId: string | null;
  projectId: string | null;
  planId: string | null;
  stepId: string | null;
  status: CeoRequestStatus;
  comment: string;
  /** 決裁依頼の選択肢と、CEOが選んだ番号 */
  options: DecisionOption[];
  choice: number | null;
  /** 利用申請の内容 */
  application: ApplicationData | null;
  version: number;
  createdAt: string;
  decidedAt: string | null;
}

/** CEOの判断。計画の確認では、承認するステップ（承認段階）も選ぶ */
export interface DecisionInput {
  /**
   * cancel はプロジェクトの中止（承認段階の確認で選べる）。choose は決裁依頼の選択肢を選ぶ。
   * 有料の利用申請では adopt_alternative（代案の採用）・change_project（プロジェクトの変更）・discard（破棄）から選ぶ
   */
  decision:
    | "approve"
    | "return"
    | "answer"
    | "acknowledge"
    | "cancel"
    | "choose"
    | "adopt_alternative"
    | "change_project"
    | "discard";
  comment?: string;
  /** 決裁依頼で選んだ選択肢の番号（0から） */
  choice?: number;
  version: number;
  /** 計画の確認で、CEOの承認を必要とするステップの id */
  approvalStepIds?: string[];
}

export type MessageKind = "text" | "request" | "report" | "review" | "ceo_request" | "decision" | "system";

export interface Message {
  id: string;
  departmentId: string;
  senderId: string;
  kind: MessageKind;
  body: string;
  /** メンションした社員の id */
  mentions: string[];
  taskId: string | null;
  requestId: string | null;
  documentId: string | null;
  createdAt: string;
}

/** 画面に知らせる変化。画面は受け取ったら必要なものを読み直す */
export interface ChangeEvent {
  topic: "org" | "projects" | "messages" | "inbox" | "runs";
  departmentId?: string;
  projectId?: string;
}

/** 状態の版が古いときの応答（409） */
export interface StaleResponse {
  error: string;
  stale: true;
}
