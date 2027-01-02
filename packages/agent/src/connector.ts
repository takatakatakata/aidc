import type { AgentMode, AgentStatus } from "@aidc/shared";
import type { FoundPlugin } from "./claude-tools.ts";
import type { AgentEvent } from "./events.ts";
import type { ToolInstaller } from "./tool-installer.ts";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface AgentRunRequest {
  /** 社員への指示 */
  prompt: string;
  /** 作業フォルダ。AIはこの中だけで作業する */
  cwd: string;
  /** 使うモデル（例：sonnet、opus） */
  model?: string;
  /** 推論の強さ */
  effort?: Effort;
  /** 使える道具。省略すると読み書きだけ（Bash は渡さない。T2） */
  tools?: string[];
  /** 確認なしで使ってよい道具（例：AIDCのMCP の道具） */
  allowedTools?: string[];
  /** 続きから再開するときのセッション */
  sessionId?: string;
  /** 新しく始めるときに付けるセッションのID（UUID）。記録と再開のために AIDC 側で決める */
  newSessionId?: string;
  /** 役割・スキルなど、社員ごとの指示文（Claude Code の既定の指示文に足す） */
  appendSystemPrompt?: string;
  /** AIDC の MCP サーバーの設定（JSON の文字列） */
  mcpConfig?: string;
  /** 許可の確認を答える道具（例：mcp__aidc__approve）。省略すると確認が要る操作は自動で拒否する */
  permissionPromptTool?: string;
  /** Bash を渡すときに、OS の sandboxで書き込み先と通信先を制限する（T2） */
  sandbox?: boolean;
  /**
   * 許可の扱い。acceptEdits にすると作業フォルダの中の編集は確認なしで行える。
   * auto は Claude Code の分類器が操作を1つずつ判断する（auto モードの分類器。Q123）
   */
  permissionMode?: "default" | "acceptEdits" | "auto";
  /** auto モードの分類器で分類器に必ず止めさせる決まり（auto モードの拒否ルール。Claude Code の既定の決まりに足す。Q123） */
  autoModeRules?: string[];
  /**
   * サンドボックスの外で実行する指定を許し、必ず確認に回す（Q123）。sandbox のときだけ効く。
   * フックで確認に回すため、auto モードの分類器でも分類器は通せない（技術検証 M18 t1 A5・A6）
   */
  askUnsandboxed?: boolean;
  /** そのコマンドだけ許可するドメインの追加（allowed_domains）も確認に回す（既定）。すべての通信先に通信できるサンドボックスでは false（Q124） */
  askDomains?: boolean;
  /**
   * 許可ルール（Claude Code の permissions。例：Bash(git push *)）。禁止・確認・許可の順に強く、
   * 確認と禁止はフックの許可よりも強い（Q135。技術検証 M27 t1）
   */
  permissionRules?: { allow: string[]; ask: string[]; deny: string[] };
  /** サンドボックスの外で動かすコマンド（sandbox.excludedCommands。Q136）。sandbox のときだけ効く */
  outsideCommands?: string[];
  /** フックのコマンドを待つ時間（秒）。CEOの返事をフックの中で待つため長くする */
  hookTimeout?: number;
  /** CEOのスキル・プラグイン・MCP のうち、この社員に渡すもの（Q125）。省略すると何も渡さない */
  claudeTools?: ClaudeToolsRequest;
  /** 道具を使う前に呼ぶフックのコマンド（AIDC に問い合わせ、許可・拒否を返す。Q123） */
  hookCommand?: string;
  /**
   * 書き込み先（絶対パスのファイルかフォルダ。M13 段階C）。渡すと、ファイルの道具（Write・Edit など）は
   * この場所の中だけを確認なしで書け、外は自動で断られる（permissionMode は default にする）
   */
  writeArea?: string[];
  /** sandbox の中の Bash に、作業フォルダのほかに書かせる場所（絶対パス。サンドボックス「標準」。Q124）。denyWrite が優先する */
  allowWrite?: string[];
  /** sandbox の中の Bash に書かせない場所（絶対パス）。書き込み先の外にあるものを並べる */
  denyWrite?: string[];
  /**
   * 読ませない場所（絶対パス）。sandbox の中の Bash には読ませず、allowRead に挙げた場所だけ読み直せる。
   * ファイルの道具（Read・Grep・Glob）には denyReadFiles に挙げた場所だけを読ませない（作業フォルダを含む場所を挙げると作業できないため）
   */
  denyRead?: string[];
  allowRead?: string[];
  denyReadFiles?: string[];
  /**
   * sandbox の中のコマンドの通信先（Q117）。allowedDomains に挙げたドメインにだけ通信でき、
   * allowLocalBinding ならこの Mac の中で待ち受けられる（127.0.0.1 の他のサーバーにもつながる）
   */
  network?: { allowedDomains: string[]; allowLocalBinding?: boolean };
  /**
   * UltraCode（Workflow の道具でサブエージェントを並列・段階的に動かす。Q127）を使わせる。渡すと Workflow の道具を
   * 確認なしで使わせ、UltraCode を有効にする。sizeGuideline は規模の目安（強制ではない）、maxConcurrentAgents は
   * 1つのワークフローで同時に動くサブエージェントの数（技術検証 UltraCode t1）
   */
  workflow?: { sizeGuideline: "small" | "medium" | "large"; maxConcurrentAgents: number };
  /** Claude Code に足す環境変数（git の commit の作者など。ログイン情報は渡さない） */
  env?: Record<string, string | undefined>;
  /**
   * 試験用の応答を再生するときに、AIが呼んだ AIDC の道具（mcp__aidc__*）を実際の処理に通す。
   * 実際の Claude Code では道具は MCP で呼ばれるため使わない。
   */
  toolHandler?: (name: string, input: Record<string, unknown>) => Promise<{ text: string; isError?: boolean }>;
  /** 出力（stream-json）をそのまま記録するファイル。試験用の応答を作るときに使う */
  recordPath?: string;
  /** 途中経過の文字を細かく受け取る */
  partial?: boolean;
  /** 試験用の応答を再生するときの場面の名前 */
  replayKey?: string;
  signal?: AbortSignal;
}

/** AIへの接続。接続部分をここに集め、差し替えられるようにする（Q010） */
export interface ClaudeToolsRequest {
  /** --plugin-dir で渡すフォルダ（選んだスキルを入れたフォルダと、選んだプラグイン） */
  pluginDirs: string[];
  /** スキルを使わせるか（Skill の道具を渡す） */
  skills: boolean;
  /**
   * CEOの MCP・コネクタと、プラグインの中の MCP を使わせるか。省略すると AIDC の道具だけにする。
   * denied は使わせない MCP の名前（Claude Code の deniedMcpServers。技術検証 M27 t4）。ここに無い新しい MCP がつながったことは、
   * 始まりの知らせ（started の mcpServers）で見分ける
   */
  mcp?: { denied: string[] };
  /** 確認なしで読んでよいスキルのフォルダ（付属のファイルを読むため。M27） */
  readDirs?: string[];
}

export interface AgentConnector {
  readonly mode: AgentMode;
  status(): Promise<AgentStatus>;
  /** CEOが Claude Code に足した MCP とコネクタの名前（Q125）。分からなければ undefined */
  listMcp?(): Promise<{ name: string; url?: string }[] | undefined>;
  /** CEOが Claude Code に入れたプラグイン（Q125）。分からなければ undefined */
  listPlugins?(): Promise<FoundPlugin[] | undefined>;
  /** スキル・プラグイン・MCP を入れる・外す（Q139） */
  readonly installer?: ToolInstaller;
  run(request: AgentRunRequest): AsyncIterable<AgentEvent>;
  /**
   * AIDCが落ちたあとに残った実行（プロセスのグループ）を止める。再起動時の復旧で使う（T3）。
   * 実行のものと確かめられたときだけ止め、止めたら true を返す
   */
  stopLeftover?(pid: number): boolean;
}
