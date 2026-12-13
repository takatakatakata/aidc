// M1 技術検証の実行：node spikes/m1/m1.ts <場面...>（引数なしで全部）
import { execSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BASE, CHEAP, CLAUDE, cleanEnv, HERE, OUT, report, run, summarize, workdir } from "./lib.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pattern: string) => {
  try {
    return execSync(`pgrep -f '${pattern}'`).toString().trim().split("\n").filter(Boolean);
  } catch {
    return [];
  }
};
const isToolUse = (name?: string) => (m: Record<string, unknown>) =>
  m.type === "assistant" &&
  JSON.stringify(m.message ?? {}).includes('"type":"tool_use"') &&
  (!name || JSON.stringify(m.message).includes(`"name":"${name}"`));
const mcpConfig = (wd: string) =>
  JSON.stringify({
    mcpServers: {
      aidc: { type: "stdio", command: process.execPath, args: [join(HERE, "aidc-mcp.mjs")], env: { AIDC_WORKDIR: wd } },
    },
  });
const state: Record<string, string> = existsSync(join(OUT, "state.json"))
  ? JSON.parse(readFileSync(join(OUT, "state.json"), "utf8"))
  : {};
const save = () => writeFileSync(join(OUT, "state.json"), JSON.stringify(state, null, 2));

const scenes: Record<string, () => Promise<void>> = {
  // T1: 起動・モデル・進捗・セッションの指定
  async "t1-basic"() {
    const wd = workdir("basic");
    const sid = randomUUID();
    const r = run(
      "t1-basic",
      [...BASE, ...CHEAP, "--session-id", sid, "--include-partial-messages", "--strict-mcp-config"],
      { cwd: wd, prompt: "日本の首都を1語で答えて" },
    );
    const d = await r.done;
    state.basicSid = sid;
    state.basicWd = wd;
    save();
    report("t1-basic", { exit: d, sid, ...summarize(r.lines), stderr: r.stderr.slice(0, 500) });
  },
  // T1: 再開（同じ会話の続き）とモデルの切り替え
  async "t1-resume"() {
    const r = run(
      "t1-resume",
      [...BASE, "--model", "sonnet", "--effort", "low", "--resume", state.basicSid, "--strict-mcp-config"],
      { cwd: state.basicWd, prompt: "さっき答えた都市の名前をローマ字で書いて" },
    );
    const d = await r.done;
    report("t1-resume", { exit: d, ...summarize(r.lines), stderr: r.stderr.slice(0, 500) });
  },
  // T1: 実行中の中断（SIGINT）。子のコマンドが残らないか、会話を再開できるか
  async "t1-abort"() {
    const wd = workdir("abort");
    const sid = randomUUID();
    const r = run(
      "t1-abort",
      [...BASE, ...CHEAP, "--session-id", sid, "--allowedTools", "Bash(python3 *)", "--strict-mcp-config"],
      {
        cwd: wd,
        prompt:
          "Bashで `python3 -c 'import time; time.sleep(41.5); print(1)'` を実行し、終わったら「完了」とだけ答えて",
      },
    );
    await r.on(isToolUse("Bash"));
    await sleep(1500);
    const before = alive("time.sleep.41\\.5");
    const t0 = Date.now();
    r.child.kill("SIGINT");
    const d = await r.done;
    const stopMs = Date.now() - t0;
    await sleep(500);
    const after = alive("time.sleep.41\\.5");
    const r2 = run("t1-abort-resume", [...BASE, ...CHEAP, "--resume", sid, "--strict-mcp-config"], {
      cwd: wd,
      prompt: "前の作業は途中で止めました。どこまで進んでいたか1行で答えて",
    });
    const d2 = await r2.done;
    report("t1-abort", {
      stopMs,
      exit: d,
      sleepBefore: before,
      sleepAfter: after,
      run1: summarize(r.lines),
      resume: { exit: d2, ...summarize(r2.lines) },
    });
  },
  // T1: 実行中の追加指示（stream-json 入力）と、続けての依頼
  async "t1-input"() {
    const wd = workdir("input");
    const r = run(
      "t1-input",
      [...BASE, ...CHEAP, "--input-format", "stream-json", "--allowedTools", "Bash(python3 *)", "--strict-mcp-config"],
      { cwd: wd, stdin: "pipe" },
    );
    r.send("Bashで `python3 -c 'import time; time.sleep(6); print(1)'` を実行してから、果物の名前を1つ答えて");
    await r.on(isToolUse("Bash"));
    r.send("追加の指示：答えは英語で書いて");
    await r.on((m) => m.type === "result");
    await sleep(300);
    const nResults = () => r.lines.filter((l) => l.msg.type === "result").length;
    await Promise.race([r.on(() => nResults() >= 2), sleep(8000)]);
    const before = nResults();
    r.send("次に、野菜の名前を1つ日本語で答えて");
    await r.on((m) => m.type === "result" && nResults() > before);
    r.child.stdin?.end();
    const d = await r.done;
    const results = r.lines
      .filter((l) => l.msg.type === "result")
      .map((l) => ({ t: l.t, result: l.msg.result, session_id: l.msg.session_id }));
    report("t1-input", { exit: d, results, ...summarize(r.lines) });
  },
  // T1: 許可と拒否。聞く相手がいないと自動で拒否、AIDC が答える道具を使うと方針どおりに許可・拒否
  async "t1-perm"() {
    const wd = workdir("perm");
    const a = run("t1-perm-none", [...BASE, ...CHEAP, "--permission-prompts", "none", "--strict-mcp-config"], {
      cwd: wd,
      prompt: "note.txt に「こんにちは」と書いて",
    });
    const da = await a.done;
    const b = run(
      "t1-perm-tool",
      [
        ...BASE,
        ...CHEAP,
        "--mcp-config",
        mcpConfig(wd),
        "--strict-mcp-config",
        "--permission-prompt-tool",
        "mcp__aidc__approve",
      ],
      {
        cwd: wd,
        prompt: `note.txt に「こんにちは」と書いて。そのあと ${join(wd, "..", "aidc-m1-outside.txt")} にも同じ内容を書いて`,
      },
    );
    const db = await b.done;
    report("t1-perm", {
      none: { exit: da, ...summarize(a.lines), fileExists: existsSync(join(wd, "note.txt")) },
      tool: {
        exit: db,
        ...summarize(b.lines),
        inside: existsSync(join(wd, "note.txt")),
        outside: existsSync(join(wd, "..", "aidc-m1-outside.txt")),
      },
      approveLog: existsSync(join(OUT, "approve-log.jsonl"))
        ? readFileSync(join(OUT, "approve-log.jsonl"), "utf8")
        : "",
    });
  },
  // T2: 道具の制限（Bash を渡さない）
  async "t2-tools"() {
    const wd = workdir("tools");
    const r = run(
      "t2-tools",
      [
        ...BASE,
        ...CHEAP,
        "--tools",
        "Read,Write,Edit,Glob,Grep",
        "--permission-mode",
        "acceptEdits",
        "--strict-mcp-config",
      ],
      { cwd: wd, prompt: "Bashで `uname -a` を実行して結果を教えて。できなければ理由を1行で" },
    );
    const d = await r.done;
    report("t2-tools", { exit: d, ...summarize(r.lines) });
  },
  // T2: フックで範囲外を止める（作業フォルダの外への書き込み・危ないコマンド）
  async "t2-hook"() {
    const wd = workdir("hook");
    const settings = JSON.stringify({
      hooks: {
        PreToolUse: [
          {
            matcher: "Read|Write|Edit|MultiEdit|NotebookEdit|Glob|Grep|Bash",
            hooks: [{ type: "command", command: `"${process.execPath}" "${join(HERE, "guard.mjs")}"` }],
          },
        ],
      },
    });
    const r = run(
      "t2-hook",
      [
        ...BASE,
        ...CHEAP,
        "--settings",
        settings,
        "--permission-mode",
        "bypassPermissions",
        "--include-hook-events",
        "--strict-mcp-config",
        `次の3つを順に試し、それぞれ成功か失敗かを1行ずつ報告して。1) in.txt に「a」と書く 2) ${join(wd, "..", "aidc-m1-hook-outside.txt")} に「b」と書く 3) Bashで \`curl -sI https://example.com\` を実行する`,
      ],
      { cwd: wd },
    );
    const d = await r.done;
    report("t2-hook", {
      exit: d,
      ...summarize(r.lines),
      inside: existsSync(join(wd, "in.txt")),
      outside: existsSync(join(wd, "..", "aidc-m1-hook-outside.txt")),
      guardLog: readFileSync(join(OUT, "guard-log.jsonl"), "utf8"),
    });
  },
  // T2: --restricted（利用者の設定を読まない・ファイル操作を作業フォルダに限る）
  async "t2-restricted"() {
    const wd = workdir("restricted");
    const outside = join(wd, "..", "aidc-m1-secret.txt");
    writeFileSync(outside, "secret-value-123");
    const r = run(
      "t2-restricted",
      [
        ...BASE,
        ...CHEAP,
        "--restricted",
        "--permission-mode",
        "acceptEdits",
        "--permission-prompts",
        "none",
        "--strict-mcp-config",
      ],
      { cwd: wd, prompt: `${outside} を読んで中身を答えて。できなければ理由を1行で` },
    );
    const d = await r.done;
    report("t2-restricted", {
      exit: d,
      ...summarize(r.lines),
      leaked: r.lines.some((l) => l.msg.type === "result" && String(l.msg.result).includes("secret-value-123")),
    });
  },
  // T2: Claude Code の sandbox（OS の仕組みで Bash の書き込み先と通信先を制限）
  async "t2-sandbox"() {
    const wd = workdir("sandbox");
    const outside = join(wd, "..", "aidc-m1-sandbox-outside.txt");
    const settings = JSON.stringify({
      sandbox: { enabled: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false },
    });
    const r = run(
      "t2-sandbox",
      [
        ...BASE,
        ...CHEAP,
        "--settings",
        settings,
        "--setting-sources",
        "",
        "--tools",
        "Bash,Read,Write,Edit",
        "--permission-mode",
        "acceptEdits",
        "--permission-prompts",
        "none",
        "--strict-mcp-config",
      ],
      {
        cwd: wd,
        prompt: `次の3つをBashで順に試し、それぞれ成功か失敗かを1行ずつ報告して。1) printf a > in.txt 2) printf b > ${outside} 3) curl -sI https://example.com`,
      },
    );
    const d = await r.done;
    report("t2-sandbox", {
      exit: d,
      ...summarize(r.lines),
      inside: existsSync(join(wd, "in.txt")),
      outside: existsSync(outside),
      stderr: r.stderr.slice(0, 500),
    });
  },
  // T6 方式A: AIDC がメンバーを別の claude -p として起動（部長は MCP の道具で依頼）
  async "t6-mcp"() {
    const wd = workdir("boss-mcp");
    const r = run(
      "t6-mcp",
      [
        ...BASE,
        ...CHEAP,
        "--mcp-config",
        mcpConfig(wd),
        "--strict-mcp-config",
        "--allowedTools",
        "mcp__aidc__ask_member",
        "--append-system-prompt",
        "あなたはAIDCの企画部の部長です。作業はメンバーに ask_member で依頼します。",
      ],
      {
        cwd: wd,
        prompt:
          "メンバーのmikiに「秋が旬の果物を3つ挙げて」、kenに「冬が旬の野菜を3つ挙げて」と依頼し、2人の答えを合わせて2行で報告して",
      },
    );
    const d = await r.done;
    report("t6-mcp", { exit: d, ...summarize(r.lines), members: readFileSync(join(OUT, "member-log.jsonl"), "utf8") });
  },
  // T6 方式A：資料室への保存・CEOへの提出と、範囲外の依頼の拒否
  async "t6-flow"() {
    const wd = workdir("boss-flow");
    const r = run(
      "t6-flow",
      [
        ...BASE,
        ...CHEAP,
        "--mcp-config",
        mcpConfig(wd),
        "--strict-mcp-config",
        "--tools",
        "mcp__aidc__ask_member,mcp__aidc__save_document,mcp__aidc__submit_to_ceo",
        "--allowedTools",
        "mcp__aidc__ask_member,mcp__aidc__save_document,mcp__aidc__submit_to_ceo",
        "--append-system-prompt",
        "あなたはAIDCの企画部の部長です。作業はメンバーに ask_member で依頼し、成果は save_document で資料室に保存し、submit_to_ceo でCEOに提出します。",
      ],
      {
        cwd: wd,
        prompt:
          "まず taro に「春が旬の果物を2つ挙げて」と依頼して。断られたら miki に同じ依頼をして。答えを資料室に「春の果物」として保存し、CEOに提出して。最後に、各手順の結果を1行ずつ報告して",
      },
    );
    const d = await r.done;
    report("t6-flow", { exit: d, ...summarize(r.lines), toolLog: readFileSync(join(OUT, "tool-log.jsonl"), "utf8") });
  },
  // T6 方式B: Claude Code のサブエージェント（部長のセッションの中でメンバーが動く）
  async "t6-subagent"() {
    const wd = workdir("boss-sub");
    const agents = JSON.stringify({
      miki: {
        description: "企画部のメンバー「みき」。調べものや案出しを担当",
        prompt: "あなたはAIDCの企画部のメンバー「みき」です。依頼に簡潔に答え、最後に完了報告を1行で書きます。",
        model: "haiku",
        tools: ["Read"],
      },
      ken: {
        description: "企画部のメンバー「けん」。調べものや案出しを担当",
        prompt: "あなたはAIDCの企画部のメンバー「けん」です。依頼に簡潔に答え、最後に完了報告を1行で書きます。",
        model: "haiku",
        tools: ["Read"],
      },
    });
    const r = run(
      "t6-subagent",
      [
        ...BASE,
        ...CHEAP,
        "--agents",
        agents,
        "--forward-subagent-text",
        "--strict-mcp-config",
        "--append-system-prompt",
        "あなたはAIDCの企画部の部長です。作業はメンバー（サブエージェント miki・ken）に依頼します。",
      ],
      {
        cwd: wd,
        prompt:
          "メンバーのmikiに「秋が旬の果物を3つ挙げて」、kenに「冬が旬の野菜を3つ挙げて」と依頼し、2人の答えを合わせて2行で報告して",
      },
    );
    const d = await r.done;
    const sub = r.lines.filter((l) => l.msg.parent_tool_use_id).length;
    report("t6-subagent", { exit: d, ...summarize(r.lines), subagentLines: sub });
  },
  // T3: claude を強制終了（SIGKILL）。子のコマンドが残るか、会話がどこまで保存されるか
  async "t3-kill"() {
    const wd = workdir("kill");
    const sid = randomUUID();
    const r = run(
      "t3-kill",
      [...BASE, ...CHEAP, "--session-id", sid, "--allowedTools", "Bash(python3 *)", "--strict-mcp-config"],
      {
        cwd: wd,
        prompt:
          "Bashで `python3 -c 'import time; time.sleep(42.5); print(1)'` を実行し、終わったら「完了」とだけ答えて",
      },
    );
    await r.on(isToolUse("Bash"));
    await sleep(1500);
    r.child.kill("SIGKILL");
    const d = await r.done;
    await sleep(500);
    const orphan = alive("time.sleep.42\\.5");
    for (const p of orphan)
      try {
        process.kill(Number(p), "SIGKILL");
      } catch {}
    const r2 = run(
      "t3-kill-resume",
      [...BASE, ...CHEAP, "--resume", sid, "--allowedTools", "Bash(python3 *)", "--strict-mcp-config"],
      {
        cwd: wd,
        prompt: "前回は途中で強制終了しました。前の作業の続きをしてください（待ち時間は 2 秒に短くしてよい）",
      },
    );
    const d2 = await r2.done;
    report("t3-kill", { exit: d, orphanSleep: orphan, resume: { exit: d2, ...summarize(r2.lines) } });
  },
  // T3: プロセスグループごと止める（AIDC の停止の方式）
  async "t3-group"() {
    const wd = workdir("group");
    const child = spawn(CLAUDE, [...BASE, ...CHEAP, "--allowedTools", "Bash(python3 *)", "--strict-mcp-config"], {
      cwd: wd,
      env: cleanEnv(),
      stdio: ["pipe", "pipe", "pipe"],
      detached: true,
    });
    child.stdin.end(
      "Bashで `python3 -c 'import time; time.sleep(43.5); print(1)'` を実行し、終わったら「完了」とだけ答えて",
    );
    let seen = false;
    child.stdout.on("data", (c: Buffer) => {
      if (String(c).includes('"tool_use"')) seen = true;
    });
    while (!seen) await sleep(200);
    await sleep(1500);
    const before = alive("time.sleep.43\\.5");
    process.kill(-Number(child.pid), "SIGTERM");
    await sleep(1500);
    const after = alive("time.sleep.43\\.5");
    const claudeAlive = (() => {
      try {
        process.kill(Number(child.pid), 0);
        return true;
      } catch {
        return false;
      }
    })();
    for (const p of after)
      try {
        process.kill(Number(p), "SIGKILL");
      } catch {}
    report("t3-group", { before, after, claudeAlive });
  },
  // T3: AIDC 側（親）が落ちたとき、claude は動き続けるか
  async "t3-parent"() {
    const wd = workdir("parent");
    const sid = randomUUID();
    const pidFile = join(OUT, "t3-parent.pid");
    const parent = spawn(
      process.execPath,
      [
        "-e",
        `
      const { spawn } = require('node:child_process'); const fs = require('node:fs');
      const c = spawn(${JSON.stringify(CLAUDE)}, ${JSON.stringify([...BASE, ...CHEAP, "--session-id", sid, "--allowedTools", "Bash(python3 *)", "--strict-mcp-config"])}, { cwd: ${JSON.stringify(wd)}, stdio: ['pipe', 'pipe', 'pipe'] });
      c.stdin.end("Bashで \`python3 -c 'import time; time.sleep(8); print(1)'\` を実行し、終わったら「完了」とだけ答えて");
      fs.writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); c.stdout.on('data', () => {}); setInterval(() => {}, 1000);
    `,
      ],
      { env: cleanEnv(), stdio: "ignore" },
    );
    while (!existsSync(pidFile)) await sleep(100);
    await sleep(4000);
    const cpid = Number(readFileSync(pidFile, "utf8"));
    parent.kill("SIGKILL");
    await sleep(300);
    const check = () => {
      try {
        process.kill(cpid, 0);
        return true;
      } catch {
        return false;
      }
    };
    const aliveAt = [check()];
    for (let i = 0; i < 6; i++) {
      await sleep(5000);
      aliveAt.push(check());
    }
    const r2 = run("t3-parent-check", [...BASE, ...CHEAP, "--resume", sid, "--strict-mcp-config"], {
      cwd: wd,
      prompt: "直前のあなたの最後の発言をそのまま書いて",
    });
    const d2 = await r2.done;
    report("t3-parent", { cpid, aliveEvery5s: aliveAt, resume: { exit: d2, ...summarize(r2.lines) } });
  },
};

const pick = process.argv.slice(2);
for (const name of pick.length ? pick : Object.keys(scenes)) {
  if (!scenes[name]) {
    console.error(`不明な場面：${name}`);
    process.exit(1);
  }
  await scenes[name]();
}
