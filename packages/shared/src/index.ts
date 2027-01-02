// 画面と実行サービスで共有する型。画面は実行サービスのAPIだけを通して操作する（要件定義書 Q096）。

import type { Appearance, LookSpec } from "./look.ts";
import type { Schedule } from "./schedule.ts";

export * from "./diff.ts";
export * from "./doc-tree.ts";
export * from "./look.ts";
export * from "./look-paint.ts";
export * from "./office-sprite.ts";
export * from "./plan-approval.ts";
export * from "./plan-flow.ts";
export * from "./roles.ts";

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
  /** APIキーの環境変数が設定され、サブスクリプションではなく従量課金で動くか */
  apiKey?: boolean;
}

/** 初回の案内で示す Claude Code の状態（要件定義書 Q011） */
export type AgentSetupState = "replay" | "missing" | "notLoggedIn" | "apiKey" | "unknown" | "ready";

export function agentSetupState(a: AgentStatus): AgentSetupState {
  if (a.mode === "replay") return "replay";
  if (!a.version) return "missing";
  if (a.apiKey) return "apiKey";
  if (a.loggedIn === false) return "notLoggedIn";
  if (a.loggedIn === undefined) return "unknown";
  return "ready";
}

/** 新しい版のお知らせ（要件定義書 Q011）。GitHub の最新リリースの版番号だけを確かめる */
export interface UpdateInfo {
  current: string;
  latest: string;
  /** リリースページ */
  url: string;
  checkedAt: string;
}

/** アプリの中からの更新の結果（要件定義書 Q011）。失敗したときは元の版のまま動いている */
export interface UpdateResult {
  ok: boolean;
  from: string;
  to: string;
  reason?: string;
}

/** アプリの中からの更新の状態（PCでだけ） */
export interface UpdateStatus {
  current: string;
  /** 新しい版。なければ null */
  latest: { version: string; url: string; changes: string[] } | null;
  releasesPage: string;
  checkedAt: string | null;
  checkError?: string;
  /** idle：取り込んでいない、ready：取り込み終え、再起動を待っている */
  phase: "idle" | "downloading" | "ready" | "installing";
  /** 取り込みの進み（0〜1） */
  progress: number;
  /** 取り込みや入れ替えに失敗した理由 */
  error?: string;
  /** この場所では入れ替えられない理由（手で置き換えてもらう） */
  blocked?: string;
  /** 動いている AI の作業の数（再起動で止まる） */
  running: number;
}

/** 版番号（1.2.3。先頭の v と -以降は無視）を比べる。a が新しければ正、同じなら0 */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) =>
    v
      .trim()
      .replace(/^v/i, "")
      .split(/[-+]/)[0]
      ?.split(".")
      .map((n) => Number.parseInt(n, 10) || 0) ?? [];
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** GET /api/setup の応答（PCでだけ） */
export interface SetupResponse {
  /** 初回の案内を終えたか（閉じた、または部署がすでにある） */
  done: boolean;
  agent: AgentStatus;
  /** 利用者のデータ領域。専用フォルダを選ばないプロジェクトは、この中の回ごとの作業フォルダで作業する */
  dataDir: string;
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
  /** 起動時に Claude Code の版が変わっていたときの確認の結果（要件定義書 Q034） */
  agentCheck?: AgentVersionCheck | null;
}

/** Claude Code の版が変わったことを起動時に見つけ、接続を確かめた結果 */
export interface AgentVersionCheck {
  version: string;
  previous: string;
  checkedAt: string;
  available: boolean;
  detail: string;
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
  /** desktop：Electron のウィンドウ、phone：PC以外（スマホ・タブレット）のブラウザ（登録した端末として直接つなぐ） */
  kind?: "desktop" | "phone";
  request<T = unknown>(
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    body?: unknown,
  ): Promise<ApiResult<T>>;
  /** 状態の変化の知らせを受け取る。戻り値の関数で受け取りをやめる */
  onChange(listener: (events: ChangeEvent[]) => void): () => void;
  /** PCのファイルを選ぶ（資料室への追加）。やめたときは undefined */
  pickFile?(): Promise<string | undefined>;
  /** フォルダを選ぶ（専用フォルダ。PCだけ） */
  pickFolder?(): Promise<string | undefined>;
  /** 文字のファイルを、保存先を選んで保存する（業務履歴の出力・診断ログ。PCだけ）。保存した場所を返す */
  saveText?(fileName: string, text: string): Promise<string | undefined>;
  /** プレビュー窓への操作（PCだけ）。capture は画面の写し（PNG の base64）を返す */
  tryWindow?(a: TryWindowAction): Promise<string | undefined>;
  /** メニューで選んだ操作を受け取る（PCだけ）。戻り値の関数で受け取りをやめる */
  onCommand?(listener: (command: AppCommand) => void): () => void;
}

/** アプリのメニューから画面に頼む操作。update は「アップデートを確認…」、guide は「ヘルプ › AIDC の使い方」 */
export type AppCommand = "update" | "guide";

// ── 組織とプロジェクト（M2） ─────────────────────────────

/** 役職。指揮系統上の位置を表す（CEO・相談役・部長・メンバーに固定） */
export type Position = "ceo" | "advisor" | "manager" | "member";

/** 社員の状態（オフィスと一覧に出す） */
export type EmployeeState =
  | "担当なし"
  | "作業待ち"
  | "作業中"
  | "レビュー中"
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
  /** 名前の読み（並べ替えに使う） */
  kana: string;
  position: Position;
  roleId: string;
  roleName: string;
  departmentId: string | null;
  model: string | null;
  effort: string | null;
  dismissed: boolean;
  /** 解雇日 */
  dismissedAt: string | null;
  /** 解雇したときのID（付け替えられていれば、いまの handle と違う） */
  originalHandle: string | null;
  /** 見た目（生成していなければ null） */
  appearance: Appearance | null;
  state: EmployeeState;
  /** 状態の補足（例：「ステップ2の作業」） */
  stateDetail?: string;
  /** 社員の権限（その社員が常に持つ。部長もメンバーも1人ずつ持つ。Q110）。CEOと相談役は空 */
  capabilities: Capability[];
  /** 実際に使える権限と出どころ（アプリ全体の上限で抑えたもの） */
  effective: EffectiveCapability[];
  /** 役割から付いたスキル・プラグイン・MCP のうち、この社員だけ外したもの（Q125） */
  toolsOff: ToolCapability[];
  /** オフィスの席の番号（seatNumber）。部署に配属されたメンバーだけが持つ */
  seat: number | null;
  /** 状態の版（編集・配置・解雇で上がる） */
  version: number;
}

/** 配置履歴の1件 */
export interface Assignment {
  departmentId: string | null;
  departmentName: string;
  position: Position;
  startedAt: string;
  endedAt: string | null;
  reason: string;
}

/** 社員の詳細（人事 › 社員の行を開いたとき） */
export interface EmployeeDetail extends Employee {
  /** 個別スキル（共通スキルとの差分）と版 */
  skill: string;
  skillVersion: number;
  /** いま使う共通スキルの版 */
  roleSkillVersion: number;
  /** 担当業務と人材像（雇用のときに書いたもの） */
  profile: string;
  /** 部長の権限を書いた文章 */
  authorityNote: string;
  /** 担当中の作業 */
  work: { projectId: string; projectTitle: string; what: string }[];
  assignments: Assignment[];
  /** 編集できるか、できないときの理由 */
  editable: boolean;
  editBlock?: string;
  /** 解雇できるか、できないときの理由 */
  dismissable: boolean;
  dismissBlock?: string;
  /** 外せるか、外せないときの理由（配属中のとき） */
  unassignBlock?: string;
}

/** 雇用の入力（POST /api/employees） */
export interface HireInput {
  /** 所属部署（未配属なら null） */
  departmentId: string | null;
  name: string;
  kana?: string;
  handle: string;
  position: "member" | "manager";
  roleId: string;
  model: string | null;
  effort: string | null;
  skill: string;
  appearance: Appearance | null;
  /** 担当業務と人材像 */
  profile?: string;
  /** 社員の権限（その社員が常に持つ）。省略すると、初めから選んでおく3つ（DEFAULT_CAPABILITIES） */
  capabilities?: Capability[];
  /** 部長の権限を書いた文章（AIが権限の案を作るときに使ったもの） */
  authorityNote?: string;
}

/** 社員の編集（PATCH /api/employees/:id）。渡した項目だけを変える */
export interface EmployeeEditInput {
  name?: string;
  kana?: string;
  handle?: string;
  roleId?: string;
  model?: string | null;
  effort?: string | null;
  skill?: string;
  appearance?: Appearance;
  profile?: string;
  capabilities?: Capability[];
  /** スキル・プラグインと、役割から付いた MCP のうち、この社員だけ外すもの（Q125） */
  toolsOff?: ToolCapability[];
  authorityNote?: string;
  version: number;
}

/** IDの確認（GET /api/handles/check）。解雇済みの社員のIDなら付け替え先を示す */
/** AIに雇用の案を頼む（担当業務と人材像から） */
export interface HireDraftInput {
  profile: string;
  roleId: string;
  position: "member" | "manager";
  departmentId?: string | null;
}
/** AIが作った雇用の案。CEOが確認・編集してから登録する */
export interface HireDraft {
  name: string;
  kana: string;
  handle: string;
  skill: string;
  /** 見た目の条件（「おまかせ」の項目に使う） */
  look: LookSpec;
}
/** AIに部長の権限の案を頼む（何をしてよいかを書いた文章から） */
export interface AuthorityDraftInput {
  text: string;
  departmentId?: string | null;
}
export interface AuthorityDraft {
  capabilities: Capability[];
  /** 選んだ理由 */
  reason: string;
}
export interface HandleCheck {
  handle: string;
  problem?: string;
  reuse?: { employeeId: string; name: string; newHandle: string };
}

/** 役割（人事 › 役割） */
export interface Role {
  id: string;
  name: string;
  position: Position;
  model: string | null;
  effort: string | null;
  skillVersion: number;
  builtin: boolean;
  /** 役職に対応する役割（経営・CEO補佐・マネジメント）。削除できない */
  fixed: boolean;
  /** 使っている在籍中の社員 */
  employeeIds: string[];
  /** この役割の社員に付く MCP（Q125） */
  tools: ToolCapability[];
  /** この役割の社員に使わせないスキルとプラグイン */
  toolsOff: ToolCapability[];
  deleteBlock?: string;
  version: number;
  updatedAt: string;
}

export interface RoleDetail extends Role {
  skill: string;
  versions: { version: number; createdAt: string; authorName: string }[];
}

export interface RoleInput {
  name: string;
  model: string | null;
  effort: string | null;
  skill: string;
  /** 省略すると変えない */
  tools?: ToolCapability[];
  toolsOff?: ToolCapability[];
}

/**
 * 権限の単位。部署・社員・プロジェクトの権限をこの単位で扱う（Q110）。
 * web = WebSearch・WebFetch、command = Bash、browser = ブラウザでの確認（作業フォルダの HTML を Chrome で開く）、
 * ios = iOS での確認（その社員が立てた Expo のサーバーを、サンドボックスをかけたシミュレーターの Expo Go で開く。command と合わせ、
 * 待ち受けを許すサンドボックス（「標準」・サンドボックスなし）で使う。Q119）、github:<owner/repo>:<段階> = GitHub の接続の権限（Q112）、
 * ultracode = UltraCode（Workflow の道具でサブエージェントを並列・段階的に動かす。Q127）。
 * install = スキル・道具の導入（導入を CEO に申請できる。導入そのものは、CEO が許可するたびに AIDC が行う。Q139）。
 * ライブラリの取得（packages）と外部サービスの閲覧（service:）は v0.108 で除いた（サンドボックスと WebSearch・WebFetch で足りるため。保存データの版34で外した）
 */
export type Capability = BasicCapability | `github:${string}` | ToolCapability;

/**
 * スキル・プラグイン・MCP の権限（Q125）：skill:<名前>・plugin:<名前@マーケットプレイス>・mcp:<名前>。
 * <種類>:* は、その種類で会社全体が使わせてよいものすべて。スキルとプラグインは初めから全員が使え、使わせないものを外す。
 * MCP は選んだものだけを使わせる
 */
export type ToolKind = "skill" | "plugin" | "mcp";
export type ToolCapability = `skill:${string}` | `plugin:${string}` | `mcp:${string}`;
export const TOOL_KINDS: readonly ToolKind[] = ["skill", "plugin", "mcp"];
export const TOOL_KIND_LABEL: Record<ToolKind, string> = { skill: "スキル", plugin: "プラグイン", mcp: "MCP" };
export function splitToolCapability(c: string): { kind: ToolKind; name: string } | undefined {
  const i = c.indexOf(":");
  const kind = c.slice(0, i) as ToolKind;
  const name = c.slice(i + 1);
  if (i < 0 || !TOOL_KINDS.includes(kind) || !name || name.length > 120 || /[\n,]/.test(name)) return undefined;
  return { kind, name };
}
export const toolCapability = (kind: ToolKind, name: string) => `${kind}:${name}` as ToolCapability;
export const isToolCapability = (c: string): c is ToolCapability => splitToolCapability(c) !== undefined;

/** 見つけたスキル・プラグイン・MCP1つ（設定 › ツール。Q125） */
export interface ClaudeTool {
  kind: ToolKind;
  name: string;
  /** スキル：personal 自分で入れたもの／claude.ai 同期したもの。MCP：connector claude.ai のコネクタ */
  source: string;
  description: string;
  /** 最後に探したときにあったか */
  present: boolean;
  /** CEOがまだ見ていない（新しく見つかったもの） */
  isNew: boolean;
  /** 使う人（MCP は、人事で役割と社員に付けたものを含む） */
  audience: ToolAudience;
  /** 使う人に入るが、役割か社員で外しているため使えない社員 */
  except: string[];
  /** CEO が自分で入れたものの、使う人の版（社員が導入したものは ToolInstall の revision を使う） */
  audienceRevision: number;
}
/** 外して使わせなくする種類（初めから全員が使える） */
export const isOffKind = (k: ToolKind) => k !== "mcp";
/** GET /api/claude-tools */
export interface ClaudeToolsView {
  tools: ClaudeTool[];
  /** 会社全体で使わせてよい MCP（mcp:* はすべて） */
  allowed: ToolCapability[];
  /** 会社全体で使わせないスキルとプラグイン（<種類>:* はすべて） */
  off: ToolCapability[];
  /** 最後に MCP を探した時刻（探していなければ null） */
  mcpScannedAt: string | null;
  /** 設定の版（会社全体の選択の保存に使う） */
  version: number;
}

/** GitHub の段階（Q112）：read 読む／branch 作業用ブランチ／main main まで／release リリースまで */
export const GITHUB_LEVELS = ["read", "branch", "main", "release"] as const;
export type GithubLevel = (typeof GITHUB_LEVELS)[number];
export const GITHUB_LEVEL_LABEL: Record<GithubLevel, string> = {
  read: "読み取り",
  branch: "書き込み",
  main: "マージ",
  release: "リリース",
};
export const isGithubLevel = (v: unknown): v is GithubLevel =>
  typeof v === "string" && (GITHUB_LEVELS as readonly string[]).includes(v);
/** リポジトリ名（owner/repo）として正しいか */
export const isRepoName = (v: unknown): v is string =>
  typeof v === "string" && /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(v) && !v.endsWith(".git");
export const githubCapability = (repo: string, level: GithubLevel): Capability =>
  `github:${repo.toLowerCase()}:${level}`;
/** github:<owner/repo>:<段階> を分ける。形が違えば undefined */
export function splitGithubCapability(c: string): { repo: string; level: GithubLevel } | undefined {
  const m = /^github:([^:]+):([a-z]+)$/.exec(c);
  if (!m?.[1] || !isRepoName(m[1]) || !isGithubLevel(m[2])) return undefined;
  return { repo: m[1].toLowerCase(), level: m[2] };
}

/** GitHub の接続のリポジトリごとの設定（設定 › ツールの GitHub） */
export interface GithubRepoSetting {
  /** owner/repo（小文字） */
  repo: string;
  /** 段階の上限 */
  max: GithubLevel;
  /** リリースまでのとき：approve 毎回CEOが承認する／auto 任せる（あとから知らせる） */
  release: "approve" | "auto";
}
export interface ConnectionLimits {
  /** バージョンタグの回数（1日） */
  tagsPerDay: number;
  /** 書き込みの件数（1時間） */
  writesPerHour: number;
}
/** 確かめた結果（つながるか、トークンの期限、リポジトリごとの既定のブランチと保護） */
export interface GithubStatus {
  checkedAt?: string;
  ok?: boolean;
  error?: string;
  login?: string;
  /** トークンの期限（分からなければ空） */
  expiresAt?: string;
  repos?: Record<
    string,
    { ok: boolean; error?: string; defaultBranch?: string; private?: boolean; protectedBranch?: boolean }
  >;
}
/** 設定 › ツールの GitHub（認証情報そのものは返さない） */
export interface GithubConnectionView {
  registered: boolean;
  /** アプリ全体で使わせるか（「社員に許可するツール」で GitHub を選んでいるか） */
  enabled: boolean;
  /** 保存庫（キーチェーン）が使えるか。使えなければ登録できない */
  vaultAvailable: boolean;
  /** トークンの見分け（前後の数文字だけ） */
  tokenHint: string;
  repos: GithubRepoSetting[];
  limits: ConnectionLimits;
  status: GithubStatus;
  version: number;
  /** 社員・部署が持っている GitHub の権限（接続を消す前の確認に使う） */
  holders: { name: string; capability: Capability }[];
}
/** 設定 › ツールの GitHub の保存（POST /api/connections/github）。token は登録・差し替えのときだけ */
export interface GithubConnectionInput {
  token?: string;
  repos: GithubRepoSetting[];
  limits: ConnectionLimits;
  version: number;
}

/** 権限の追加の依頼（部長からCEOへの決裁依頼の data.permission。Q111） */
export interface PermissionAsk {
  /** 持たせる社員 */
  employeeId: string;
  capability: Capability;
  /** メンバーの申請から上げたときの申請 */
  permissionId?: string;
}
/**
 * 権限を持たせる先：run このプロジェクトの間だけ／employee 社員に常に／department いまの部署の全員に常に
 * （承認した時点で部署にいる部長とメンバーの1人ずつ。後から入る社員には持たせない。Q111）
 */
export type PermissionScope = "run" | "employee" | "department";
/** 社員が実際に使える権限と出どころ（employee 社員・project プロジェクト） */
export interface EffectiveCapability {
  capability: Capability;
  /** company は初めから全員が使えるもの（スキルとプラグイン） */
  from: ("company" | "role" | "employee" | "project")[];
}

/** 社員の権限で選べる基本の権限（部長もメンバーも同じ） */
export const BASIC_CAPABILITIES = ["web", "command", "browser", "ios", "ultracode", "install"] as const;
/** Claude Code のツールを渡す基本の権限（設定 › ツール）。ほかの基本の権限は AIDC の道具を渡す（設定 › ツール） */
export type BasicCapability = (typeof BASIC_CAPABILITIES)[number];
export const CLAUDE_CODE_CAPABILITIES: readonly BasicCapability[] = ["web", "command", "ultracode"];
export const isBasicCapability = (c: unknown): c is BasicCapability =>
  typeof c === "string" && (BASIC_CAPABILITIES as readonly string[]).includes(c);

/** 雇用のときに初めから選んでおく権限（部長もメンバーも同じ。アプリ全体で止めているものは除いて使う。Q121）。
 * UltraCode は利用枠を多く使うため入れない（Q127） */
export const DEFAULT_CAPABILITIES: readonly Capability[] = ["web", "command", "browser"];

/** 合わせて要る権限（iOS での確認は Bash。Q121） */
const NEEDS: Partial<Record<Capability, readonly Capability[]>> = {
  ios: ["command"],
};
/** 選んでいる権限のために、足りない権限 */
export const missingCapabilities = (list: readonly Capability[]): Capability[] =>
  [...new Set(list.flatMap((c) => NEEDS[c] ?? []))].filter((c) => !list.includes(c));
/** その権限だけを持たせるときに、合わせて要る権限 */
export const neededFor = (c: Capability): readonly Capability[] => NEEDS[c] ?? [];

/**
 * 権限の一覧に1つ足す。GitHub はリポジトリごとに1つだけ持ち、高いほうの段階を残す
 */
export function addCapability(list: readonly Capability[], c: Capability): Capability[] {
  const g = splitGithubCapability(c);
  if (!g) return list.includes(c) ? [...list] : [...list, c];
  const rank = (x: GithubLevel) => GITHUB_LEVELS.indexOf(x);
  const same = list.find((x) => splitGithubCapability(x)?.repo === g.repo);
  const have = same && splitGithubCapability(same);
  if (have && rank(have.level) >= rank(g.level)) return [...list];
  return [...list.filter((x) => x !== same), c];
}

/** 外部送信の制限を「すべて禁止」にすると使えない基本の権限（Q114。iOS での確認は外へ送れないため止めない） */
export const stopsWithExternal = (c: string) => c === "web";

/** iOS での確認に要るもの1つの状態（Q119） */
export interface IosPart {
  ok: boolean;
  version?: string;
  /** 足りないとき、CEO に示す説明と入れ方 */
  problem?: string;
}

/** iOS での確認に要るものの状態（設定 › ツール。Q119） */
export interface IosStatus {
  xcode: IosPart;
  simulator: IosPart;
  axe: IosPart;
  expoGo: IosPart;
  /** すべてそろっているか */
  ready: boolean;
  /** 使える Expo の SDK の版 */
  sdk: number;
  /** AIDC が取る Expo Go（CEOがボタンを押したときだけ取る） */
  expoGoVersion: string;
  expoGoBytes: number;
  expoGoSource: string;
  /** 取っている途中なら、進み（0〜1） */
  downloading?: number;
  /** 取れなかった理由 */
  downloadError?: string;
}

export interface Department {
  id: string;
  name: string;
  domain: string;
  policy: string;
  managerId: string | null;
  memberIds: string[];
  /** 進行中のプロジェクト */
  activeProjectId: string | null;
  /** 待機中の定期プロジェクト（依頼した順） */
  waitingProjectIds: string[];
  /** オフィスの部屋の番号（左から0）。解体した部署は null */
  room: number | null;
  dissolved: boolean;
  dissolvedAt: string | null;
  /** 部長からの人員の追加依頼が対応中か（進行中でもメンバーを追加・雇用できる） */
  staffingOpen: boolean;
  /** メンバーを追加できないときの理由 */
  addBlock?: string;
  /** メンバーを外せないときの理由 */
  removeBlock?: string;
  /** 解体できないときの理由 */
  dissolveBlock?: string;
  version: number;
  /** 部長がいない部署の、前の部長（任命のときに、その権限に合わせるかを選べる。Q121） */
  previousManagerId?: string;
}

/** 部署の権限の一覧（人 × 権限）の保存（POST /api/departments/:id/capabilities）。変えた社員だけを渡す */
export interface DepartmentCapabilitiesInput {
  people: { id: string; version: number; capabilities: Capability[] }[];
}

/** 部署の作成・編集 */
export interface DepartmentInput {
  name: string;
  domain: string;
  policy?: string;
  /** 部長に任命する未配属の部長（作成のとき） */
  managerId?: string | null;
  /** 任命と合わせて変える、部長の社員の権限（省略すると変えない） */
  managerCapabilities?: Capability[];
}

/** 会社情報（設定 › 会社） */
export interface CompanyInput {
  name: string;
  ceoName: string;
  ceoHandle: string;
  version: number;
}

/** 部署のメンバーの上限（部長は別に1人。要件定義書「部署の人数と席の配置」） */
export const MAX_MEMBERS = 15;

/** メンバーの席の行の数。列の数は人数で変わる（seatColumns） */
export const SEAT_ROWS = 3;

/**
 * メンバーの人数に合う席の列の数（0〜9人は3列、10〜12人は4列、13〜15人は5列）。
 * オフィスでは列が増えた分だけその部署の部屋を横に広げる
 */
export function seatColumns(members: number): number {
  return Math.max(3, Math.min(Math.ceil(MAX_MEMBERS / SEAT_ROWS), Math.ceil(members / SEAT_ROWS)));
}

/** オフィスに少なくとも置く、部署の部屋の数（足りない部屋は空き部屋） */
export const MIN_ROOMS = 3;

/** 部署の部屋の数：3つか、一番右の部署の部屋まで。rooms は部署の部屋の番号（左から0） */
export const roomCount = (rooms: readonly (number | null)[]) =>
  Math.max(MIN_ROOMS, rooms.length, ...rooms.map((r) => (r ?? -1) + 1));

/**
 * 席の番号（要件 Q133）。列を先に数える（列×3＋行）。メンバーが増えて部屋が右に広がっても、今いる人の席は変わらない
 */
export const seatNumber = (row: number, col: number) => col * SEAT_ROWS + row;
export const seatPosition = (seat: number) => ({ row: seat % SEAT_ROWS, col: Math.floor(seat / SEAT_ROWS) });

/** 空いている席のうち、前の行の左から数えて最初の席。cols は席の列の数。なければ null */
export function firstFreeSeat(taken: ReadonlySet<number>, cols: number): number | null {
  for (let row = 0; row < SEAT_ROWS; row++)
    for (let col = 0; col < cols; col++) if (!taken.has(seatNumber(row, col))) return seatNumber(row, col);
  return null;
}

/** オフィスのレイアウトの保存（要件 Q133）。部屋のある部署と、席のあるメンバーをすべて並べる */
export interface OfficeLayoutInput {
  /** 部屋の番号（左から0） */
  rooms: { departmentId: string; room: number }[];
  /** 席の番号（seatNumber） */
  seats: { employeeId: string; seat: number }[];
  /** 開いたときの Org.officeVersion */
  version: number;
}

export interface Org {
  company: { name: string; ceoId: string; version: number };
  /** オフィスのレイアウトの版（保存するたびに上がる） */
  officeVersion: number;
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
  /** 資料室から選んだ参考資料（資料の id） */
  refDocs?: string[];
  notes?: string;
  /** 定期実行の設定（なければ通常のプロジェクト） */
  schedule?: Schedule | null;
  /** 専用フォルダ（PCで選ぶ。空なら回ごとの作業フォルダ。送らなければ変えない） */
  folder?: string;
  /** 使う素材（素材棚の素材の id。送らなければ変えない。Q126） */
  assets?: string[];
}

export interface ProjectSummary {
  id: string;
  title: string;
  status: ProjectStatus;
  departmentId: string | null;
  phase: RunPhase | null;
  stepsDone: number;
  stepsTotal: number;
  /** いまメンバーが作業している依頼の数（M13 段階B。同じプロジェクトで同時に動く） */
  working: number;
  openRequests: number;
  /** CEOが中断している（新しい作業を始めない） */
  paused: boolean;
  /** 中止を受け付け、部長が中止時点の実績書を作っている */
  cancelling: boolean;
  /** 定期実行の説明（例：「毎週月曜 9:00」）。通常のプロジェクトは空 */
  recurring: string;
  /** 次の予定回（定期プロジェクト） */
  nextRunAt: string | null;
  /** 待機中の回がある（部署で別のプロジェクトが進行中、または前の回が終わっていない） */
  waiting: boolean;
  /** いま効いている権限モード（プロジェクトの上書きか会社全体の既定。Q123） */
  permissionModeEffective: PermissionMode;
  /** いま効いているサンドボックス（プロジェクトの上書きか会社全体の既定。外部への送信で狭まったものを含む。Q124） */
  fenceEffective: Fence;
  version: number;
  createdAt: string;
  updatedAt: string;
  /** 完了・中止した日時。まだなら null（全体進捗で、終わった札を1日で外す） */
  endedAt: string | null;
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
  /** CEOが承認で選んだ「CEOの承認」（提出したばかりの計画書では false） */
  needsApproval: boolean;
  /** 部長が計画書で「CEOの承認を勧める」としたステップ（要件 Q060、v0.128） */
  approvalHint: boolean;
  status: StepStatus;
  returnCount: number;
  /** 先に終える必要があるステップの番号（自分より小さい番号だけ。空は最初から始められる。Q045） */
  after: number[];
  /** 書き込み先（作業フォルダの中の場所。空は指定なし） */
  area: string;
  /** コードの仕事で作業場所を分けたステップの作業用ブランチ（専用フォルダに残る。空は分けていない。M13 段階C） */
  branch: string;
  /** 作業場所（専用フォルダからの相対。片付けたあとは空） */
  workdir: string;
  /** 書き込み先の外への書き込みを止めたファイル（作業フォルダからの相対。古い順） */
  deniedWrites: string[];
  /** 担当が使う権限（Q138）。null は書かれていない（前の版の計画書） */
  needs: PlanNeed[] | null;
}

/** 計画書のステップに書かれた、要る権限（Q138） */
export interface PlanNeed {
  label: string;
  /** サンドボックスの外で動かすコマンド */
  command: boolean;
  why: string;
  /** 担当がまだ使えない */
  missing: boolean;
}

/** 足りない権限への答え。project・always は権限、ask・allow はコマンド（プロジェクトの許可ルールに足す） */
export type NeedAnswer = "project" | "always" | "ask" | "allow" | "no";
export const NEED_ANSWER_LABEL: Record<NeedAnswer, string> = {
  project: "このプロジェクトの間だけ",
  always: "この社員に常に",
  ask: "毎回確認",
  allow: "許可",
  no: "許可しない",
};

/** 計画に要り、担当がまだ使えないもの（Q138 (2)・(3)）。計画書の承認と一緒に答える */
export interface PlanShortage {
  key: string;
  kind: "capability" | "command";
  label: string;
  employeeIds: string[];
  steps: number[];
  /** 何に使うか（部長の説明） */
  why: string[];
  /** 選べる答え。先頭が初めの選択 */
  options: NeedAnswer[];
  /** PC でだけ選べる答え */
  pcOnly: NeedAnswer[];
  /** 部長の勧めと、その理由 */
  recommend?: NeedAnswer;
  recommendWhy: string;
  notes: string[];
}

export interface Plan {
  id: string;
  revision: number;
  summary: string;
  status: "submitted" | "approved" | "returned";
  comment: string;
  steps: PlanStep[];
  /** 足りない権限（CEOの確認待ちの計画書だけ。決めたあとは空） */
  shortages: PlanShortage[];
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
  /** 部長がこの報告を確かめている最中なら、確かめ始めた時刻 */
  reviewingSince?: string;
  /** 一時的な失敗のあとにやり直した回数 */
  tries: number;
  /** 待っている理由（limit = 利用枠待ち、login = ログイン待ち、retry = やり直し待ち） */
  waitReason: "" | "limit" | "login" | "retry";
  /** メンバーが報告した手詰まり（理由・影響・選択肢） */
  blocker: string;
  /** 部長が委任した権限（と、決裁で許可されたもの） */
  grants: Capability[];
  report: string;
  review: string;
  createdAt: string;
  updatedAt: string;
}

/** svg は図（文字で書いた絵）。画面では絵として出し、部長とメンバーは文字として読む */
export type DocumentFileType = "markdown" | "text" | "pdf" | "video" | "image" | "svg" | "subtitle" | "other";

export interface DocumentInfo {
  id: string;
  title: string;
  kind: "deliverable" | "working" | "record" | "application" | "reference";
  /** 部署の資料室。会社の資料室は null */
  departmentId: string | null;
  runId: string | null;
  projectId: string | null;
  projectTitle: string | null;
  runSeq: number | null;
  /** 会社の資料室の中の区切り（解体した部署の「旧〇〇部」など） */
  folder: string;
  /** 作業フォルダの中の場所（docs/test/R5/結果.md など）。場所のない資料は ''（要件 Q129、v0.128） */
  path: string;
  /** CEOが判断や確認に使う資料（要件 Q129 (3)） */
  forCeo: boolean;
  authorId: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  fileName: string;
  fileType: DocumentFileType;
  size: number;
  trashedAt: string | null;
}

export interface DocumentVersionInfo {
  version: number;
  authorId: string | null;
  createdAt: string;
  fileName: string;
  fileType: DocumentFileType;
  size: number;
}

export interface DocumentDetail extends DocumentInfo {
  /** 表示している版 */
  shownVersion: number;
  versions: DocumentVersionInfo[];
  /** 文字の資料（Markdown・テキスト・字幕）の本文 */
  body?: string;
  /** 参考資料に指定しているプロジェクト */
  referencedBy: { projectId: string; title: string; version: number; status: string }[];
  /** 報告で提出された版と、その版の確認の結果（新しい順） */
  submissions: {
    version: number;
    submittedAt: string;
    submitterId: string;
    reviewerId: string;
    attempt: number;
    result: "accepted" | "returned" | "pending";
    comment: string;
  }[];
  /** 作業で読まれた記録（新しい順） */
  uses: {
    employeeId: string | null;
    version: number;
    at: string;
    projectTitle: string | null;
    runSeq: number | null;
  }[];
}

/** 資料室の置き場所（部署か会社） */
export interface DocumentPlace {
  /** 部署の id か "company" */
  id: string;
  name: string;
  count: number;
}

/** ゴミ箱に移す前の確認 */
export interface TrashCheck {
  movable: { id: string; title: string }[];
  /** 移せない資料と理由 */
  blocked: { id: string; title: string; reason: string }[];
  /** 移せるが、記録として使われている資料 */
  records: { id: string; title: string; note: string }[];
}

/** ゴミ箱の資料 */
export interface TrashItem {
  id: string;
  title: string;
  kind: DocumentInfo["kind"];
  trashedAt: string;
  /** 元の場所 */
  from: string;
  /** 自動で削除されるまでの日数 */
  daysLeft: number;
}

/** 資料室 › 利用申請書。承認はプロジェクトの回の間だけ有効 */
export interface ApplicationSummary {
  type: ApplicationType;
  requestId: string;
  service: string;
  purpose: string;
  scope: string;
  period: string;
  approvedAt: string | null;
  projectId: string;
  projectTitle: string;
  runSeq: number;
  /** 回が終わり、承認が切れている */
  expired: boolean;
  /** その回でサービスを使わせた作業の数 */
  uses: number;
  documentId: string | null;
}

/** プロジェクトの参考資料（指定した時点の版） */
export interface ProjectRefDoc {
  id: string;
  title: string;
  version: number;
  departmentId: string | null;
  place: string;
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
  usage: RunUsage;
}

/** 回の AI の使い方（要件 Q083。サブスクリプションでは料金でなく利用枠の上限が仕事を止めるため、枠の使い方を示す） */
export interface RunUsage {
  /** AI の実行の回数 */
  runs: number;
  /** API で実行した場合の参考の料金（請求される額ではない） */
  costUsd: number;
  /** うちサブエージェント（UltraCode のワークフロー）が使ったトークン数。料金には入らない。記録がなければ省く（Q127） */
  subagentTokens?: number;
  /** 利用枠の上限で止まった回数と、止まっていたおよその時間（分） */
  limitStops: number;
  limitMinutes: number;
  /** 週の枠の使用率（%）。回の最初と最後の実行で届いた値。同じ期間のほかの利用も含む。届いていなければ null */
  week: { first: number; last: number } | null;
}

export interface ProjectDetail extends ProjectSummary {
  body: string;
  goal: string;
  completionApproval: boolean;
  refs: string;
  refDocs: ProjectRefDoc[];
  notes: string;
  run: ProjectRun | null;
  requests: CeoRequest[];
  schedule: Schedule | null;
  /** 定期プロジェクトの各回（新しい順） */
  rounds: RoundSummary[];
  /** 予定回の記録（新しい順。スキップ・待機した回と理由） */
  slots: ScheduleSlot[];
  /** 待機中の回（あれば） */
  waitingRound: { slotAt: string | null; since: string } | null;
  /** 次の回から使う承認段階（計画書のステップ番号）。null なら前回の計画書のまま */
  approvalSteps: number[] | null;
  /** 専用フォルダ（空なら回ごとの作業フォルダ） */
  folder: string;
  /** 権限モードの上書き（空なら会社全体の既定。Q123） */
  permissionMode: PermissionMode | "";
  /** サンドボックスの上書き（空なら会社全体の既定。Q124） */
  fence: Fence | "";
  /** 標準で試す道具（空ならすべて AIDC の道具。Q137） */
  standardTrials: StandardTrial[];
  /** 実機での確認に使ってよい端末の印（空なら使わない。Q128） */
  devices: string[];
  /** 使う素材（Q126） */
  assets: ProjectAsset[];
}

// ── 素材棚（Q126） ─────────────────────

/** unitypackage は .unitypackage のファイル、folder はフォルダ */
export type AssetKind = "unitypackage" | "folder";
/** 元のファイルの状態：ok・missing（見つからない）・changed（登録したときから大きさか日時が変わった） */
export type AssetState = "ok" | "missing" | "changed";

export interface AssetInfo {
  id: string;
  name: string;
  kind: AssetKind;
  /** 元の場所（ホームフォルダは ~ で示す） */
  place: string;
  source: string;
  license: string;
  memo: string;
  /** 分類（キャラクター・背景・効果・音・UI など。自由に書ける。Q126 (7)） */
  category: string;
  /** 登録したとき（か、CEOが確かめたとき）の大きさ（バイト） */
  size: number;
  state: AssetState;
  /** 使っているプロジェクト（削除したものを除く） */
  projects: { id: string; title: string; status: ProjectStatus }[];
  version: number;
}

/** Unity でダウンロード済みで、まだ棚にない素材 */
export interface AssetDownload {
  path: string;
  name: string;
  publisher: string;
  category: string;
  size: number;
  mtime: string;
}

export interface AssetShelf {
  assets: AssetInfo[];
  downloads: AssetDownload[];
}

export interface AssetInput {
  /** 登録のとき：元の場所（.unitypackage のファイルかフォルダ） */
  path?: string;
  name?: string;
  source?: string;
  license?: string;
  memo?: string;
  category?: string;
  /** 編集のとき：いまの版 */
  version?: number;
  /** 編集のとき：元の大きさと日時の控えを新しくする（「確かめた」） */
  recheck?: boolean;
}

export interface ProjectAsset {
  id: string;
  name: string;
  kind: AssetKind;
  state: AssetState;
}

// ── 権限プロンプトと権限モード（Q123） ─────────────────────

/** ask は Manual（毎回CEOに聞く）／auto は auto モードの分類器（Claude Code の分類器） */
export type PermissionMode = "ask" | "auto";

// ── 許可ルール（Q135）・サンドボックスの外で動かすコマンド（Q136）・標準で試す（Q137） ──

/** mode は権限モードに従う（ルールなしと同じ）、allow 許可・ask 確認・deny 禁止（Claude Code の permissions） */
export type PermissionAction = "mode" | "allow" | "ask" | "deny";
export const PERMISSION_ACTION_LABEL: Record<PermissionAction, string> = {
  mode: "権限モードに従う",
  allow: "許可",
  ask: "確認",
  deny: "禁止",
};
/** 制限の強さ。大きいほど強い。重なったときは強いものが効く */
export const PERMISSION_STRICTNESS: Record<PermissionAction, number> = { allow: 0, mode: 1, ask: 2, deny: 3 };
/** 許可ルールを持たせる所 */
export type RuleScope = "company" | "employee" | "project";
export const RULE_SCOPE_LABEL: Record<RuleScope, string> = {
  company: "会社全体",
  employee: "社員",
  project: "プロジェクト",
};
export interface PermissionRule {
  /** コマンドの書き方（Claude Code の Bash(…) の中。例：git push *） */
  pattern: string;
  action: PermissionAction;
  /** サンドボックスの外で動かす（会社全体とプロジェクトだけ） */
  outside: boolean;
}
/** MCP の操作のルール。tool が空なら、その MCP 全体（「確認」か「禁止」だけ） */
export interface McpRule {
  server: string;
  tool: string;
  action: Exclude<PermissionAction, "mode">;
}
/** MCP の表示の名前。プラグインの中の MCP（plugin:<プラグイン>:<名前>）は、どのプラグインのものかを添える */
export function mcpServerLabel(name: string): string {
  const m = /^plugin:([^:]+):(.+)$/.exec(name);
  return m ? `${m[2]}（プラグイン ${m[1]}）` : name;
}
/** 許可ルールの画面に並べる MCP */
export interface McpServerView {
  /** Claude Code での名前 */
  name: string;
  /** プラグインの中の MCP なら、そのプラグインの名前 */
  plugin?: string;
  /** claude.ai のコネクタか */
  connector: boolean;
  /** 覚えた操作の名前（一度も使っていなければ空） */
  tools: string[];
}
export interface PermissionRules {
  scope: RuleScope;
  name: string;
  rules: PermissionRule[];
  mcp: McpRule[];
  /** ルールを決められる MCP（会社全体で使わせているものと、ルールが残っているもの） */
  servers: McpServerView[];
  /** 保存のときに送り返す版 */
  version: string;
  /** 合わせて効く、ほかの所のルール */
  others: { scope: RuleScope; name: string; rules: PermissionRule[]; mcp: McpRule[] }[];
}
/** CEOへの1回だけのお知らせ（閉じたら出さない） */
export interface CeoNotice {
  id: string;
  kind: string;
  body: string;
  createdAt: string;
}
/** 用途の名前で選べるコマンド */
export interface CommandUse {
  key: string;
  label: string;
  commands: string[];
  warning?: string;
  /** 社員への伝え方（この用途のコマンドが外で動くとき、指示文に足す） */
  how?: string;
}
/** 標準で試せる AIDC の道具 */
export const STANDARD_TRIALS = [
  "github",
  "browser",
  "ios",
  "unity",
  "device",
  "count",
  "server",
  "preview",
  "expo",
] as const;
export type StandardTrial = (typeof STANDARD_TRIALS)[number];
/** 社員のサンドボックス：standard 「強化」／wide サンドボックス「標準」／none サンドボックスなし（Q124） */
export type Fence = "standard" | "wide" | "none";
/** 許可の範囲：この1回／この作業の間（部長はこの回の間）／このプロジェクトでは今後も */
export type OpScope = "once" | "task" | "project";

/** 社員の範囲外の権限プロンプト。open は社員が待っている、paused は30分を過ぎて作業を区切った */
export interface OpConfirm {
  id: string;
  runId: string;
  projectId: string;
  projectTitle: string;
  departmentId: string;
  employeeId: string;
  role: "manager" | "member";
  taskId: string | null;
  /** 作業のステップの番号（部長なら null） */
  stepSeq: number | null;
  tool: string;
  /** やさしい言葉の説明（「サンドボックスの外でコマンドを実行する」など） */
  label: string;
  /** コマンドやファイルの場所そのもの */
  detail: string;
  /** 社員の説明（コマンドに添えた説明など） */
  reason: string;
  /** サンドボックスの外で動く */
  unsandboxed: boolean;
  /** そのコマンドだけに足す通信先（Bash の allowed_domains） */
  domains: string[];
  status: "open" | "paused" | "allowed" | "denied" | "withdrawn";
  scope: OpScope | "";
  comment: string;
  version: number;
  createdAt: string;
  decidedAt: string | null;
  /** 社員が待つ期限（open のとき） */
  waitUntil: string | null;
  /** 許可ルールの「確認」で届いた（毎回聞くため、答えは「この1回」だけ。Q135 (4)） */
  byRule: boolean;
  /** 一緒に変えた許可ルール（「git push * を許可ルールに追加」など。変えていなければ空） */
  ruleText: string;
  /** 許可ルールに足す・「確認」を「許可」に変えるときに選べるもの（答えを待つコマンドだけ。Q135 (7)） */
  offer: RuleOffer | null;
}

/** 権限プロンプトに答えるときに、許可ルールをどう変えられるか（Q135 (7)） */
export interface RuleOffer {
  /** まだ許可していないコマンド。つないだコマンドは1つずつ */
  parts: {
    command: string;
    /** 「ここまで同じコマンド」の形（git push * など）。出せなければ null */
    wide: string | null;
    /** wide を出さない理由。runs は中で何でも実行できる、deletes は消す操作 */
    why: "" | "runs" | "deletes";
    /** あとから取り消せないことがある（公開・送信・削除） */
    irreversible: boolean;
  }[];
  /** 「サンドボックスの外で動かす」も一緒に足す（社員ごとには決められない） */
  outside: boolean;
  /** 当たっている「確認」のルール */
  asks: { scope: RuleScope; pattern: string }[];
  /** asks をここで「許可」に変えられる（会社全体のルールは設定で変える） */
  canAllow: boolean;
}

/** CEOが許した操作の決まり（このプロジェクトでは今後も、など） */
export interface OpRule {
  id: string;
  projectId: string;
  employeeId: string | null;
  scope: OpScope;
  tool: string;
  label: string;
  uses: number;
  createdAt: string;
}

// ── プレビュー（Q122） ─────────────────────────────

/** 開く窓の大きさ */
export type LaunchDevice = "iphone" | "ipad" | "pc";

/** アプリの動かし方 */
export interface Launch {
  title: string;
  /** 作業場所からの相対 */
  folder: string;
  /** 組み立てのコマンド（空なら、そのまま開けるページ） */
  command: string;
  /** 組み立てたものが入るフォルダ（folder からの相対） */
  output: string;
  device: LaunchDevice;
  /** 部長が添えたものか、AIDC が成果から見分けたものか */
  from: "manager" | "found";
  /** 種類。ios は iPhone のアプリ（folder が Xcode のプロジェクト .xcodeproj か、署名なしに組み立てた .app。「iPhone にインストール」で使う。Q122 (9)） */
  kind?: "web" | "ios";
  /** サーバーを始めるコマンド（サーバーが要るアプリだけ。画面とサーバーを1つのポートで配る。Q122 (13)） */
  server?: string;
}

export interface TrySession {
  id: string;
  projectId: string;
  projectTitle: string;
  launch: Launch;
  state: "copying" | "building" | "starting" | "ready" | "failed";
  /** 開いたあとにサーバーが止まったか（state は failed） */
  crashed: boolean;
  /** 開く住所（この Mac の中だけ） */
  url: string | null;
  error: string | null;
  /** 組み立て・サーバーの出力の終わりの部分（失敗したとき） */
  log: string;
  startedAt: string;
  /** 窓の保存場所の名前（プロジェクトごと） */
  partition: string;
  /** スマホ・タブレットから始めたときの、その端末の名前（PCから始めたら null。PCに窓を出さない） */
  by: string | null;
}

/** 設定 › ツールの Expo（Q112）。トークンは返さない */
export interface ExpoAccountView {
  registered: boolean;
  /** このPCで認証情報を安全に保存できるか */
  vaultAvailable: boolean;
  /** トークンのアカウント */
  account: string;
  /** トークンの前後の数文字 */
  tokenHint: string;
  status: { ok?: boolean; error?: string; checkedAt?: string };
  version: number;
  /** 公開の道具（eas-cli）が入っているか */
  toolInstalled: boolean;
}

/** Expo Go に届ける前に示すもの（Q122 (8)）。承認すると、この中身を送る */
export interface ExpoPreview {
  id: string;
  /** アプリの名前 */
  title: string;
  files: number;
  bytes: number;
  account: string;
  /** Expo の側のプロジェクトの名前（Expo Go の PROJECTS に出る） */
  slug: string;
  /** Expo の側にプロジェクトを作るか（初めて届けるとき） */
  create: boolean;
  /** 公開の道具を入れるか（初めて届けるとき） */
  install: { version: string; mb: number } | null;
  /** 前に届けたものを消すか */
  replaces: boolean;
}

export interface ExpoPublished {
  title: string;
  slug: string;
  account: string;
  /** Expo Go で開くリンク（exp://…） */
  link: string;
  files: number;
  bytes: number;
  publishedAt: string;
  /** 届けた端末（PCなら null） */
  by: string | null;
}

export type ExpoJobState = "building" | "ready" | "publishing" | "stopping" | "failed";

/** プロジェクトの「Expo に公開」 */
export interface ExpoInfo {
  /** 届けられる Expo のアプリ（なければ null。このときは画面に出さない） */
  app: { title: string; folder: string } | null;
  /** いま届けられない理由（押せないときに示す） */
  blocked: string | null;
  /** 登録した Expo のアカウント */
  account: string | null;
  job: { state: ExpoJobState; preview: ExpoPreview | null; error: string | null; log: string } | null;
  published: ExpoPublished | null;
  /** App Store の Expo Go が対応する SDK の版 */
  sdk: number;
}

/** 設定 › ツールの「iPhone・iPad の実機」（Q122 (9)）。チームの ID・証明書の名前・端末の名前は返さない */
export interface IphoneSetupView {
  /** Xcode が入っているか */
  xcode: boolean;
  /** Xcode にログインした開発者登録のチーム */
  team: "paid" | "free" | null;
  /** 開発用の証明書（Apple Development） */
  certificate: { expires: string } | null;
  /** 開発用のプロファイル（チーム共通のもの）。device：つないだ iPhone を含むか */
  profile: { expires: string; device: boolean } | null;
  /** つないだ iPhone（入れる先。選んでいなければ、つながっている最初の1台） */
  device: { model: string; os: string; connected: boolean; paired: boolean; developerMode: boolean } | null;
  /** つないだことのある iPhone・iPad（v0.126。CEO が入れる先と、部署が実機で確かめる端末を選ぶ。Q128） */
  devices: IphoneDeviceView[];
  /** 足りないものと直し方（CEO が行うもの） */
  missing: string[];
  /** プロファイルを AIDC が用意してから入れるか */
  willPrepare: boolean;
  checkedAt: string;
}

/**
 * 端末（Q128）。key は UDID から作った印で、UDID と端末の名前は返さない。
 * ready：iOS 17 以降・ペアリング済み・デベロッパモードがオン・つながっている（ケーブルか同じ Wi-Fi）
 */
export interface IphoneDeviceView {
  key: string;
  model: string;
  os: string;
  connected: boolean;
  paired: boolean;
  developerMode: boolean;
  /** iOS 17 より古く、使えない（v0.127。iOS を上げるよう示す） */
  tooOld?: boolean;
  ready: boolean;
  /** 開発用のプロファイルに入っているか（入っていなければ、入れるときに AIDC が用意する） */
  inProfile: boolean;
}

export type IphoneJobState =
  | "checking"
  | "preparing"
  | "building"
  | "signing"
  | "installing"
  | "launching"
  | "done"
  | "failed";

/** 設定 › ツールの「Chrome」（Q109）。ブラウザでの確認に使う Google Chrome があるか */
export interface ChromeSetupView {
  found: boolean;
  /** Google Chrome.app の場所 */
  app: string | null;
  /** 版（例：159.0.8154.112）。読めなければ null */
  version: string | null;
}

/** 設定 › ツールの「Godot」（Q122 (10)）。CEO が入れた Godot を AIDC が確かめたもの */
export interface GodotSetupView {
  /** 社員に使わせられるか（本体が Godot 4 で、Web 用と iOS 用のひな形がある） */
  usable: boolean;
  /** 本体の場所（Godot.app） */
  app: string | null;
  /** 版（例：4.8.stable.official.6b1d9928d） */
  version: string | null;
  /** 書き出しのひな形の場所と、ひな形があるか */
  templates: { dir: string | null; web: boolean; ios: boolean };
  /** 足りないものと入れ方（CEO が行うもの） */
  missing: string[];
  /** AIDC が持つスキル「godot」の中身（編集できない） */
  skill: string;
  checkedAt: string;
}

/** 設定 › ツールの「Unity」（Q122 (11)）。CEO が Unity Hub で入れた Unity を AIDC が確かめたもの */
export interface UnitySetupView {
  /** 社員に使わせられるか（Unity 6 の正式版・iOS と Mac の部品・ライセンスがある） */
  usable: boolean;
  hub: boolean;
  /** 使う版（例：6000.7.1f1）と本体の場所 */
  version: string | null;
  path: string | null;
  /** ほかに入っている版 */
  others: string[];
  ios: boolean;
  mac: boolean;
  /** ライセンスのファイルがあるか（中身は読まない） */
  license: boolean;
  /** 足りないものと入れ方（CEO が行うもの） */
  missing: string[];
  /** AIDC が持つスキル「unity」の中身（編集できない） */
  skill: string;
  checkedAt: string;
}

/** プロジェクトの「iPhone にインストール」 */
export interface IphoneInfo {
  /** 入れられるアプリ（部長が添えた、種類 ios の動かし方） */
  apps: { title: string; folder: string }[];
  /** いま入れられない理由 */
  blocked: string | null;
  job: {
    state: IphoneJobState;
    title: string;
    error: string | null;
    log: string;
    /** 入れた端末の機種 */
    model: string | null;
    startedAt: string;
    finishedAt: string | null;
  } | null;
}

/** プレビューのサーバーにつなぐアプリを開くリンク（Q122 (13) の (g)）。サーバーの住所と、その端末の鍵を含む */
export interface TryAppLinks {
  expo: string | null;
  installed: string | null;
}

export interface TryInfo {
  launches: Launch[];
  /** 動かせない理由 */
  note: string | null;
  session: TrySession | null;
  /** いま動かしている、ほかのプロジェクトの名前 */
  other: string | null;
  /** 気づいたことを部長に送れるか（進行中のプロジェクトだけ） */
  canSend: boolean;
  /** プレビューのサーバーにつなげる、iPhone・iPad のアプリがあるか（Expo に公開したもの、部長が添えた iPhone のアプリ） */
  apps: { expo: boolean; installed: boolean };
  /** CEOの対応を待っている完了の承認。この間に送るときは、差し戻して送る（部長は、差し戻されるまで直せない） */
  approval: { id: string; version: number } | null;
}

/** プレビュー窓への操作（PCだけ）。写しは PNG（base64） */
export type TryWindowAction =
  | { action: "open"; projectId: string }
  | { action: "device"; device: LaunchDevice }
  | { action: "rotate" }
  | { action: "reload" }
  | { action: "panel"; open: boolean }
  | { action: "capture" }
  /** もう1人の画面を開く（サーバーが要るアプリだけ） */
  | { action: "second" }
  /** もう1人の画面を閉じる */
  | { action: "close" };

/** 定期プロジェクトの回 */
export interface RoundSummary {
  id: string;
  seq: number;
  phase: RunPhase;
  startedAt: string;
  endedAt: string | null;
  /** 予定回（初回は依頼した時点のため空） */
  slotAt: string | null;
  /** 回のプロジェクト実績書 */
  recordId: string | null;
  documents: number;
}

export interface ScheduleSlot {
  slotAt: string;
  outcome: "started" | "waiting" | "skipped";
  reason: string;
  runSeq: number | null;
}

export type CeoRequestKind =
  | "plan_review"
  | "stage_approval"
  | "completion_approval"
  | "question"
  | "report"
  | "decision"
  | "application"
  | "staffing"
  | "tool_install"
  | "tool_use";

/** CEOへの依頼の状態の名前 */
export const REQUEST_STATUS_LABEL: Record<CeoRequestStatus, string> = {
  open: "対応待ち",
  approved: "承認済み",
  returned: "差し戻し済み",
  answered: "回答済み",
  acknowledged: "確認済み",
  withdrawn: "取り下げ",
  decided: "決定済み",
  expired: "失効",
};

/** CEOへの依頼の種類の名前（画面と、内容を載せないスマホの通知で使う） */
export const REQUEST_KIND_LABEL: Record<CeoRequestKind, string> = {
  plan_review: "計画書の確認",
  stage_approval: "承認段階",
  completion_approval: "完了承認",
  question: "質問",
  report: "報告",
  decision: "決裁依頼",
  application: "利用申請",
  staffing: "人員の追加",
  tool_install: "導入の確認",
  tool_use: "使う人の決定",
};
export type CeoRequestStatus =
  | "open"
  | "approved"
  | "returned"
  | "answered"
  | "acknowledged"
  | "withdrawn"
  | "decided"
  /** 部署の解体により失効 */
  | "expired";

/** 人員の追加依頼の内容（部長が計画作成時に出す） */
export interface StaffingData {
  /** 必要な役割（人事 › 役割の役割の名前） */
  role: string;
  roleId: string | null;
  /** 担当業務 */
  duties: string;
  reason: string;
  /** 人員待ちのステップの番号 */
  steps: number[];
  /** CEOが対応したあとに追加したメンバー */
  added?: string[];
}

/** 決裁依頼の選択肢 */
export interface DecisionOption {
  label: string;
  /** 選んだときの影響 */
  impact: string;
}

/** 安全対策（使い方 › 安全対策。Q113）。内容といまの状態 */
export interface SafetyDevice {
  key: "irreversible" | "secret-scan" | "tested-merge" | "notice" | "rate-limit";
  name: string;
  /** 何をするか */
  what: string;
  /** いまの状態 */
  state: string;
}

/**
 * 利用申請の種類：この Mac への導入（Q118）と、ログインや契約などの CEOの準備（Q138 (5)）。外部サービスの閲覧（service）と置き場の追加（registry）は v0.108 で除き、
 * 前の版の申請書を示すためだけに残す
 */
export type ApplicationType = "service" | "install" | "prepare" | "registry";
export const APPLICATION_TYPE_LABEL: Record<ApplicationType, string> = {
  service: "利用申請",
  install: "この Mac への導入",
  prepare: "CEOの準備",
  registry: "置き場の追加",
};
export const applicationType = (a: { type?: ApplicationType }): ApplicationType => a.type ?? "service";

/** 利用申請の内容（部長の目線で書く） */
export interface ApplicationData {
  /** 種類。前の版の申請には無く、外部サービスの閲覧として扱う */
  type?: ApplicationType;
  /** この Mac への導入：確かめるコマンドの名前、入れ方の案内、AIDC が確かめた場所と版 */
  install?: { command: string; how: string; path?: string; version?: string };
  /** CEOの準備：何をどこで行うか */
  prepare?: { how: string };
  /** 前の版の置き場の追加：言語で足したとき（言語の id） */
  language?: string;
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
  /** 人員の追加依頼の内容 */
  staffing: StaffingData | null;
  /** 導入の確認と、使う人の決定の内容（Q139） */
  toolInstall: ToolInstall | null;
  /**
   * 確認の対象の資料（要件定義書 Q060・Q047）。部長が依頼に添えた資料（CEO向け。Q129）を先に、
   * 承認段階はそのステップで提出された資料と提出した版、完了承認はその回の成果物。version は添えた版
   */
  documents: DocumentInfo[];
  version: number;
  createdAt: string;
  decidedAt: string | null;
  /** CEOが対応した端末（PC・スマホ（端末名））。AIの道具や中止で閉じたときは null */
  decidedDevice: string | null;
}

/** 導入したスキル・道具の中身（AIDC が自分で調べたもの。Q139 (5)） */
export interface ToolParts {
  skills: number;
  /** 呼び出しの型（commands）とサブエージェントの型（agents） */
  commands: number;
  agents: number;
  mcp: number;
  hooks: number;
  /** ほかに、サンドボックスの外で動きうるもの（LSP・監視・画面の表示など）の名前 */
  others: string[];
  /** プログラムのファイルの数 */
  programs: number;
  files: number;
}

/**
 * inspected 調べただけ／requested 導入の確認待ち／checking 導入して確認中／checked 確認の報告が届き、使う人の決定待ち／
 * using 使用中／held 中身が変わったため停止中／rejected 却下／removed 削除済み
 */
export type ToolInstallStatus =
  | "inspected"
  | "requested"
  | "checking"
  | "checked"
  | "using"
  | "held"
  | "rejected"
  | "removed";
export const TOOL_INSTALL_STATUS_LABEL: Record<ToolInstallStatus, string> = {
  inspected: "調査のみ",
  requested: "導入の確認待ち",
  checking: "確認中",
  checked: "使う人の決定待ち",
  using: "使用中",
  held: "停止中",
  rejected: "却下",
  removed: "削除済み",
};

/** 使う人。どれかに当てはまる社員が使える */
export interface ToolAudience {
  all: boolean;
  /** その回の間だけ使えるプロジェクトの回 */
  runs: string[];
  employees: string[];
  roles: string[];
}

/** 社員が書いた、導入の前に調べたこと（Q139 (4)） */
export interface ToolResearch {
  purpose: string;
  author: string;
  network: string;
  login: string;
  cost: string;
  alternatives: string;
  risks: string;
  /** スキル：下書きを試した社員と結果（v0.166 より前の記録にはない） */
  trial?: string;
}

/** 確認した社員の報告（Q139 (7)） */
export interface ToolCheckReport {
  result: "ok" | "ng";
  tried: string;
  outcome: string;
  problems: string;
  /** スキル：AIDC の道具を使わずに、手順を最後まで終えられたか（v0.166 より前の記録にはない） */
  standalone?: string;
  at: string;
}

/** 社員が作った・見つけたスキル・プラグイン・MCP（Q139） */
export interface ToolInstall {
  id: string;
  /** skill は社員が作ったスキル（~/.claude/skills に置く） */
  kind: ToolKind;
  /** 入れたあとの権限の名前（skill:<名前>・plugin:<名前>@<置き場>・mcp:<名前>） */
  capability: ToolCapability;
  name: string;
  version: string;
  /** 入手元（置き場、MCP のコマンドか URL、作った社員の作業フォルダの場所） */
  source: string;
  parts: ToolParts;
  /** サンドボックスの外で、CEO と同じ権限で動くもの。なければ空 */
  outside: string[];
  /** スキル：確認したあとに、~/.claude/skills の中身が書き換わった（社員は確認した版を使い続ける） */
  edited: boolean;
  /** 前の版から変わったファイル（版を替えるときと、中身が書き換わったとき） */
  changes: { added: string[]; changed: string[]; removed: string[] } | null;
  previousVersion: string | null;
  research: ToolResearch | null;
  report: ToolCheckReport | null;
  status: ToolInstallStatus;
  audience: ToolAudience;
  projectId: string | null;
  projectTitle: string;
  requestedBy: string;
  testerId: string | null;
  createdAt: string;
  installedAt: string | null;
  removedAt: string | null;
  note: string;
  /** 状態の版（古い画面からの操作を受け付けない） */
  revision: number;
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
    | "discard"
    | "proceed";
  comment?: string;
  /** 決裁依頼で選んだ選択肢の番号（0から） */
  choice?: number;
  version: number;
  /** 計画の確認で、CEOの承認を必要とするステップの id */
  approvalStepIds?: string[];
  /** 計画の確認で、足りない権限への答え（PlanShortage の key ごと。Q138） */
  needs?: Record<string, NeedAnswer>;
  /** 使う人の決定：使わせる人（project はこのプロジェクトの社員）。削除は decision を discard にする（Q139 (7)） */
  audience?: { to: "project" | "pick" | "all"; employees?: string[]; roles?: string[] };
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
  /** 報告で提出した成果物（version は提出したときの版） */
  attachments: DocumentInfo[];
  /** オフィスで特別な動きにする投稿の目印（celebrate：プロジェクトの完了の労い） */
  tag?: "celebrate";
  createdAt: string;
}

// ── 相談役の部屋（M4） ─────────────────────────────

/** 相談役が用意する操作（要件「相談役が行える操作」）。上から順に実行する */
export type ProposalOp =
  | { kind: "create_department"; name: string; domain: string; policy: string }
  | { kind: "create_role"; name: string; skill: string; model: string | null; effort: string | null }
  | {
      kind: "hire";
      name: string;
      kana: string;
      handle: string;
      position: "member" | "manager";
      /** 役割の名前（部長は「マネジメント」） */
      role: string;
      /** 所属部署の名前（未配属なら null）。同じ案で作る部署も指せる */
      department: string | null;
      model: string | null;
      effort: string | null;
      skill: string;
      profile: string;
      appearance: Appearance;
      capabilities: Capability[];
    }
  | { kind: "assign"; handle: string; name: string; department: string }
  | {
      kind: "project_draft";
      title: string;
      body: string;
      goal: string;
      completionApproval: boolean;
      refs: string;
      notes: string;
    }
  /** バックアップからの復元（1つの案に1件だけ。実行すると今のデータを置き換える） */
  | { kind: "restore_backup"; backup: BackupInfo }
  | EditOp
  | RightsOp;

/** 編集の案で変わる項目。変更前と変更後を文字で示す */
export interface EditChange {
  /** 項目名（例：担当領域） */
  label: string;
  before: string;
  after: string;
  /** 長い文章（行ごとの違いを示す） */
  long?: boolean;
  /** 権限（社員の権限）が変わる */
  authority?: boolean;
  /** 項目名がコマンドそのもの（等幅で示す） */
  code?: boolean;
}

/** 操作が範囲を広げるか（広げる操作を含む案は、PCでだけ実行する。要件「相談役が行える操作」） */
interface OpReach {
  /** 社員ができることが増える */
  widens?: boolean;
  /** 増えるとは限らないが、画面と同じくPCでだけ変えるもの（会社全体の既定に戻す、標準で試す） */
  pcOnly?: boolean;
  /** 確かめてほしいこと（ほかの所の強いルールが残る、取り消せない操作を含むなど） */
  notes?: string[];
}

/** すでにある部署・役割・プロジェクト・社員の編集（要件「相談役が行える操作」） */
export interface EditOp extends OpReach {
  kind: "edit_project" | "edit_department" | "edit_role" | "edit_employee";
  /** 対象の内部の識別子 */
  id: string;
  /** 案を出した時点の対象の版。実行するときに変わっていれば、何も実行しない */
  version: number;
  /** 案を出した時点の対象の名前（社員は名前と @ID） */
  name: string;
  changes: EditChange[];
  /** 変える値（各編集の入力の形。変える項目だけ） */
  patch: Record<string, unknown>;
  /** 社員の見た目を変えるときの変更前と変更後、役職（絵の背景色） */
  look?: { before: Appearance; after: Appearance; position: Position };
}

/** 権限に関わる設定の変更（要件「相談役が行える操作」(1)(3) と、MCP の会社全体での許可。M28） */
export type RightsOp =
  | (OpReach & {
      kind: "edit_rules";
      scope: "employee" | "project";
      id: string;
      name: string;
      /** 案を出した時点の許可ルールの版 */
      version: string;
      changes: EditChange[];
      /** 変えないルールのうち、「確認」と「禁止」のもの（例：「npx cf deploy *」は「確認」のまま） */
      keeps: string[];
      /** 変えたあとの一覧の全部 */
      patch: { rules: PermissionRule[]; mcp: McpRule[] };
    })
  | (OpReach & {
      kind: "edit_project_settings";
      id: string;
      name: string;
      changes: EditChange[];
      patch: ProjectRights;
      /** 案を出した時点の値。実行するときに変わっていれば、何も実行しない */
      base: ProjectRights;
    })
  | (OpReach & { kind: "allow_mcp"; name: string; changes: EditChange[] });

export interface ProjectRights {
  permissionMode?: PermissionMode | "";
  fence?: Fence | "";
  trials?: StandardTrial[];
}

export type ProposalStatus = "open" | "executed" | "withdrawn";

/** 実行した操作の結果（画面から開けるように識別子を持つ） */
export interface ProposalResult {
  kind: ProposalOp["kind"];
  label: string;
  id: string;
}

export interface Proposal {
  id: string;
  threadId: string | null;
  title: string;
  ops: ProposalOp[];
  /** 範囲を広げる操作を含むため、PCでだけ実行できる */
  pcOnly: boolean;
  status: ProposalStatus;
  results: ProposalResult[];
  version: number;
  createdAt: string;
  decidedAt: string | null;
}

/** スレッドの状態。queued は回答待ち、answering は回答中、waiting はログイン・利用枠・やり直しの待ち、failed は止まった */
export type AdvisorThreadState = "idle" | "queued" | "answering" | "waiting" | "failed";

export interface AdvisorThread {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  openProposals: number;
  state: AdvisorThreadState;
  stateDetail: string;
}

export interface AdvisorMessage {
  id: string;
  threadId: string;
  senderId: string;
  kind: "text" | "proposal" | "system";
  body: string;
  proposalId: string | null;
  createdAt: string;
}

/** GET /api/advisor/threads/:id の応答 */
export interface AdvisorThreadDetail extends AdvisorThread {
  messages: AdvisorMessage[];
  proposals: Proposal[];
}

// ── 利用枠・設定・業務履歴（M3） ─────────────────────────────

/** 利用枠の1つ（5時間ごとの枠、週の枠など） */
export interface UsageWindow {
  name: string;
  /** 画面に出す名前（例：5時間ごとの枠） */
  label: string;
  /** 使用率（0〜100の%）。取得できなければ null */
  percent: number | null;
  resetsAt: string | null;
  /** 上限に達しているか */
  reached: boolean;
}

/** 利用枠待ちの仕事 */
export interface WaitingJob {
  kind: "manager" | "member";
  departmentId: string;
  departmentName: string;
  projectTitle: string;
  employeeId: string;
  employeeName: string;
  /** 何を待っているか（例：ステップ2の作業） */
  what: string;
}

/** GET /api/usage の応答 */
export interface UsageResponse {
  /** Claude Code が出した利用枠の状態。取得できていなければ空 */
  windows: UsageWindow[];
  /** 最後に取得した時刻 */
  fetchedAt: string | null;
  /** 上限に達して新しい作業を止めているとき、再開を試す時刻 */
  limitedUntil: string | null;
  auth: { mode: AgentMode; method?: string; plan?: string; loggedIn?: boolean };
  /** 利用枠待ちの仕事（上限に達していないときは空） */
  waiting: WaitingJob[];
  /** 今日の利用量（部署・相談役ごと）。料金はAPIで実行した場合の参考値 */
  today: {
    departmentId: string | null;
    name: string;
    runs: number;
    costUsd: number;
    /** うちサブエージェント（UltraCode）が使ったトークン数。記録がなければ省く（Q127） */
    subagentTokens?: number;
  }[];
}

/** 設定の項目（キー → 値。値はすべて文字列で保存する） */
export interface SettingsValues {
  /** 全体で同時に動かす作業の数（部長・メンバーの実行。相談役は含めない） */
  "run.concurrency": string;
  /** 1つのプロジェクトで同時に動かすメンバーの作業の数（既定3。部長は回ごとに1件、社員は1人1件まで） */
  "run.perProject": string;
  /** 一時的な失敗をやり直す回数 */
  "run.retries": string;
  /** 必須項目の不足を差し戻す回数 */
  "run.corrections": string;
  /** 役割に推奨値がないときの管理役（部長）の初期モデル・effort レベル */
  "ai.manager.model": string;
  "ai.manager.effort": string;
  /** 役割に推奨値がないときの実務役（メンバー）の初期モデル・effort レベル */
  "ai.member.model": string;
  "ai.member.effort": string;
  /** 作業中はスリープを防ぐ */
  "power.preventSleep": string;
  /** メニューバー（Windowsはタスクトレイ）に常駐し、ウィンドウを閉じても作業を続ける */
  "app.resident": string;
  "app.updateCheck": string;
  /** 1回の作業（AIを1回動かす）の時間の上限（分） */
  "run.taskMinutes": string;
  /** UltraCode の規模：small 小／medium 中／large 大（WorkflowSize。Q127） */
  "run.workflowSize": string;
  /** 1回のプロジェクトでAIを動かした時間の合計の上限（分）。再開するとそこから数え直す */
  "run.totalMinutes": string;
  /** 計画書の確認で、部長が勧めるステップにはじめから承認の印を付ける（要件 Q060、v0.128） */
  "run.approvalHint": string;
  /** 中断したときの実行中の作業：finish 結果を受け取ってから止める／now すぐに止める */
  "run.onPause": string;
  /** 起動したときの再開：auto 自動で続ける／hold 中断して待つ */
  "run.resumeOnStart": string;
  /** 利用枠の画面に参考の料金を出す */
  "run.showCost": string;
  /** オフィスの名前の札：always 常に表示／hover マウスを当てたとき */
  "office.names": string;
  /** 名前の札を出していないとき、対応待ち・停止中を吹き出しで示す */
  "office.bubbles": string;
  /** 社員を動かす（OSで動きを減らす設定をしていれば、これによらず止める） */
  "office.motion": string;
  /** 部署の札：status 進み具合を添える／name 部署名だけ */
  "office.plate": string;
  /** 最初に開くエリア：all オフィス全体／部署の id */
  "office.start": string;
  /** プロジェクト一覧の既定の絞り込み：all／draft／active／done */
  "office.listFilter": string;
  /** 専用フォルダの範囲（JSON の配列。空なら制限しない） */
  "access.folders": string;
  /** アプリ全体で実行できる操作（web・command・browser・ios・ultracode・github をカンマ区切り）。部署・社員・プロジェクトの権限の上限 */
  "access.capabilities": string;
  /** 外部への送信：all 権限に従う／read 読み取りのみ（書く・送る操作を止める）／none すべて止める */
  "access.external": string;
  /** 権限モードの会社全体の既定：ask は Manual（毎回CEOに聞く）／auto は auto モードの分類器（Q123） */
  "access.permissionMode": string;
  /** auto モードの拒否ルール：auto モードの分類器で分類器に必ず止めさせること（1行に1つ。Q123） */
  "access.policy": string;
  /** サンドボックスの会社全体の既定：standard サンドボックス「強化」／wide サンドボックス「標準」（サンドボックスなしはプロジェクトごとにだけ選ぶ。Q124） */
  "access.fence": string;
  /** 社員に使わせてよいスキル・プラグイン・MCP（JSON の配列。Q125） */
  "access.claudeTools": string;
  "access.claudeToolsOff": string;
  /** 業務履歴の保存期間（日）。0 なら消さない */
  "data.historyDays": string;
  /** APIキーなどの決まった形の値も伏せる */
  "data.maskPatterns": string;
  /** スマホからの操作の有効・無効（"1"・"0"。PCでだけ変える） */
  "mobile.enabled": string;
  /** 承認・決裁の通知方法：push（スマホのプッシュ通知とアプリ内）・app（アプリ内だけ） */
  "notify.method": string;
  /** 通知を控える時間帯（HH:MM。両方空なら控えない） */
  "notify.quietStart": string;
  "notify.quietEnd": string;
  /** 時間帯の判定に使うタイムゾーン（空ならPCのタイムゾーン） */
  "notify.timeZone": string;
}

/** UltraCode の規模（設定 › 実行。Claude Code の workflowSizeGuideline に渡す。Q127） */
export type WorkflowSize = "small" | "medium" | "large";
export const WORKFLOW_SIZES: readonly WorkflowSize[] = ["small", "medium", "large"];
/** UltraCode の規模ごとの、1つのワークフローで同時に動くサブエージェントの数（CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS） */
export const WORKFLOW_MAX_CONCURRENT: Record<WorkflowSize, number> = { small: 4, medium: 8, large: 16 };

export interface SettingsChange {
  version: number;
  key: keyof SettingsValues;
  value: string;
  previous: string | null;
  changedAt: string;
  actorName: string | null;
  device: string | null;
}

/** GET /api/settings の応答 */
export interface SettingsResponse {
  /** 設定の版。保存のたびに1つ上がり、実行記録に残す */
  version: number;
  values: SettingsValues;
  history: SettingsChange[];
}

/** POST /api/settings の入力 */
export interface SettingsInput {
  values: Partial<SettingsValues>;
  version: number;
}

/** 業務履歴の種類 */
export type HistoryCategory =
  | "instruction"
  | "report"
  | "run"
  | "approval"
  | "document"
  | "project"
  | "settings"
  | "personnel"
  | "data"
  | "operation";

export interface HistoryItem {
  id: number;
  at: string;
  kind: string;
  category: HistoryCategory;
  summary: string;
  actorId: string | null;
  actorName: string | null;
  departmentId: string | null;
  departmentName: string | null;
  projectId: string | null;
  projectTitle: string | null;
  device: string | null;
}

/** GET /api/history/:id の応答。要約から開く詳細 */
export interface HistoryDetail {
  id: number;
  /** 全文（指示文・報告・AIの出力・失敗の理由・道具に渡した内容など）。要約そのものは含めない */
  texts: { label: string; text: string }[];
  /** AIの実行の記録のとき：使った接続先・モデル・設定の版など */
  run?: {
    connector: string;
    model: string | null;
    effort: string | null;
    settingsVersion: number;
    roleSkillVersion: number | null;
    personalSkillVersion: number | null;
    capabilities: string[];
    status: "running" | "completed" | "failed" | "aborted";
    costUsd: number | null;
    /** サブエージェント（UltraCode のワークフロー）が使ったトークン数。記録がなければ省く（Q127） */
    subagentTokens?: number;
    startedAt: string;
    endedAt: string | null;
  };
  /** 作業（メンバーへの依頼）にひも付く記録のとき */
  task?: { step: string; assignee: string | null; status: string };
  /** 関係する資料室の資料 */
  documents: { id: string; title: string; version: number }[];
}

/** GET /api/history の応答 */
export interface HistoryResponse {
  items: HistoryItem[];
  /** さらに古い履歴があるか（before に最後の id を渡して続きを読む） */
  hasMore: boolean;
}

/** 状態の変化の知らせ。画面は受け取ったら必要なものを読み直す */
export interface ChangeEvent {
  topic:
    | "org"
    | "projects"
    | "messages"
    | "inbox"
    | "runs"
    | "usage"
    | "settings"
    | "advisor"
    | "library"
    | "data"
    | "drafts"
    | "devices"
    | "update"
    | "tryout";
  departmentId?: string;
  projectId?: string;
}

/** 状態の版が古いときの応答（409） */
export interface StaleResponse {
  error: string;
  stale: true;
}
export * from "./schedule.ts";

// データ管理（バックアップと復元。要件定義書 Q021・Q034）

export type BackupReason = "update" | "daily" | "manual" | "restore";

export interface BackupInfo {
  id: string;
  createdAt: string;
  reason: BackupReason;
  appVersion: string;
  /** 保存データの版 */
  schemaVersion: number;
  claudeCodeVersion: string | null;
  settingsVersion: number;
  counts: { projects: number; documents: number; files: number; bytes: number };
  /** バックアップに含めない専用フォルダ（復元の後に確かめる） */
  folders: { projectId: string; title: string; path: string }[];
}

export interface BackupsResponse {
  /** データの保存場所 */
  dataDir: string;
  backups: BackupInfo[];
  /** 自動で作ったものを残す数 */
  keepAutomatic: number;
  /** このアプリが開ける保存データの版 */
  schemaVersion: number;
}

/** 復元の結果（復元した版・結果・つなぎ直しが要るもの） */
export interface RestoreReport {
  backup: BackupInfo;
  /** 復元の直前に作ったバックアップ */
  before: BackupInfo;
  /** 復元して移行したあとの保存データの版 */
  schemaVersion: number;
  folders: { projectId: string; title: string; path: string; exists: boolean }[];
  /** Claude Code のログイン（確かめられた場合） */
  login?: { ok: boolean; detail: string };
  /** 結果を残した相談役のスレッド */
  threadId?: string;
}

/** 登録した機密値（値そのものは保存しない。前後2文字と長さだけを示す） */
export interface SecretItem {
  id: string;
  name: string;
  /** 例：sk…9f（40文字） */
  hint: string;
  createdAt: string;
}

/** 作成の下書き（Q106）の種類 */
export type FormDraftKind = "project" | "department" | "hire";

/** 作成の下書き。data は作成画面の入力欄の値（画面ごとの形） */
export interface FormDraft<T = Record<string, unknown>> {
  id: string;
  kind: FormDraftKind;
  /** 一覧に出す名前（プロジェクト名・部署名・社員の名前。未入力なら空） */
  title: string;
  data: T;
  version: number;
  createdAt: string;
  updatedAt: string;
}

/** 下書きの保存。新しく作るときは version を付けず、上書きするときは読み込んだ版を付ける */
export interface FormDraftInput {
  kind: FormDraftKind;
  title: string;
  data: Record<string, unknown>;
  version?: number;
}

/** スマホの端末の状態（waiting：QRコードを表示中、pending：PCの許可待ち、active：登録済み、revoked：解除） */
export type DeviceStatus = "waiting" | "pending" | "active" | "revoked";

/** 端末の種類。登録したときの画面の短い辺が744pt以上ならタブレット（要件「スマホ・タブレットからの操作」） */
export type DeviceKind = "phone" | "tablet";

/** 端末の種類の表記（業務履歴の「タブレット（iPad）」など） */
export const DEVICE_KIND_LABEL: Record<DeviceKind, string> = { phone: "スマホ", tablet: "タブレット" };

/** 設定 › モバイル の端末 */
export interface Device {
  id: string;
  name: string;
  kind: DeviceKind;
  status: DeviceStatus;
  /** 本人確認（パスキー）を登録済み */
  hasPasskey: boolean;
  /** 通知の受け先を登録しているか */
  hasPush: boolean;
  version: number;
  createdAt: string;
  approvedAt: string | null;
  lastSeenAt: string | null;
  revokedAt: string | null;
}

/** PCに出す登録用のQRコード。code は表示したときだけ返す（保存はハッシュだけ） */
export interface DevicePairing {
  device: Device;
  code: string;
  expiresAt: string;
  /** QRコードにする URL（https://<PC名>.<tailnet>.ts.net/#pair=<code>） */
  url: string;
}

/** スマホからの接続の準備の状態（Tailscale と、その中継） */
export interface MobileStatus {
  /** missing：入っていない、stopped：止まっている・ログインしていない、running：使える */
  tailscale: "missing" | "stopped" | "running";
  /** このPCの tailnet の名前（例 macbook-air.tail1234.ts.net） */
  host: string | null;
  /** HTTPS 証明書が使えるか（Tailscale の管理画面で有効にする） */
  https: boolean;
  /** tailscale serve の中継先がこの実行サービスになっているか */
  served: boolean;
  /** スマホで開く URL */
  url: string | null;
  /** 443 をほかの中継先が使っている */
  otherProxy?: string;
  /** 準備できなかった理由 */
  problem?: string;
}
