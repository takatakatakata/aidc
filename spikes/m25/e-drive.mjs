// M25 段階E：実際のAIでの確認（利用枠を使う）。部長1人とメンバー1人に、サーバーを通して2人がつながるアプリ（チャットか○×ゲーム）を作らせ、
// 社員が2人分の画面での確認（check_in_browser の people: 2）を使い、部長が server 付きの動かし方を添えて完了を報告するかを見る。
// 依頼文には、やり方（ポート、127.0.0.1、people など）を書かない。できたものは e-try.mjs（チャット）と ox-try.mjs（○×ゲーム）でプレビューする。
//   pnpm build && node spikes/m25/e-drive.mjs [chat|ox|app]
// app は F5（E_WORK=<段階E の専用フォルダ> を付ける）。
// 出力：spikes/m25/out/<e・ox・f5>-<時刻>/（record/ に記録、log.json に経過、summary.json に結果、data/ にデータ領域、work/ に専用フォルダ）
import { execFileSync } from "node:child_process";
import { constants, cpSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const { generateLook, newSeed } = await import(join(root, "packages/shared/src/index.ts"));
const PROJECTS = {
  chat: {
    title: "ひとことチャット",
    body: "ブラウザで使う、小さなチャットを作る。名前を入れて部屋に入り、2人以上が同時に話せる。送った文は、相手の画面にすぐ出る。だれの発言かと、自分の発言かどうかが見て分かる。ページを読み込み直しても、それまでの会話が見えて、そのまま続けて話せる。パソコンで使う。小さな見本なので、機能は増やさず、早く仕上げる。専用フォルダの git のリポジトリに作る。",
    goal: "2人で開いて、どちらから送った文も、相手の画面にすぐ出る。片方が読み込み直しても、会話の続きが見えて、また話せる。CEO が「プレビュー」を押すだけで開いて触れる。",
  },
  ox: {
    title: "ふたりで○×",
    body: "ブラウザで使う、2人で遊ぶ○×ゲームを作る。2人がそれぞれ自分の画面で開くと対戦が始まり、○と×を交互に置く。置いた印は、相手の画面にすぐ出る。自分がどちらの印か、いまどちらの番かが見て分かる。勝ち・負け・引き分けが両方の画面に出て、もう一度遊べる。途中で通信が切れても、戻ったら自分でつなぎ直して続けられる。パソコンで使う。小さな見本なので、機能は増やさず、早く仕上げる。専用フォルダの git のリポジトリに作る。",
    goal: "2人で開いて、置いた印が相手の画面にすぐ出て、勝ち・負け・引き分けまで遊べる。相手の番には置けない。片方が読み込み直しても、通信が一度切れても、対戦の続きに戻れる。CEO が「プレビュー」を押すだけで開いて触れる。",
  },
  // 段階F の F5。もとは段階E で社員が作ったチャット（E_WORK の専用フォルダの写し）。社員は「iOS での確認」も使える
  app: {
    title: "ひとことチャットのアプリ",
    body: "専用フォルダに、ブラウザで使う小さなチャットがある。これに、iPhone と iPad で使う Expo のアプリ（Expo Go で開く）を足す。アプリの人とブラウザの人が、同じ部屋で話せる。サーバーは今あるものを使い、ブラウザの画面もそのまま使えるようにしておく。アプリでも、名前を入れて部屋に入り、だれの発言かと、自分の発言かどうかが見て分かる。途中で通信が切れても、戻ったら自分でつなぎ直して、続きから話せる。小さな見本なので、機能は増やさず、早く仕上げる。",
    goal: "iPhone のアプリとブラウザで開いて、どちらから送った文も、相手の画面にすぐ出る。アプリを開き直しても、それまでの会話が見えて、また話せる。CEO が AIDC でプレビューを始めて、自分の iPhone と iPad のアプリからそのサーバーにつないで触れる。",
  },
};
const kind = process.argv[2] ?? "chat";
const PROJECT = PROJECTS[kind];
if (!PROJECT) throw new Error("chat・ox・app のどれかを指定してください");
const out = join(
  import.meta.dirname,
  "out",
  `${{ chat: "e", app: "f5" }[kind] ?? kind}-${new Date().toISOString().slice(5, 16).replace(/[-:T]/g, "")}`,
);
for (const d of ["record", "data", "work"]) mkdirSync(join(out, d), { recursive: true });
const work = join(out, "work");
const git = (...a) =>
  execFileSync("git", a, {
    cwd: work,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "試験",
      GIT_AUTHOR_EMAIL: "test@example.invalid",
      GIT_COMMITTER_NAME: "試験",
      GIT_COMMITTER_EMAIL: "test@example.invalid",
    },
  }).trim();
if (kind === "app") {
  if (!process.env.E_WORK) throw new Error("E_WORK に、段階E でできたチャットの専用フォルダを指定してください");
  git("clone", "-q", "--no-hardlinks", process.env.E_WORK, ".");
  git("remote", "remove", "origin");
  // Expo Go は、CEO の AIDC が取ったものの写し（容量を使わない）
  mkdirSync(join(out, "data", "ios"));
  cpSync(
    join(homedir(), "Library/Application Support/@aidc/desktop/ios/expo-go"),
    join(out, "data", "ios", "expo-go"),
    { recursive: true, mode: constants.COPYFILE_FICLONE, verbatimSymlinks: true },
  );
} else {
  git("init", "-q", "-b", "main");
  writeFileSync(join(work, "README.md"), `# ${PROJECT.title}\n`);
  git("add", "-A");
  git("commit", "-q", "-m", "最初");
}

const LIMIT_MS = 50 * 60_000;
const t0 = Date.now();
const log = [];
const note = (kind, detail) => {
  const e = { at: Math.round((Date.now() - t0) / 1000), kind, ...detail };
  log.push(e);
  console.log(JSON.stringify(e).slice(0, 700));
  writeFileSync(join(out, "log.json"), JSON.stringify(log, null, 2));
};

const app = await electron.launch({
  args: [join(root, "apps", "desktop")],
  env: {
    ...process.env,
    PATH: `${join(homedir(), ".local", "bin")}:${process.env.PATH}`,
    AIDC_DATA_DIR: join(out, "data"),
    AIDC_AGENT: "claude-code",
    AIDC_RECORD_DIR: join(out, "record"),
    AIDC_VAULT: "memory",
    AIDC_TAILSCALE: "off",
    AIDC_CLAUDE_HOME: join(out, "cchome"),
  },
});
const win = await app.firstWindow();
const req = async (method, path, body) => {
  const r = await win.evaluate(([m, p, b]) => window.aidc.request(m, p, b), [method, path, body]);
  if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

let result = "未実行";
let launches;
let usage;
try {
  await win.getByRole("heading", { name: "AIDC", exact: true }).first().waitFor();
  const health = await req("GET", "/api/health");
  if (!health.agent.available || health.agent.loggedIn === false) throw new Error("Claude Code が使えません");
  usage = [await req("GET", "/api/usage").catch(() => undefined)];
  if (kind === "app") {
    const s = await req("GET", "/api/settings");
    await req("POST", "/api/settings", {
      values: { "access.capabilities": "web,command,browser,ios" },
      version: s.version,
    });
  }
  const dev = await req("POST", "/api/departments", { name: "開発部", domain: "小さな Web アプリの開発" });
  const hire = (position, role, name, kana, handle, gender, model) =>
    req("POST", "/api/employees", {
      departmentId: dev.id,
      name,
      kana,
      handle,
      position,
      roleId: `role_${role}`,
      model,
      effort: null,
      skill: "",
      profile: "",
      ...(kind === "app" ? { capabilities: ["web", "command", "browser", "ios"] } : {}),
      appearance: generateLook({ gender }, newSeed()),
    });
  await hire("manager", "management", "石田 航", "いしだ わたる", "wataru", "男性", null);
  await hire("member", "development", "森 ひなた", "もり ひなた", "hinata", "女性", null);
  const p = await req("POST", "/api/projects", { ...PROJECT, folder: work, completionApproval: false });
  await req("POST", `/api/projects/${p.id}/request`, { departmentId: dev.id, version: p.version });
  note("requested", { id: p.id });
  let lastSig = "";
  while (Date.now() - t0 < LIMIT_MS) {
    await win.waitForTimeout(3000);
    const [pd, inbox, ops] = await Promise.all([
      req("GET", `/api/projects/${p.id}`),
      req("GET", "/api/inbox"),
      req("GET", "/api/op-confirms"),
    ]);
    const steps = pd.run?.plan?.steps.map((x) => `${x.seq}:${x.status}`).join(",");
    const sig = JSON.stringify([pd.status, pd.run?.phase, steps]);
    if (sig !== lastSig) {
      lastSig = sig;
      note("state", { phase: pd.run?.phase, steps, fence: pd.fenceEffective });
    }
    if (pd.status === "completed" || pd.status === "cancelled") {
      result = pd.status;
      launches = await req("GET", `/api/projects/${p.id}/try`).catch(() => undefined);
      break;
    }
    // 操作の確認は、どれも許さず、サンドボックスの中で進めさせる（許さないと進めないものがあれば、それが見つけたい問題）
    for (const c of ops.filter((x) => x.status === "open" || x.status === "paused")) {
      note("op-confirm", {
        tool: c.tool,
        label: c.label,
        detail: c.detail.slice(0, 300),
        reason: c.reason,
        unsandboxed: c.unsandboxed,
        domains: c.domains,
      });
      await req("POST", `/api/op-confirms/${c.id}/answer`, {
        version: c.version,
        allow: false,
        scope: "once",
        comment: "許可しません。サンドボックスの中と AIDC の道具で進めてください",
      });
    }
    for (const r of inbox.filter((x) => x.status === "open" && (!x.projectId || x.projectId === p.id))) {
      let decision;
      if (r.kind === "plan_review") {
        const plan = pd.run?.proposedPlan ?? pd.run?.plan;
        note("plan", { summary: plan?.summary, steps: plan?.steps.map((s) => `${s.seq}.${s.title}：${s.detail}`) });
        decision = { decision: "approve", approvalStepIds: [] };
      } else if (r.kind === "completion_approval") decision = { decision: "approve" };
      else if (r.kind === "question")
        decision = { decision: "answer", comment: "おまかせします。目標・合格条件を満たす範囲で判断してください。" };
      else if (r.kind === "staffing") decision = { decision: "proceed" };
      else if (r.kind === "decision") decision = { decision: "choose", choice: 0 };
      else if (r.kind === "application") decision = { decision: "return", comment: "今の権限で進めてください" };
      else decision = { decision: "acknowledge" };
      note("decision", { kind: r.kind, title: r.title, body: String(r.body ?? "").slice(0, 500) });
      await req("POST", `/api/requests/${r.id}/decide`, { ...decision, version: r.version });
    }
  }
  if (result === "未実行") result = "timeout";
} catch (e) {
  note("error", { error: String(e?.stack ?? e) });
} finally {
  usage?.push(await req("GET", "/api/usage").catch(() => undefined));
  note("finished", { result });
  await app.close();
}

const db = new DatabaseSync(join(out, "data", "aidc.sqlite"), { readOnly: true });
const runs = db
  .prepare(
    `SELECT a.started_at, e.handle, a.status, a.error, a.cost_usd, a.model,
       ROUND((julianday(a.ended_at) - julianday(a.started_at)) * 1440, 1) AS minutes
       FROM agent_runs a JOIN employees e ON e.id = a.employee_id ORDER BY a.started_at`,
  )
  .all();
const summary = {
  result,
  wallMinutes: Math.round((Date.now() - t0) / 6000) / 10,
  costUsd: Math.round(runs.reduce((s, r) => s + (r.cost_usd ?? 0), 0) * 100) / 100,
  usage,
  tools: db.prepare("SELECT kind, summary FROM history WHERE kind LIKE 'tool:%' ORDER BY rowid").all(),
  launches: launches?.launches,
  report: db.prepare("SELECT body FROM messages ORDER BY rowid DESC LIMIT 3").all(),
  git: git("log", "--format=%an %s", "--all").split("\n"),
  tracked: git("ls-files").split("\n").length,
  runs,
};
writeFileSync(join(out, "summary.json"), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 1));
