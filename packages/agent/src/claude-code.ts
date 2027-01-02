import { execFile, spawn, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import type { AgentStatus } from "@aidc/shared";
import { findPlugins, parseMcpList, parsePluginList } from "./claude-tools.ts";
import type { AgentConnector, AgentRunRequest } from "./connector.ts";
import { type AgentEvent, createLineParser, NOT_LOGGED_IN_MESSAGE, toEvents } from "./events.ts";
import { locateClaude } from "./locate.ts";
import { ClaudeToolInstaller } from "./tool-installer.ts";

/** 道具を指定しないときに渡すもの。Bash は渡さない（作業フォルダの外に書けてしまうため。T2） */
export const DEFAULT_TOOLS = ["Read", "Write", "Edit", "Glob", "Grep"];

/**
 * サンドボックスの外で実行する指定（dangerouslyDisableSandbox）と、そのコマンドだけ許可するドメインの追加（allowed_domains）を、
 * 権限モードによらず確認に回すフック（Q123。足す指定は auto モードの分類器が通してしまう。M18 段階Aの終わりの確認）
 */
/** サンドボックスの外で実行する指定（と、許可するドメインの追加）を見分ける grep の式 */
const widenPattern = (domains: boolean) =>
  `"dangerouslyDisableSandbox"[[:space:]]*:[[:space:]]*true${domains ? `|"allowed_domains"[[:space:]]*:[[:space:]]*\\[[[:space:]]*"` : ""}`;
const decision = (permissionDecision: "ask" | "deny", reason: string) =>
  JSON.stringify({
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision, permissionDecisionReason: reason },
  });

export const askHook = (domains: boolean) =>
  `/usr/bin/grep -Eq '${widenPattern(domains)}' && printf '%s' '${decision("ask", "サンドボックスの外での実行と、許可するドメインの追加はCEOの確認が要ります")}'; exit 0`;

/**
 * AIDC に問い合わせるフックに、問い合わせが失敗したときの守りを足す。AIDC が答えを返さなかったとき、サンドボックスの外で実行する指定
 * （と許可するドメインの追加）は断る（AIDC がCEOに確認できないまま、分類器に任せないため。Q123）
 */
export const guardedHook = (command: string, domains: boolean) =>
  `in=$(cat); out=$(printf '%s' "$in" | { ${command}; }); case "$out" in *hookSpecificOutput*) printf '%s' "$out";; *) printf '%s' "$in" | /usr/bin/grep -Eq '${widenPattern(domains)}' && printf '%s' '${decision("deny", "AIDC に確認できなかったため、サンドボックスの外での実行と許可するドメインの追加は行えません。サンドボックスの中で進めるか、報告してください")}';; esac; exit 0`;
export const ASK_UNSANDBOXED_HOOK = askHook(true);

/** AIDC に問い合わせるフックを掛ける道具 */
export const HOOK_TOOLS = "Bash|Write|Edit|MultiEdit|NotebookEdit|WebFetch|Read|Glob|Grep";

/** CEOの MCP を渡すときに、フックを掛け足す道具（「今後も許可」した操作を通す。AIDC の道具は除く。技術検証 M27 t4） */
export const MCP_HOOK_TOOLS = "|mcp__(?!aidc__).*";

/** UltraCode で渡す道具（Q127） */
export const WORKFLOW_TOOL = "Workflow";

/**
 * UltraCode のときにフックを掛け足す道具。ワークフローのサブエージェントが AIDC の道具（報告・依頼など）を呼んだら
 * AIDC がフックで断る（サブエージェントは親の MCP の道具を引き継ぐため。Q127）
 */
export const WORKFLOW_HOOK_TOOLS = "|mcp__aidc__.*";

/**
 * Claude Code に足す環境変数を組み立てる。UltraCode のときは、1つのワークフローで同時に動くサブエージェントの数を抑える
 * （既定は min(16, CPU数−2)。技術検証 UltraCode t1）。MCP を渡すときは、つながるのを待ってから始めさせる（公式の変数。最長5秒。
 * 待たないと、遅れてつながるコネクタの名前が始まりの知らせに出ない。技術検証 M27 t4）。足すものがなければ undefined（親の環境をそのまま使う）
 */
export function buildEnv(request: AgentRunRequest): Record<string, string | undefined> | undefined {
  const mcp = request.claudeTools?.mcp;
  if (!request.workflow && !mcp) return request.env;
  return {
    ...request.env,
    ...(mcp && { MCP_CONNECTION_NONBLOCKING: "0" }),
    ...(request.workflow && {
      CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS: String(request.workflow.maxConcurrentAgents),
    }),
  };
}

/** 中断の合図（SIGINT）から、残ったものをまとめて止めるまでの待ち時間 */
const ABORT_GRACE_MS = 5_000;

/**
 * claude -p に渡す引数を組み立てる。指示文は引数ではなく標準入力で渡す
 * （--tools などの複数の値をとる指定に、指示文が値として読まれてしまうため。T1）。
 */
export function buildArgs(request: AgentRunRequest): string[] {
  const args = ["-p", "--output-format", "stream-json", "--verbose"];
  // 利用者自身の設定・スキル・MCP サーバーを社員に混ぜない（T1）。CEOが社員に使わせると決めた道具だけを足す（Q125。t4）
  const cc = request.claudeTools;
  args.push("--setting-sources", "");
  // スキルを渡さないときは、スキルとコマンドをすべて消す（渡すときは組み込みのスキルだけを設定で消す）
  if (!cc?.skills) args.push("--disable-slash-commands");
  // MCP を渡さないときは、AIDC の道具だけにする（プラグインの中の MCP も読まれない）。渡すときは、使わせないものを名前で止める。
  // 使ってよいものを挙げる形（allowedMcpServers）は、URL を1つ挙げると AIDC の道具が止まるため使わない（技術検証 M27 t4）
  if (!cc?.mcp) args.push("--strict-mcp-config");
  for (const dir of cc?.pluginDirs ?? []) args.push("--plugin-dir", dir);
  if (request.partial) args.push("--include-partial-messages");
  if (request.model) args.push("--model", request.model);
  if (request.effort) args.push("--effort", request.effort);
  const tools = request.tools ?? DEFAULT_TOOLS;
  // UltraCode：Workflow は --tools に入れたときだけ使える（技術検証 UltraCode t1）。Agent は足さない（メンバーへの依頼は AIDC が起動する）
  const workflow = request.workflow && !tools.includes(WORKFLOW_TOOL) ? [WORKFLOW_TOOL] : [];
  args.push("--tools", [...tools, ...(cc?.skills && !tools.includes("Skill") ? ["Skill"] : []), ...workflow].join(","));
  // 書き込み先（M13 段階C）：場所の中への書き込みだけを許可の決まりで許し、外は確認なしで断る（技術検証 c-area）。
  // 決まりは絶対パス（// で始める）で書く。相対で書くと、どの階層の同じ名前にも当たるため
  const area = (request.writeArea ?? []).flatMap((p) => {
    const abs = `/${p.replace(/\/+$/, "")}`;
    return [`Edit(${abs})`, `Edit(${abs}/**)`];
  });
  // sandbox の中のコマンドは、確認なしで通す設定（autoAllowBashIfSandboxed）だけでは、変数・波かっこ・ヒアドキュメント・
  // 複数の操作をつないだものなどが「承認が要る」と断られる。Bash をまとめて許し、守りは sandbox に任せる。外への書き込み・
  // 合言葉の読み取り・置き場以外への通信・sandbox を外す指定は止まるまま（技術検証 M15 t5）
  const allowed = [
    ...(request.allowedTools ?? []),
    ...(request.sandbox ? ["Bash"] : []),
    ...area,
    ...(cc?.skills ? ["Skill"] : []),
    // ワークフローの起動は、権限を付けたことを承認とみなして確認なしで許す（Q127。起動したことは操作の記録に残す）
    ...(request.workflow && !request.allowedTools?.includes(WORKFLOW_TOOL) ? [WORKFLOW_TOOL] : []),
  ];
  if (allowed.length) args.push("--allowedTools", allowed.join(","));
  // ファイルの道具に読ませない場所（AIDC の合言葉や保存データ。M15）
  const denied = (request.denyReadFiles ?? []).flatMap((p) => {
    const abs = `/${p.replace(/\/+$/, "")}`;
    return [`Read(${abs})`, `Read(${abs}/**)`];
  });
  if (denied.length) args.push("--disallowedTools", denied.join(","));
  if (request.sessionId) args.push("--resume", request.sessionId);
  else if (request.newSessionId) args.push("--session-id", request.newSessionId);
  if (request.appendSystemPrompt) args.push("--append-system-prompt", request.appendSystemPrompt);
  if (request.mcpConfig) args.push("--mcp-config", request.mcpConfig);
  // 書き込み先があるときは、acceptEdits（作業フォルダの中をすべて許す）にしない。auto モードの分類器は、書き込み先の外を
  // フックで断るので、そのまま使う（Q123）
  const mode =
    request.permissionMode === "auto" ? "auto" : request.writeArea?.length ? "default" : request.permissionMode;
  if (mode && mode !== "default") args.push("--permission-mode", mode);
  if (request.permissionPromptTool) args.push("--permission-prompt-tool", request.permissionPromptTool);
  else args.push("--permission-prompts", "none");
  // 自動メモリは使わない（社員の作業ごとに、CEOの Claude Code の設定の下にフォルダができるため。t4）
  const settings: Record<string, unknown> = { autoMemoryEnabled: false };
  if (cc?.skills)
    Object.assign(settings, {
      disableBundledSkills: true,
      // 組み込みのプラグインが持つスキルも消す（t4 で残ったもの）
      skillOverrides: { design: "off", doctor: "off", "plugin-authoring": "off" },
    });
  // UltraCode を常に有効にする。--effort ultracode は effort を変えるため使わない。Pro では Workflows が既定で off のため
  // enableWorkflows も入れる（技術検証 UltraCode t1）
  if (request.workflow)
    Object.assign(settings, {
      ultracode: true,
      enableWorkflows: true,
      workflowSizeGuideline: request.workflow.sizeGuideline,
    });
  if (cc?.mcp?.denied.length) settings.deniedMcpServers = cc.mcp.denied.map((serverName) => ({ serverName }));
  const hooks: { matcher: string; hooks: { type: "command"; command: string; timeout?: number }[] }[] = [];
  // サンドボックスの外で実行する指定は必ず確認に回す。AIDC に問い合わせるフックが失敗しても効くよう、node を使わずに見分ける（技術検証 M18 t2 H3）
  const unsandboxed = request.sandbox && request.askUnsandboxed && request.permissionPromptTool;
  // すべての通信先に通信できるサンドボックス（「標準」）では、許可するドメインの追加は確認に回さない（Q124）
  const domains = request.askDomains !== false;
  // AIDC に問い合わせるフックがあれば、サンドボックスの外の実行はそこでCEOに確認する（分類器より先に答える。M18 段階Bの終わりの確認）。
  // ないときは grep のフックで確認に回す
  if (request.hookCommand)
    hooks.push({
      matcher: HOOK_TOOLS + (cc?.mcp ? MCP_HOOK_TOOLS : "") + (request.workflow ? WORKFLOW_HOOK_TOOLS : ""),
      hooks: [
        {
          type: "command",
          command: unsandboxed ? guardedHook(request.hookCommand, domains) : request.hookCommand,
          ...(request.hookTimeout && { timeout: request.hookTimeout }),
        },
      ],
    });
  else if (unsandboxed) hooks.push({ matcher: "Bash", hooks: [{ type: "command", command: askHook(domains) }] });
  if (hooks.length) settings.hooks = { PreToolUse: hooks };
  if (mode === "auto" && request.autoModeRules?.length)
    settings.autoMode = { hard_deny: ["$defaults", ...request.autoModeRules] };
  // 外で動かす git が、社員の書いたフックや設定を外で動かさないようにする。コマンドからの書き込みはサンドボックスが既定で
  // 止めるが、ファイルの道具は auto モードで通ることがあるため、標準の拒否ルールで断る（技術検証 M27 t1 hookNarrow・writeAuto）
  const outside = request.sandbox ? (request.outsideCommands ?? []) : [];
  const root = `/${request.cwd.replace(/\/+$/, "")}`;
  const rules = {
    allow: [
      ...(request.permissionRules?.allow ?? []),
      // 社員に渡したスキルの付属のファイルは、読むたびに確認しない（使わせることは CEO が決めてある）。読むことだけを許し、
      // CEO の許可ルールの「禁止」「確認」はこれより優先する（M27 t18）
      ...(cc?.readDirs ?? []).map((d) => `Read(/${d.replace(/\/+$/, "")}/**)`),
    ],
    ask: request.permissionRules?.ask ?? [],
    deny: [
      ...(request.permissionRules?.deny ?? []),
      ...(outside.length ? [`Edit(${root}/**/.git/hooks/**)`, `Edit(${root}/**/.git/config)`] : []),
    ],
  };
  const permissions = Object.fromEntries(Object.entries(rules).filter(([, v]) => v.length));
  if (Object.keys(permissions).length) settings.permissions = permissions;
  if (request.sandbox) {
    const filesystem = {
      // 書き込み先の外を Bash に書かせない（列挙したものだけ。技術検証 c-area）
      // サンドボックス「標準」：ホームフォルダなどにも書ける。書けない場所（denyWrite）が優先する（技術検証 M18 t3 W2）
      ...(request.allowWrite?.length && { allowWrite: request.allowWrite }),
      ...(request.denyWrite?.length && { denyWrite: request.denyWrite }),
      ...(request.denyRead?.length && { denyRead: request.denyRead }),
      ...(request.allowRead?.length && { allowRead: request.allowRead }),
    };
    Object.assign(settings, {
      sandbox: {
        enabled: true,
        autoAllowBashIfSandboxed: true,
        allowUnsandboxedCommands: !!unsandboxed,
        // sandbox を起動できないときは、サンドボックスなしで動かさずに始めない
        failIfUnavailable: true,
        ...(Object.keys(filesystem).length && { filesystem }),
        ...(outside.length && { excludedCommands: outside }),
        // コマンドの通信先（ライブラリの置き場）と、この Mac の中だけの待ち受け（技術検証 M15 t1）
        ...(request.network && {
          network: {
            allowedDomains: request.network.allowedDomains,
            ...(request.network.allowLocalBinding && { allowLocalBinding: true }),
          },
        }),
      },
    });
  }
  args.push("--settings", JSON.stringify(settings));
  return args;
}

export interface AuthInfo {
  loggedIn: boolean;
  /** claude.ai（サブスクリプション）、API キーなど */
  authMethod?: string;
  /** max、pro など */
  plan?: string;
}

/**
 * `claude auth status --json` の出力から、表示に要る項目だけを取り出す。
 * メールアドレスや組織など、それ以外の項目は読まない・残さない（Q067）。
 */
export function parseAuthStatus(json: string): AuthInfo | undefined {
  try {
    const v = JSON.parse(json) as { loggedIn?: unknown; authMethod?: unknown; subscriptionType?: unknown };
    return {
      loggedIn: v.loggedIn === true,
      authMethod: typeof v.authMethod === "string" && v.authMethod !== "none" ? v.authMethod : undefined,
      plan: typeof v.subscriptionType === "string" ? v.subscriptionType : undefined,
    };
  } catch {
    return undefined;
  }
}

/** 状態の表示の文言を決める */
export function describeStatus(version: string, auth: AuthInfo | undefined, apiKeyEnv: boolean): AgentStatus {
  const base = { mode: "claude-code" as const, version };
  if (apiKeyEnv) {
    return {
      ...base,
      available: true,
      loggedIn: auth?.loggedIn,
      apiKey: true,
      detail: "APIキーの環境変数が設定されているため、従量課金で実行されます",
    };
  }
  if (!auth) return { ...base, available: true, detail: "ログインの状態を確認できませんでした" };
  if (!auth.loggedIn) return { ...base, available: false, loggedIn: false, detail: NOT_LOGGED_IN_MESSAGE };
  const plan = auth.plan ? `（${auth.plan}）` : "";
  return {
    ...base,
    available: true,
    loggedIn: true,
    authMethod: auth.authMethod,
    plan: auth.plan,
    detail:
      auth.authMethod === "claude.ai"
        ? `Claude Code のログイン${plan}で実行します`
        : `Claude Code のログインで実行します（${auth.authMethod ?? "種類不明"}）`,
  };
}

const exec = (command: string, args: string[]) =>
  new Promise<{ ok: boolean; stdout: string }>((resolve) => {
    execFile(command, args, { timeout: 10_000 }, (err, stdout) => resolve({ ok: !err, stdout: String(stdout) }));
  });

/** プロセスのグループごと止める（claude が起動したコマンドを残さない。T3） */
function killGroup(pid: number | undefined, signal: NodeJS.Signals) {
  if (!pid) return;
  try {
    process.kill(-pid, signal);
  } catch {
    // すでに終わっている
  }
}

/** pid のプロセスが Claude Code（claude）かを確かめる。番号が別のプロセスに使い回されている場合に止めないため */
export function isClaudeProcess(pid: number) {
  const r = spawnSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" });
  if (r.status !== 0) return false;
  return /(^|[\s/])claude(\s|$)/.test(r.stdout.trim());
}

/**
 * インストール済みの Claude Code を `claude -p` で起動する接続先（Q010・Q067）。
 * - Claude Code は改変・同梱せず、利用者が導入しログインしたものを使う。
 * - ログイン情報（トークン）は読み取らない。--bare はサブスクリプションのログインを使わないため付けない。
 * - 起動の方式は技術検証 T1・T2・T3（開発計画 M1）で確かめた。
 */
export class ClaudeCodeConnector implements AgentConnector {
  readonly mode = "claude-code" as const;
  readonly installer = new ClaudeToolInstaller();
  /** command を省略すると、起動のたびに Claude Code の場所を探す（あとから入れても見つけられる） */
  constructor(private readonly command?: string) {}

  private resolve(): string | undefined {
    return this.command ?? locateClaude();
  }

  async status(): Promise<AgentStatus> {
    const missing = {
      mode: this.mode,
      available: false,
      detail: "Claude Code が見つかりません。導入してログインしてください",
    };
    const command = this.resolve();
    if (!command) return missing;
    const version = await exec(command, ["--version"]);
    if (!version.ok) return missing;
    const auth = await exec(command, ["auth", "status", "--json"]);
    return describeStatus(version.stdout.trim(), parseAuthStatus(auth.stdout), Boolean(process.env.ANTHROPIC_API_KEY));
  }

  /** `claude mcp list` で、CEOが足した MCP とコネクタの名前を調べる（つながるかも確かめるため数秒かかる。Q125） */
  async listMcp() {
    // 試験用のホームフォルダで動かしているときは、CEO の本物の一覧を見ない
    if (process.env.AIDC_CLAUDE_HOME) return undefined;
    const command = this.resolve();
    if (!command) return undefined;
    // 作業フォルダの .mcp.json を拾わないよう、一時フォルダで動かす
    const r = await new Promise<{ ok: boolean; stdout: string }>((resolve) => {
      execFile(command, ["mcp", "list"], { timeout: 60_000, cwd: tmpdir() }, (err, stdout) =>
        resolve({ ok: !err, stdout: String(stdout) }),
      );
    });
    return r.ok ? parseMcpList(r.stdout) : undefined;
  }

  /** `claude plugin list --json` で、CEOが入れたプラグイン（claude.ai から同期したものも）を調べる（1秒ほど。Q125） */
  async listPlugins() {
    if (process.env.AIDC_CLAUDE_HOME) return findPlugins();
    const command = this.resolve();
    if (!command) return undefined;
    const r = await new Promise<{ ok: boolean; stdout: string }>((resolve) => {
      execFile(command, ["plugin", "list", "--json"], { timeout: 20_000, cwd: tmpdir() }, (err, stdout) =>
        resolve({ ok: !err, stdout: String(stdout) }),
      );
    });
    return r.ok ? parsePluginList(r.stdout) : undefined;
  }

  stopLeftover(pid: number) {
    if (!isClaudeProcess(pid)) return false;
    // 会話は止めた時点まで保存されている（M1）。残っていても続きは使えないので、グループごと止める
    killGroup(pid, "SIGKILL");
    return true;
  }

  async *run(request: AgentRunRequest): AsyncIterable<AgentEvent> {
    const command = this.resolve();
    if (!command) {
      yield {
        kind: "finished",
        ok: false,
        reason: "error",
        error: "Claude Code が見つかりません。導入してログインしてください",
      };
      return;
    }
    if (request.signal?.aborted) {
      yield { kind: "finished", ok: false, reason: "aborted", error: "中断しました" };
      return;
    }
    // 新しいプロセスのグループで起動し、止めるときはグループごと止める（T3）
    const env = buildEnv(request);
    const child = spawn(command, buildArgs(request), {
      cwd: request.cwd,
      ...(env && { env: { ...process.env, ...env } }),
      stdio: ["pipe", "pipe", "pipe"],
      detached: true,
    });
    child.stdin.on("error", () => {});
    child.stdin.end(request.prompt);
    if (child.pid) yield { kind: "process", pid: child.pid };

    let killTimer: NodeJS.Timeout | undefined;
    const onAbort = () => {
      // まず SIGINT で止める（会話はそこまで保存され、再開できる）。止まらなければグループごと止める
      child.kill("SIGINT");
      killTimer = setTimeout(() => killGroup(child.pid, "SIGKILL"), ABORT_GRACE_MS);
    };
    request.signal?.addEventListener("abort", onAbort, { once: true });

    const parser = createLineParser();
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (d: string) => {
      stderr += d;
    });
    const exit = new Promise<number | null>((resolve) => {
      child.on("close", resolve);
      child.on("error", () => resolve(null));
    });
    let finished = false;
    if (request.recordPath) mkdirSync(dirname(request.recordPath), { recursive: true });
    try {
      for await (const chunk of child.stdout.setEncoding("utf8")) {
        if (request.recordPath) appendFileSync(request.recordPath, chunk as string);
        for (const m of parser.push(chunk as string)) {
          for (const e of toEvents(m)) {
            if (e.kind === "finished") finished = true;
            yield e;
          }
        }
      }
      for (const m of parser.end()) for (const e of toEvents(m)) yield e;
      const code = await exit;
      if (!finished) {
        yield request.signal?.aborted
          ? { kind: "finished", ok: false, reason: "aborted", error: "中断しました" }
          : {
              kind: "finished",
              ok: false,
              reason: "error",
              error: `Claude Code が終了しました（終了コード ${code ?? "不明"}）${stderr ? `: ${stderr.slice(0, 500)}` : ""}`,
            };
      }
    } finally {
      request.signal?.removeEventListener("abort", onAbort);
      if (killTimer) clearTimeout(killTimer);
      // 途中で読むのをやめた場合や、claude が残したコマンドがある場合も、グループごと片付ける
      killGroup(child.pid, "SIGTERM");
    }
  }
}
