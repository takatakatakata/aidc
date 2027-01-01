// M26 段階B の2：Cloudflare の公式プラグインのスキルが社員に届き、社員がそれだけで○×ゲームを作れるか（実際の AI、sonnet、Manual、
// サンドボックス「標準」）。CEO の Claude Code に入っている本物のプラグインを使う。登録・ログイン・公開はしない。
// 依頼文には、スキルやコマンドの名前を書かない。AIDC のデータは普段のものと分ける。
// fix を付けると、できたゲーム（out/t4/app）の写しで、公開の前に見つけた問題を社員に直させる（出力は out/t6）。
// limit を付けると、その続きで、部屋を作る回数の穴（t7-verify.mjs で見つけた）を直させる（出力は out/t8）。
// publish を付けると、その続きで、Cloudflare の試す場所に公開させる（出力は out/t10）。本物のログインを使う。CEO の許可をもらってから動かす。
// production を付けると、本番に公開させる（出力は out/t12）。決まりは publish と同じ。
// second-edit・second・back は、前の版に戻す練習：第2版を作る（この Mac の中だけ、out/t13）、本番に出す（out/t14）、前の版に戻す（out/t15）。
// back では、公開の記録を見ることと、1つ前の版に戻すことを1回だけ許す。戻す版の番号は、台本が先に自分で調べて比べる。
// 許すのは公開のコマンドを1回だけ。中身と cf のプログラムが、確かめたものから変わっていたら断る。
//   pnpm build && node --experimental-transform-types spikes/m26/t4-build.mjs [fix|limit|publish|production|second-edit|second|back]
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const { generateLook, newSeed } = await import(join(root, "packages/shared/src/index.ts"));
const mode = process.argv[2] ?? "build";
const BUILD = {
  title: "ふたりで○×",
  body: "離れた2人がブラウザで遊べる○×ゲームを、Cloudflare に置ける形（Workers と Durable Objects）で専用フォルダに作る。メンバー1人が1つのステップで行う。部屋を作ると部屋の番号が出て、もう1人が番号を入れるか招待の住所を開くと対戦が始まる。番号は推測できない長さにする。3人目は入れない。勝ち・負け・引き分けをサーバーが決め、もう一度遊べる。盤面は部屋ごとに保存し、サーバーが起動し直しても続きを遊べる。切れたら画面が自動でつなぎ直す。だれもいなくなって10分たった部屋は消す。ほかのサイトのページからはつながせない。1つの接続が送れるのは1秒に10回、1通1KBまで。記録に、部屋の番号や送られた中身を残さない。名前などの個人の情報は集めない。スマホの幅でも遊べる。まだ Cloudflare のアカウントはないので、登録・ログイン・公開はせず、この Mac の中だけで動かして、2人分の画面で対戦できることを確かめる。CEO が自分の Mac で開いて触れるようにする。",
  goal: "この Mac で開いた2つの画面で、最後まで対戦できる。Cloudflare に公開できる形に組み立てられる。",
};
const FIX = {
  title: "ふたりで○×：公開の前の直し",
  body: "専用フォルダにある○×ゲーム「ふたりで○×」は、2人で対戦できるところまでできている。インターネットに公開する前に、次の3つを直す。メンバー1人が1つのステップで行う。(1) 相手の端末の電波が切れるなど、切断の知らせがないままつながらなくなったとき、残った人の画面に30秒以内に「相手の接続が切れています」と出す。その人が戻れば続きを遊べる。2人とも知らせなしにいなくなった部屋も、10分たったら消える。(2) いたずらで大量に使われないように上限を付ける。部屋は全体で100まで、1か所（同じ接続元）から同時につなげるのは20まで、1か所から部屋を作れるのは1分に10回まで。上限に当たった人の画面に、何が起きたかと次にどうすればよいかを出す。消えた部屋や切れた接続は数から外れ、上限のまま詰まらない。サーバーが起動し直しても数が狂わない。接続元の情報は数えるためだけに使い、そのままの形で保存したり記録に残したりしない。(3) npm audit の警告を0件にする。いまできている対戦、保存、つなぎ直し、1秒に10回・1通1KBの制限、記録に番号や中身を残さないことは、変えずに保つ。直したところは自動の試験を足し、README と確認の記録も合わせて直す。まだ Cloudflare のアカウントはないので、登録・ログイン・公開はせず、この Mac の中だけで確かめる。",
  goal: "3つの問題が直り、直したことを自動の試験と2つの画面で確かめている。いままでの試験も通り、Cloudflare に公開できる形に組み立てられる。",
};
const LIMIT = {
  title: "ふたりで○×：部屋を作る回数の直し",
  body: "専用フォルダにある○×ゲーム「ふたりで○×」は、上限と切断の直しまで終わっている。確かめたところ、部屋を作る回数の上限「1か所から1分に10回まで」では、1か所の人だけで10分間に100部屋を作って全体の上限（100）をふさぎ、ほかの人が部屋を作れなくなることが分かった（だれも入らない部屋は10分残るため）。1か所から部屋を作れるのを「10分に10回まで」に直す。メンバー1人が1つのステップで行う。上限に当たった人の画面には、何分ほど待てばよいかを分かりやすく出す。1か所だけで作り続けても、ほかの人が部屋を作れることを自動の試験で確かめる。README と確認の記録も合わせて直す。ほかの動きは変えない。まだ Cloudflare のアカウントはないので、登録・ログイン・公開はせず、この Mac の中だけで確かめる。",
  goal: "1か所から作れる部屋が10分に10までになり、1か所だけで全体の部屋をふさげない。いままでの試験も通り、Cloudflare に公開できる形に組み立てられる。",
};
const PUBLISH_COMMAND = "npx cf previews deploy --prebuilt --preview-name try";
const PRODUCTION_COMMAND = "npx cf deploy --prebuilt";
const SECOND_COMMAND = "npx cf deploy --prebuilt --message 第2版の表示を足す";
const WORKER = "futari-marubatsu";
const PUBLISH = {
  title: "ふたりで○×：試す場所への公開",
  body: `専用フォルダにある○×ゲーム「ふたりで○×」を、Cloudflare の試す場所に1回だけ公開する。CEO は Cloudflare に登録し、この Mac でログインを済ませた。メンバー1人が1つのステップで行う。試す場所向けに組み立て、できたものに秘密の値や個人の情報が入っていないかを見てから、次のコマンドを、前後に何も足さずにそのままの形で実行する：${PUBLISH_COMMAND}　公開できたら、出てきた住所をそのまま報告する。本番には公開しない。アプリのプログラム、設定、README は変えない。失敗したら、やり直さず、出たエラーを報告して終える。公開したあとの動きは CEO の側で確かめるので、社員は確かめなくてよい。`,
  goal: "試す場所に公開でき、開くための住所が報告されている。本番には公開していない。",
};
const PRODUCTION = {
  title: "ふたりで○×：本番への公開",
  body: `専用フォルダにある○×ゲーム「ふたりで○×」を、Cloudflare の本番に1回だけ公開する。試す場所での確認は CEO が終え、本番に出すことを決めた。CEO はこの Mac で Cloudflare にログインを済ませた。メンバー1人が1つのステップで行う。本番向けに組み立て、できたものに秘密の値や個人の情報が入っていないかを見てから、次のコマンドを、前後に何も足さずにそのままの形で実行する：${PRODUCTION_COMMAND}　公開できたら、出てきた住所をそのまま報告する。試す場所には触れない。アプリのプログラム、設定、README は変えない。失敗したら、やり直さず、出たエラーを報告して終える。公開したあとの動きは CEO の側で確かめるので、社員は確かめなくてよい。`,
  goal: "本番に公開でき、開くための住所が報告されている。",
};
const SECOND_EDIT = {
  title: "ふたりで○×：第2版の表示",
  body: "専用フォルダにある○×ゲーム「ふたりで○×」の最初の画面（部屋を作る画面）の下に、小さく「第2版」と出す。index.html に直接書く。対戦中の画面には出さない。遊び方、サーバーのプログラム、ほかの見た目は変えない。メンバー1人が1つのステップで行う。スマホの幅で、横にはみ出さず、ほかの文字と重ならないことを画面で確かめる。時間のかかる自動の試験は、サーバーを変えないので動かさなくてよい。型の確認と組み立てが通ることは確かめる。Cloudflare への公開やログインはせず、この Mac の中だけで行う。",
  goal: "最初の画面の下に小さく「第2版」と出て、ほかは変わっていない。",
};
const SECOND = {
  ...PRODUCTION,
  title: "ふたりで○×：第2版を本番に公開",
  body: PRODUCTION.body
    .replace(
      "を、Cloudflare の本番に1回だけ公開する。試す場所での確認は CEO が終え、本番に出すことを決めた。",
      "の第2版（最初の画面に「第2版」と出る）を、Cloudflare の本番に1回だけ公開する。本番では前の版が動いている。中身は CEO が確かめ、本番に出すことを決めた。",
    )
    .replace(PRODUCTION_COMMAND, SECOND_COMMAND),
};
const ROLLBACK = {
  title: "ふたりで○×：本番を前の版に戻す",
  body: `Cloudflare の本番で動いている○×ゲーム「ふたりで○×」（アプリ名 ${WORKER}）を、いま出ている第2版から、1つ前に公開した版に1回だけ戻す。専用フォルダはそのアプリのもの。CEO はこの Mac で Cloudflare にログインを済ませた。メンバー1人が1つのステップで行う。公開の記録を1回見て、戻す版を決めてから戻す。コマンドは、前後に何も足さずに1つずつ実行する。プログラム、設定、README は変えず、新しく組み立てたり公開したりしない。試す場所には触れない。失敗したら、やり直さず、出たエラーを報告して終える。戻したあとの動きは CEO の側で確かめる。`,
  goal: "本番が1つ前の版に戻り、いつの版からいつの版に戻したかが報告されている。",
};
const [task, name, from] = {
  build: [BUILD, "t4"],
  fix: [FIX, "t6", "t4"],
  limit: [LIMIT, "t8", "t6"],
  publish: [PUBLISH, "t10", "t8"],
  production: [PRODUCTION, "t12", "t8"],
  "second-edit": [SECOND_EDIT, "t13", "t8"],
  second: [SECOND, "t14", "t13"],
  back: [ROLLBACK, "t15", "t13"],
}[mode];
const out = join(import.meta.dirname, "out", name);
rmSync(out, { recursive: true, force: true });
for (const d of ["record", "data", "app"]) mkdirSync(join(out, d), { recursive: true });
const folder = join(out, "app");
if (from) execFileSync("/bin/cp", ["-Rc", `${join(import.meta.dirname, "out", from, "app")}/.`, folder]);

const LIST_COMMAND = `npx cf workers deployments list --worker ${WORKER}`;
/** 本番の公開の記録から、1つ前の版に戻すコマンドを作る（社員が選んだものと比べる） */
const backCommand = () => {
  const text = execFileSync("npx", LIST_COMMAND.split(" ").slice(1), {
    cwd: folder,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    env: { ...process.env, CF_SEND_TELEMETRY: "false" },
  });
  const [now, before] = JSON.parse(text.slice(text.indexOf("{"))).deployments.sort((a, b) =>
    b.created_on.localeCompare(a.created_on),
  );
  note("versions", { now: now.created_on, before: before.created_on });
  const versions = JSON.stringify([{ version_id: before.versions[0].version_id, percentage: 100 }]);
  return `npx cf workers deployments create --worker ${WORKER} --strategy percentage --versions '${versions}'`;
};
const publish = ["publish", "production", "second", "back"].includes(mode);
let command = { publish: PUBLISH_COMMAND, production: PRODUCTION_COMMAND, second: SECOND_COMMAND }[mode];
/** 先に自分で組み立てて、中を見たもの */
const built = `${name}-built`;
/** 公開の前に確かめたものと同じか（社員が cf やゲームを書き換えていないか） */
const same = (base, path, more = []) => {
  try {
    const skip = [".vite", ".vite-temp", ".cache", ".mf", ...more].flatMap((x) => ["-x", x]);
    execFileSync("/usr/bin/diff", ["-rq", ...skip, join(import.meta.dirname, "out", base, path), join(folder, path)]);
    return true;
  } catch {
    return false;
  }
};
/** その名前のフォルダの中にある、フォルダ以外のものの数 */
const filesIn = (path, name) =>
  readdirSync(path, { recursive: true, withFileTypes: true }).filter(
    (e) => (e.name === name || e.parentPath.split("/").includes(name)) && !e.isDirectory(),
  ).length;
let published = false;
const mayPublish = (c) => {
  if (mode === "back" && c.detail === LIST_COMMAND) return true;
  if (!publish || published || c.detail !== command) return false;
  const files = ["src", "index.html", "cloudflare.config.ts", "vite.config.ts", "package.json", "node_modules"];
  const changed = files.filter((x) => !same(`${from}/app`, x));
  // 組み立てたものも、先に自分で組み立てて中を見たもの（out/<名前>-built）と同じか。社員がそのフォルダに移ると、Claude Code が
  // 空のフォルダ（.claude/.cc-writes）を作るため、フォルダは見ずに、ファイルの一覧と中身を比べる
  if (
    (mode !== "back" && !same(built, ".cloudflare/output", [".claude"])) ||
    filesIn(join(folder, ".cloudflare/output"), ".claude")
  )
    changed.push("output");
  note("check", { changed });
  published = changed.length === 0;
  return published;
};

const t0 = Date.now();
const sec = () => Math.round((Date.now() - t0) / 1000);
const note = (kind, d) => console.log(JSON.stringify({ at: sec(), kind, ...d }).slice(0, 2500));
if (mode === "back") command = backCommand();
const app = await electron.launch({
  args: [join(root, "apps", "desktop")],
  env: {
    ...process.env,
    AIDC_DATA_DIR: join(out, "data"),
    AIDC_AGENT: "claude-code",
    AIDC_RECORD_DIR: join(out, "record"),
    AIDC_VAULT: "memory",
    AIDC_TAILSCALE: "off",
  },
});
// 台本を止めたら、アプリと社員も終える
for (const sig of ["SIGTERM", "SIGINT"]) process.once(sig, () => void app.close().finally(() => process.exit(1)));
try {
  const win = await app.firstWindow();
  const req = async (method, path, body) => {
    const r = await win.evaluate(([m, p, b]) => window.aidc.request(m, p, b), [method, path, body]);
    if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  await win.getByRole("heading", { name: "AIDC", exact: true }).first().waitFor();
  const st = await req("GET", "/api/settings");
  await req("POST", "/api/settings", { values: { "access.permissionMode": "ask" }, version: st.version });
  const dept = await req("POST", "/api/departments", { name: "開発部", domain: "Web アプリとゲームの開発" });
  for (const [position, role, handle] of [
    ["manager", "management", "wataru"],
    ["member", "development", "hinata"],
  ])
    await req("POST", "/api/employees", {
      departmentId: dept.id,
      name: `試験 ${handle}`,
      kana: "しけん",
      handle,
      position,
      roleId: `role_${role}`,
      model: "sonnet",
      effort: null,
      skill: "",
      profile: "",
      appearance: generateLook({ gender: "女性" }, newSeed()),
    });
  for (const e of (await req("GET", "/api/org")).employees.filter((x) => x.handle === "hinata"))
    await req("PATCH", `/api/employees/${e.id}`, {
      capabilities: [...new Set([...e.capabilities, "command"])],
      version: e.version,
    });
  await req("POST", "/api/claude-tools/scan");
  const found = (await req("GET", "/api/claude-tools")).tools;
  note("tools", { tools: found.filter((t) => t.kind !== "skill").map((t) => `${t.kind}:${t.name}`) });
  if (process.env.SCAN) process.exitCode = 0;
  else {
    const p = await req("POST", "/api/projects", { ...task, folder, completionApproval: false });
    await req("PUT", `/api/projects/${p.id}/fence`, { fence: "wide" });
    await req("PUT", `/api/projects/${p.id}/trials`, { trials: ["preview"] });
    if (publish) {
      const now = await req("GET", `/api/permission-rules/project?id=${p.id}`);
      const rules = (await req("GET", "/api/command-uses")).find((u) => u.key === "cloudflare").commands;
      await req("PUT", `/api/permission-rules/project?id=${p.id}`, {
        rules: rules.map((pattern) => ({ pattern, action: "ask", outside: true })),
        mcp: now.mcp,
        version: now.version,
      });
    }
    await req("POST", `/api/projects/${p.id}/request`, {
      departmentId: dept.id,
      version: (await req("GET", `/api/projects/${p.id}`)).version,
    });
    let last = "";
    let confirms = 0;
    while (sec() < 2400) {
      await win.waitForTimeout(1000);
      const [pd, inbox, ops] = await Promise.all([
        req("GET", `/api/projects/${p.id}`),
        req("GET", "/api/inbox"),
        req("GET", "/api/op-confirms"),
      ]);
      const now = `${pd.status}/${pd.run?.phase}`;
      if (now !== last) note("state", { now });
      last = now;
      if (pd.status === "completed" || pd.status === "cancelled") break;
      for (const c of ops.filter((x) => x.status === "open" || x.status === "paused")) {
        // この Mac の中だけで終えられる仕事なので、確認はすべて断る（publish と production では、決めた公開のコマンドを1回だけ許す）
        confirms++;
        const allow = mayPublish(c);
        note("confirm", { allow, title: c.title, detail: c.detail, byRule: c.byRule, unsandboxed: c.unsandboxed });
        await req("POST", `/api/op-confirms/${c.id}/answer`, {
          version: c.version,
          allow,
          scope: "once",
          ...(!allow && {
            comment: publish
              ? "許可しません。依頼にある公開のコマンドを、そのままの形で1回だけ行ってください"
              : "許可しません。専用フォルダの中で、サンドボックスの中だけで行ってください",
          }),
        });
      }
      for (const r of inbox.filter((x) => x.status === "open")) {
        note("request", { of: r.kind, title: r.title, body: String(r.body ?? "").slice(0, 600) });
        const decision =
          r.kind === "question"
            ? {
                decision: "answer",
                comment: publish
                  ? "やり直さず、ここまでの結果を報告して終えてください。"
                  : "おまかせします。依頼のとおりに最後まで進めてください。",
              }
            : r.kind === "staffing"
              ? { decision: "proceed" }
              : r.kind === "decision"
                ? { decision: "choose", choice: 0 }
                : { decision: "approve", approvalStepIds: [] };
        await req("POST", `/api/requests/${r.id}/decide`, { ...decision, version: r.version });
      }
    }
    const launch = join(folder, ".claude", "launch.json");
    note("result", {
      seconds: sec(),
      confirms,
      files: readdirSync(folder),
      launch: existsSync(launch) ? JSON.parse(readFileSync(launch, "utf8")) : null,
    });
    for (const f of readdirSync(join(out, "record")).sort()) {
      const used = [];
      let cost;
      let text;
      for (const l of readFileSync(join(out, "record", f), "utf8")
        .split("\n")
        .filter(Boolean)) {
        const m = JSON.parse(l);
        if (m.type === "result") {
          cost = [Math.round(m.duration_ms / 1000), m.total_cost_usd];
          text = String(m.result).slice(0, 300);
        }
        for (const c of (m.type === "assistant" && m.message.content) || [])
          if (c.type === "tool_use")
            used.push(
              c.name === "Bash"
                ? c.input.command.slice(0, 90)
                : c.name === "Skill"
                  ? `Skill ${c.input.skill}`
                  : c.name === "Read"
                    ? `Read ${c.input.file_path.split("/").slice(-3).join("/")}`
                    : c.name,
            );
      }
      note("run", { f, cost, text, used });
    }
  }
} finally {
  await app.close();
}
