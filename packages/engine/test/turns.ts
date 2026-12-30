import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AgentConnector, AgentEvent, AgentRunRequest, FinishReason } from "@aidc/agent";

// 試験用の接続先。社員ごとの回（@ID-01 など）に、呼ぶ道具と終わり方を決めておく。

export type Action = { tool: string; input: Record<string, unknown> } | { write: string; content: string };
export type Turn = {
  actions?: Action[];
  /** 道具を呼んだあと、終わらずに止まる（AIDCが強制終了した場面） */
  hang?: boolean;
  /** 道具を呼んだあと、中断の合図が来るまで待つ */
  untilAbort?: boolean;
  /** 道具を呼んだあと、これが解決するまで待ってから終える */
  gate?: Promise<void>;
  /** 道具を呼ぶ前に、これが解決するまで待つ（作業中の状態を保つ） */
  hold?: Promise<void>;
  fail?: FinishReason;
  /** 実行中に届く利用枠の状態 */
  limit?: Extract<AgentEvent, { kind: "limit" }>;
  /** 最後の返答のあとも、裏で動かしたコマンドを待って終わらない（実際の Claude Code と同じ）。読むのをやめると終わる */
  linger?: boolean;
  /** 作業フォルダで、ローカルサーバー（本物の node）を裏で立てたままにする */
  server?: boolean;
  /** 実行のプロセス自身が、作業フォルダで待ち受ける（Claude Code が sandbox の通信の中継を立てるのと同じ。本物の node） */
  proxy?: boolean;
  /** 最後の返答 */
  result?: string;
  /** 終わりに知らせる料金（Claude Code と同じく、続けた会話では会話の通算） */
  costUsd?: number;
  /**
   * UltraCode のワークフロー（Q127）。道具を呼んだあと、Workflow を呼んで裏のタスクを始め、起動した回の result を出し、
   * 完了の知らせ（done が false なら出さずに終わる）のあとに最後の result を出す。input を書くと、Workflow の入力をそれにする
   * （保存したファイルや名前での起動）
   */
  workflow?: { script: string; input?: Record<string, unknown>; tokens?: number; done?: boolean };
};

export class TurnConnector implements AgentConnector {
  readonly mode = "replay" as const;
  readonly requests: AgentRunRequest[] = [];
  readonly results: Record<string, string[]> = {};
  readonly stopped: number[] = [];
  /** AIDC の道具の返事を待つ時間（接続の設定は実行が終わると消えるため、始まりに控える） */
  toolTimeout?: number;
  /** 終わった回（@ID-01 など。実行管理が結果を受け取り終えたところ） */
  readonly ended = new Set<string>();
  /** 立てたサーバー（@ID-01 など） */
  readonly servers: Record<string, ChildProcess> = {};
  /** 待っている実行が道具を呼び終えたら解決する */
  readonly hung: Promise<void>;
  private onHung?: () => void;
  constructor(private readonly turns: Record<string, Turn>) {
    this.hung = new Promise((r) => {
      this.onHung = r;
    });
  }
  async status() {
    return { mode: this.mode, available: true, detail: "台本" };
  }
  stopLeftover(pid: number) {
    this.stopped.push(pid);
    return true;
  }
  async *run(req: AgentRunRequest): AsyncIterable<AgentEvent> {
    const key = (req.replayKey ?? "").split("/")[1] ?? "";
    try {
      yield* this.play(req, key);
    } finally {
      this.ended.add(key);
    }
  }

  private async *play(req: AgentRunRequest, key: string): AsyncIterable<AgentEvent> {
    this.requests.push(req);
    if (req.mcpConfig) this.toolTimeout = JSON.parse(readFileSync(req.mcpConfig, "utf8")).mcpServers.aidc.timeout;
    const turn = this.turns[key];
    if (!turn) throw new Error(`台本がありません: ${key}`);
    if (turn.limit) yield turn.limit;
    if (turn.fail) {
      yield {
        kind: "finished",
        ok: false,
        reason: turn.fail,
        error: turn.fail === "error" ? "一時的な障害" : turn.fail === "limit" ? "利用枠の上限" : "未ログイン",
      };
      return;
    }
    const code = `require("node:http").createServer().listen(0, "127.0.0.1", () => console.log("ok"))`;
    if (turn.proxy) {
      const child = spawn(process.execPath, ["-e", code], { cwd: req.cwd });
      this.servers[key] = child;
      const ready = once(child.stdout, "data");
      yield { kind: "process", pid: child.pid as number };
      await ready;
      // 終わったら自分で片付ける（中継は Claude Code と一緒に終わる）
      req.signal?.addEventListener("abort", () => child.kill("SIGKILL"), { once: true });
    } else if (turn.server) {
      const child = spawn("/bin/sh", ["-c", `"${process.execPath}" -e '${code}' & wait`], { cwd: req.cwd });
      this.servers[key] = child;
      const ready = once(child.stdout, "data");
      yield { kind: "process", pid: child.pid as number };
      // 見張り（1秒ごと）が、立ったサーバーを見つけるまで待つ
      await ready;
      await new Promise((r) => setTimeout(r, 2_500));
    } else yield { kind: "process", pid: 424242 };
    yield { kind: "started", sessionId: req.sessionId ?? req.newSessionId };
    if (turn.hold) await turn.hold;
    const out: string[] = [];
    this.results[key] = out;
    // 書いてよい場所の外への書き込みは、実際の Claude Code と同じく断り、終わりの知らせに残す（M13 段階C）
    const denied: { tool: string; target: string }[] = [];
    for (const a of turn.actions ?? []) {
      if ("write" in a) {
        const target = join(req.cwd, a.write);
        const area = req.writeArea ?? [];
        if (area.length && !area.some((p) => target === p || target.startsWith(`${p}/`))) {
          denied.push({ tool: "Write", target });
          out.push(`NG Write: ${a.write}`);
          continue;
        }
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, a.content);
        continue;
      }
      const res = await req.toolHandler?.(a.tool, a.input);
      out.push(`${res?.isError ? "NG" : "OK"} ${a.tool}: ${res?.text}`);
    }
    if (turn.hang) {
      this.onHung?.();
      await new Promise(() => {});
    }
    if (turn.untilAbort) {
      this.onHung?.();
      await new Promise<void>((r) => {
        if (req.signal?.aborted) r();
        req.signal?.addEventListener("abort", () => r(), { once: true });
      });
      yield { kind: "finished", ok: false, reason: "aborted", error: "中断しました" };
      return;
    }
    if (turn.gate) {
      this.onHung?.();
      await turn.gate;
    }
    if (turn.workflow) {
      yield {
        kind: "tool",
        id: "toolu_wf",
        name: "Workflow",
        input: turn.workflow.input ?? { script: turn.workflow.script },
      };
      yield { kind: "background", taskId: "wf1", state: "started", description: "ワークフロー" };
      yield {
        kind: "finished",
        ok: true,
        result: "ワークフローを起動しました",
        ...(turn.costUsd !== undefined && { costUsd: turn.costUsd }),
      };
      yield { kind: "background", taskId: "wf1", state: "progress", tokens: 10 };
      if (turn.workflow.done === false) return;
      yield {
        kind: "background",
        taskId: "wf1",
        state: "done",
        status: "completed",
        ...(turn.workflow.tokens !== undefined && { tokens: turn.workflow.tokens }),
      };
    }
    yield {
      kind: "finished",
      ok: true,
      result: turn.result ?? "対応しました",
      ...(turn.costUsd !== undefined && { costUsd: turn.costUsd }),
      ...(denied.length && { denied }),
    };
    if (turn.linger) {
      this.onHung?.();
      await new Promise<void>((r) => req.signal?.addEventListener("abort", () => r(), { once: true }));
    }
  }
}
