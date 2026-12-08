// M6 の段階の終わりの確認：実際のAIで1件のプロジェクトを進め、オフィスの動きと吹き出しが Message と合っているかを記録する。
//  - Message の新しい投稿（システムの記録を除く）が、オフィスの動き（紙飛行機・席まで歩いて話す・ホワイトボード）になる
//  - 吹き出しの文面は Message の投稿の文面と同じ（先頭の宛先を除き、長いときは詰める）
//  - 最初の依頼は歩いて話し、完了の報告は喜んでから送る
// CEOの判断は API から行う。画面はオフィスを開いたまま、30秒ごとに撮る。
//   pnpm build && node spikes/m6/m6-drive.mjs
// 出力：spikes/m6/out/（record/ に記録、shots/ に画面、log.json に経過、office.json に吹き出しと動き、match.json に突き合わせ、data/ にデータ領域）
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const out = join(import.meta.dirname, "out");
rmSync(out, { recursive: true, force: true });
for (const d of ["record", "data", "shots"]) mkdirSync(join(out, d), { recursive: true });

const LIMIT_MS = 45 * 60_000;
const log = [];
const t0 = Date.now();
const note = (kind, detail) => {
  const e = { at: Math.round((Date.now() - t0) / 1000), kind, ...detail };
  log.push(e);
  console.log(JSON.stringify(e).slice(0, 300));
  writeFileSync(join(out, "log.json"), JSON.stringify(log, null, 2));
};

const app = await electron.launch({
  args: [join(root, "apps", "desktop")],
  env: {
    ...process.env,
    PATH: `${join(homedir(), ".local", "bin")}:${process.env.PATH}`,
    AIDC_DATA_DIR: join(out, "data"),
    AIDC_AGENT: "claude-code",
    AIDC_SEED: "sample",
    AIDC_RECORD_DIR: join(out, "record"),
  },
});
const win = await app.firstWindow();
await win.setViewportSize({ width: 1440, height: 900 });
const req = async (method, path, body) => {
  const r = await win.evaluate(([m, p, b]) => window.aidc.request(m, p, b), [method, path, body]);
  if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

let result = "timeout";
let shotN = 0;
try {
  await win.locator(".of-canvas").waitFor();
  const health = await req("GET", "/api/health");
  if (!health.agent.available || health.agent.loggedIn === false) throw new Error("Claude Code が使えません");
  // オフィスに記録の仕掛けを付ける：動きにした投稿と、出た吹き出し
  await win.evaluate(() => {
    const e = window.__aidcOffice;
    const w = window;
    w.__motions = [];
    w.__bubbles = [];
    const orig = e.queueMessage.bind(e);
    e.queueMessage = (m) => {
      const before = e.queue.length;
      orig(m);
      const q = e.queue.length > before ? e.queue.at(-1) : null;
      w.__motions.push({
        id: m.id,
        kind: m.kind,
        body: m.body,
        how: q?.how ?? null,
        text: q?.text ?? null,
        cheer: q?.cheer ?? null,
        at: Date.now(),
      });
    };
    new MutationObserver((ms) => {
      for (const x of ms) {
        const el = x.target.nodeType === 1 ? x.target : x.target.parentElement;
        const bub = el?.closest?.(".of-bub");
        if (!bub || bub.classList.contains("st")) continue;
        const text = bub.textContent ?? "";
        const last = w.__bubbles.at(-1);
        if (last && last.text === text) continue;
        w.__bubbles.push({ text, mail: bub.classList.contains("mail"), at: Date.now() });
      }
    }).observe(document.querySelector(".of-ly-bub"), { subtree: true, childList: true, characterData: true });
  });

  const org = await req("GET", "/api/org");
  const planning = org.departments[0];
  const p = await req("POST", "/api/projects", {
    title: "新人向けの『会議の進め方』チェックリスト",
    body: "新しく入った社員が会議を主催するときに使う、短いチェックリストを作る。準備・当日・終わったあとの3つに分ける。",
    goal: "各区分3〜5項目。1項目は1行。社内の誰でも使える一般的な内容にする。",
    completionApproval: true,
  });
  await req("POST", `/api/projects/${p.id}/request`, { departmentId: planning.id, version: p.version });
  note("requested", { id: p.id });

  let lastSig = "";
  let lastShot = 0;
  while (Date.now() - t0 < LIMIT_MS) {
    await win.waitForTimeout(3000);
    if (Date.now() - lastShot > 30_000) {
      lastShot = Date.now();
      await win.screenshot({ path: join(out, "shots", `${String(shotN++).padStart(3, "0")}.png`) });
    }
    const [pp, inbox] = await Promise.all([req("GET", `/api/projects/${p.id}`), req("GET", "/api/inbox")]);
    const sig = JSON.stringify([pp.status, pp.run?.phase, pp.stepsDone]);
    if (sig !== lastSig) {
      lastSig = sig;
      note("state", { s: `${pp.status}/${pp.run?.phase}/${pp.stepsDone}of${pp.stepsTotal}` });
    }
    if (pp.status === "completed" || pp.status === "cancelled") {
      result = pp.status;
      await win.waitForTimeout(8000);
      break;
    }
    for (const r of inbox.filter((x) => x.status === "open")) {
      let decision;
      if (r.kind === "plan_review") decision = { decision: "approve", approvalStepIds: [] };
      else if (r.kind === "completion_approval" || r.kind === "stage_approval") decision = { decision: "approve" };
      else if (r.kind === "question")
        decision = { decision: "answer", comment: "おまかせします。目標・合格条件を満たす範囲で判断してください。" };
      else if (r.kind === "staffing") decision = { decision: "proceed" };
      else if (r.kind === "decision") decision = { decision: "choose", choice: 0 };
      else decision = { decision: "acknowledge" };
      await req("POST", `/api/requests/${r.id}/decide`, { ...decision, version: r.version });
      note("decision", { kind: r.kind, decision: decision.decision });
    }
  }
} catch (e) {
  result = "error";
  note("error", { error: String(e?.stack ?? e) });
}

// オフィスで出た吹き出しと動きを書き出し、保存データの Message の投稿と突き合わせる（m6-match.mjs）。
// 完了すると部屋の Message は片付けられる（業務履歴には残る）ため、部屋の API ではなく保存データから読む
const rec = await win.evaluate(() => ({
  motions: window.__motions ?? [],
  bubbles: window.__bubbles ?? [],
  fps: window.__aidcOffice.fps,
}));
writeFileSync(
  join(out, "office.json"),
  JSON.stringify({ result, minutes: ((Date.now() - t0) / 60000).toFixed(1), ...rec }, null, 2),
);
await app.close();
await import("./m6-match.mjs");
