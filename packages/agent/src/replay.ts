import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { AgentStatus } from "@aidc/shared";
import type { AgentConnector, AgentRunRequest } from "./connector.ts";
import { type AgentEvent, createLineParser, toEvents } from "./events.ts";

/** 場面の名前。「場面」か「一連の流れ/社員-回」の形（例：m2-flow/misaki-01） */
const KEY = /^[a-z0-9-]+(\/[a-z0-9-]+)?$/;

/**
 * 記録済みの応答を再生する試験用の接続先。
 * 場面ごとに Claude Code の stream-json 出力（1行1メッセージ）を <dir>/<場面>.jsonl に置く。
 * 実際のAIを使わずに、完了・承認待ち・失敗・中断などを同じ条件で再現する（要件定義書「試験用の応答」）。
 *
 * AIが呼んだ AIDC の道具（mcp__aidc__*）は request.toolHandler で実際の処理に通し、
 * ファイルの書き込み（Write）は作業フォルダの中に再現する。これで一連の流れを実際の状態で確かめられる。
 */
export class ReplayConnector implements AgentConnector {
  readonly mode = "replay" as const;
  /**
   * 記録したときの写しの作業場所の名前（.aidc/work/<ステップ>）と、いまの名前の対応。
   * ステップの ID は再生のたびに変わるため、ほかの社員の道具の入力に出てくる記録の名前を、いまの名前に置き換える
   */
  private readonly workNames = new Map<string, string>();
  /**
   * holdDir：画面の試験（e2e）で「作業中」の状態を見せるために、<holdDir>/<場面の / を _ にした名前>.hold が
   * ある間は再生を始めずに待つ（例：m13-concurrent_ren-01.hold）。試験用の接続先だけの仕組みで、実際のAIへの接続にはない
   */
  constructor(
    private readonly dir: string,
    private readonly holdDir?: string,
  ) {}

  async status(): Promise<AgentStatus> {
    return { mode: this.mode, available: existsSync(this.dir), detail: "試験用の応答を再生します" };
  }

  async *run(request: AgentRunRequest): AsyncIterable<AgentEvent> {
    const key = request.replayKey ?? "default";
    if (!KEY.test(key)) throw new Error(`場面の名前が不正です: ${key}`);
    const file = join(this.dir, `${key}.jsonl`);
    if (!existsSync(file)) throw new Error(`記録済みの応答がありません: ${key}`);
    if (this.holdDir) {
      const hold = join(this.holdDir, `${key.replace("/", "_")}.hold`);
      while (existsSync(hold) && !request.signal?.aborted) await new Promise((r) => setTimeout(r, 50));
    }
    const parser = createLineParser();
    const messages = [...parser.push(readFileSync(file, "utf8")), ...parser.end()];
    const handled = new Set<string>();
    // 書いてよい場所の外への書き込みは、実際の Claude Code と同じく断り、終わりの知らせに残す（M13 段階C）
    const denied: { tool: string; target: string }[] = [];
    // 記録したときの作業フォルダ（始まりの知らせの cwd）。記録の絶対パスをいまの作業フォルダに置き直すのに使う
    let recordedCwd: string | undefined;
    for (const m of messages) {
      const raw = m as { type?: string; subtype?: string; cwd?: unknown };
      if (raw.type === "system" && raw.subtype === "init" && typeof raw.cwd === "string") {
        recordedCwd = raw.cwd;
        const was = workName(raw.cwd);
        const now = workName(request.cwd);
        if (was && now) this.workNames.set(was, now);
      }
      if (request.signal?.aborted) {
        yield { kind: "finished", ok: false, reason: "aborted", error: "中断しました" };
        return;
      }
      for (const e of toEvents(m)) {
        // 道具の結果は、記録したものではなく、いま実際に処理した結果を返す
        if (e.kind === "tool-result" && e.toolUseId && handled.has(e.toolUseId)) continue;
        if (e.kind === "finished" && denied.length) {
          yield { ...e, denied: [...(e.denied ?? []), ...denied] };
          continue;
        }
        yield e;
        if (e.kind !== "tool" || e.parentToolUseId) continue;
        let input = (e.input ?? {}) as Record<string, unknown>;
        if (this.workNames.size && e.name.startsWith("mcp__aidc__")) {
          let json = JSON.stringify(input);
          for (const [was, now] of this.workNames) json = json.replaceAll(was, now);
          input = JSON.parse(json) as Record<string, unknown>;
        }
        if (e.name.startsWith("mcp__aidc__") && request.toolHandler) {
          const res = await request.toolHandler(e.name.slice("mcp__aidc__".length), input);
          if (e.id) handled.add(e.id);
          yield { kind: "tool-result", toolUseId: e.id, isError: Boolean(res.isError), text: res.text };
        } else if (e.name === "Write" && typeof input.file_path === "string" && typeof input.content === "string") {
          const res = writeInside(request.cwd, input.file_path, input.content, request.writeArea, recordedCwd);
          if (res.denied && res.target) denied.push({ tool: "Write", target: res.target });
          if (e.id) handled.add(e.id);
          yield { kind: "tool-result", toolUseId: e.id, isError: !res.ok, text: res.text };
        }
      }
    }
  }
}

/** 写しの作業場所なら、その名前（.aidc/work/<ステップ>） */
function workName(dir: string): string | undefined {
  return /\.aidc[\\/]work[\\/][^\\/]+/.exec(dir)?.[0];
}

/**
 * 作業フォルダの中にだけ書く。記録時の絶対パスは、記録したときの作業フォルダの中なら同じ相対の場所に置き直し、
 * その外なら書かない。記録したときの作業フォルダが分からなければ、ファイル名を作業フォルダに置き直す
 */
function writeInside(
  cwd: string,
  filePath: string,
  content: string,
  area?: string[],
  recordedCwd?: string,
): { ok: boolean; text: string; denied?: boolean; target?: string } {
  const inRecorded = recordedCwd && isAbsolute(filePath) ? relative(recordedCwd, filePath) : undefined;
  // 記録したときの作業フォルダの外（一時フォルダの下書きなど）への書き込みは、いまの作業フォルダに持ち込まない
  if (inRecorded !== undefined && (inRecorded.startsWith("..") || isAbsolute(inRecorded)))
    return { ok: true, text: `File created successfully at: ${filePath}（再生では書かない）` };
  const rel = inRecorded ?? (isAbsolute(filePath) ? (filePath.split(/[\\/]/).pop() ?? "") : filePath);
  const target = resolve(cwd, rel);
  const r = relative(cwd, target);
  if (!rel || r.startsWith("..") || isAbsolute(r)) return { ok: false, text: "作業フォルダの外には書けません", target };
  if (
    area?.length &&
    !area.some((a) => target === a.replace(/\/+$/, "") || target.startsWith(`${a.replace(/\/+$/, "")}/`))
  ) {
    return {
      ok: false,
      denied: true,
      target,
      text: "Permission for this tool use was denied（書いてよい場所の外）",
    };
  }
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
  return { ok: true, text: `File created successfully at: ${target}` };
}
