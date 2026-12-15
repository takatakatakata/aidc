import type { DatabaseSync } from "node:sqlite";
import { afterLabel, concurrentWith, describeSchedule, stepList } from "@aidc/shared";
import { githubConnection, githubEnabled } from "./connections.ts";
import { projectRefs } from "./library.ts";
import { renderer } from "./names.ts";
import { approvedServices, capabilitiesOf, capabilityLabel, capabilityList, deptAllowed } from "./permissions.ts";
import { currentPlan, employeeRows, parseDeps, projectRow, tasksOf } from "./queries.ts";
import { describeSteps, readySteps } from "./steps.ts";
import { all, one } from "./util.ts";

// 社員に渡す指示文を組み立てる。共通スキル → 個別スキル → 立場と道具の使い方 の順（要件定義書「共通スキルと個別スキル」）。

/** 書く言葉（共通スキルは編集できるため、AIDC の側でも必ず伝える） */
const LANGUAGE = "- 報告・申請・メッセージはすべて日本語で書きます。道具の結果や読んだ文が英語でも、日本語で書きます。";

/** GitHub の接続があるときの動き方（部長） */
const GITHUB_MANAGER = [
  "- GitHub の操作（push・PR・マージ・版の印）は、GitHub の権限を持つ社員に request_work で依頼します。",
  "- GitHub の操作には AIDC の安全装置が効きます（マージは試験が通った PR だけ、版の印は設定によりCEOの承認を待つ、公開リポジトリへの書き込みはCEOに知らせる）。計画書で承認された範囲の PR・マージ・版の印は、改めてCEOに可否を聞かずに進めます。",
  "- 版の印が「CEOの承認待ち」になったら、承認は受信箱でCEOに届いています。催促や確認の質問は出さずに待ちます。承認されると出来事として届くので、担当に同じ repo・tag で github_tag を呼び直すよう依頼します。",
  "- GitHub の状態（ブランチの最新の commit、試験やリリースの実行）は github_read（branch・runs など）で確かめます。",
];
/** GitHub の接続があるときの動き方（メンバー） */
const GITHUB_MEMBER = [
  "- sandbox の中のコマンドからは GitHub に通信できません（git fetch・ls-remote・push は使えない）。GitHub の状態は github_read で確かめ、送るときは github_push を使います。手元の git は commit とログの確認に使います。",
];
const githubLines = (db: DatabaseSync, lines: string[]) => (githubConnection(db) && githubEnabled(db) ? lines : []);

const STEP_STATUS: Record<string, string> = {
  pending: "未着手",
  in_progress: "作業中",
  awaiting_approval: "CEOの承認待ち",
  done: "完了",
};
const TASK_STATUS: Record<string, string> = {
  queued: "依頼済み（着手待ち）",
  running: "作業中",
  reported: "報告あり（確認待ち）",
  accepted: "受理",
  returned: "差し戻し",
  failed: "失敗",
  cancelled: "取消",
};
const PHASE: Record<string, string> = {
  planning: "計画書の作成",
  plan_review: "計画書のCEO確認待ち",
  running: "実行中",
  awaiting_approval: "承認段階のCEO確認待ち",
  completion_review: "完了のCEO承認待ち",
  completed: "完了",
  cancelled: "中止",
};

export function roleSkill(db: DatabaseSync, roleId: string) {
  return one<{ body: string; version: number }>(
    db,
    "SELECT s.body, s.version FROM role_skills s JOIN roles r ON r.id = s.role_id AND r.skill_version = s.version WHERE r.id = ?",
    roleId,
  );
}

function department(db: DatabaseSync, departmentId: string) {
  return one<{ name: string; domain: string; policy: string }>(
    db,
    "SELECT name, domain, policy FROM departments WHERE id = ?",
    departmentId,
  );
}

/** プロジェクトの参考資料（資料室）。他部署の資料は指定した版だけ読める */
function refDocsBlock(db: DatabaseSync, projectId: string) {
  const refs = projectRefs(db, projectId);
  if (!refs.length) return "";
  return [
    "参考資料（資料室。read_document で読む）：",
    ...refs.map((r) => `- 「${r.title}」（${r.place}・第${r.version}版）`),
  ].join("\n");
}

function projectBlock(db: DatabaseSync, projectId: string) {
  const p = projectRow(db, projectId);
  if (!p) return "";
  return [
    `プロジェクト名：${p.title}`,
    `内容：${p.body}`,
    `目標・合格条件：${p.goal}`,
    `完了承認：${p.completion_approval ? "必要（CEOの承認で完了）" : "不要（部長の報告で完了）"}`,
    p.schedule &&
      `定期プロジェクト：${describeSchedule(JSON.parse(p.schedule))}に同じ内容で新しい回を行います。前回までの回の成果物と実績書は資料室（list_documents）で読めます`,
    p.folder &&
      "作業場所：CEOが用意した専用フォルダ（いまのフォルダ）。既存のファイルが入っており、各回で同じフォルダを使います。依頼された範囲だけを変更します",
    p.refs && `参考資料：${p.refs}`,
    refDocsBlock(db, projectId),
    p.notes && `補足：${p.notes}`,
  ]
    .filter(Boolean)
    .join("\n");
}

export function managerSystem(db: DatabaseSync, employeeId: string, departmentId: string) {
  const people = employeeRows(db);
  const me = people.find((e) => e.id === employeeId);
  if (!me) throw new Error("部長が見つかりません");
  const dept = department(db, departmentId);
  const skill = roleSkill(db, me.role_id);
  const members = people.filter(
    (e) => e.department_id === departmentId && e.position === "member" && e.status === "active",
  );
  return {
    skillVersion: skill?.version,
    personalSkillVersion: me.skill_version,
    text: [
      skill?.body ?? "",
      "# 個別スキル",
      me.skill || "（なし）",
      "# あなたについて",
      `あなたは ${dept?.name ?? ""} の部長、${me.name}（@${me.handle}）です。CEOは @${people.find((e) => e.position === "ceo")?.handle}。`,
      `部署の担当領域：${dept?.domain ?? ""}`,
      `部署の方針：${dept?.policy ?? ""}`,
      "部署のメンバー：",
      ...members.map((m) => `- @${m.handle} ${m.name}（役割：${m.role_name}）${m.skill ? `：${m.skill}` : ""}`),
      "# AIDCでの動き方",
      "- 操作はAIDCの道具（mcp__aidc__ で始まる道具）で行います。メッセージは道具が部屋に投稿します。",
      "- 作業フォルダ（いまのフォルダ）にメンバーの成果物があります。Read・Glob・Grep で読めます。ファイルは書き換えません。",
      "- 1回の実行では、届いた出来事に対応したら終えます。メンバーの報告やCEOの判断は、次の出来事として届きます。",
      "- 計画書の各ステップの after には、先に終える必要があるステップの番号を書きます（省くと1つ前のステップのあと）。本当に待つ必要があるステップだけを書き、念のための待ちは入れません。互いに待つ必要のないステップは同時に進められます。同時に進みうるステップには、それぞれ書いてよい場所（area。作業フォルダの中のファイルかフォルダを「、」で区切る）を重ならないように書きます（書いていない・重なっている計画書は受け付けられません）。AIDC は、メンバーが場所の外に書き込むのを止めます。",
      "- 【いまの状況】の「いま依頼できるステップ」が複数あれば、1回の実行で続けて request_work で依頼します。報告は届いた順に1件ずつ確かめます。",
      "- 成果物の形式は仕事に合わせて選びます。文章はMarkdown（.md）が基本です。配色や形など見た目に関わる成果は、Markdownの説明に見本の図（.svg）を添えるよう依頼すると、CEOが資料室で見て確かめられます。",
      "- HTMLで動く成果（ゲームやWebページ）を確かめる作業（試験・表示の確認など）では、request_work で権限 browser（ブラウザでの確認）を渡します。メンバーは AIDC の道具 check_in_browser で Chrome で開き、操作して、エラーと画面の写しを確かめられます。sandbox の中のコマンドでは Chrome を起動できません。",
      ...githubLines(db, GITHUB_MANAGER),
      LANGUAGE,
      "- 最後に、今回したことを1〜2文で書いて終えます。",
    ].join("\n"),
  };
}

export function managerPrompt(db: DatabaseSync, runId: string, eventBody: string) {
  const r = one<{ project_id: string; phase: string }>(
    db,
    "SELECT project_id, phase FROM project_runs WHERE id = ?",
    runId,
  );
  if (!r) throw new Error("プロジェクトの回が見つかりません");
  const people = employeeRows(db);
  const handle = (id: string | null) => (id ? `@${people.find((e) => e.id === id)?.handle ?? "?"}` : "人員待ち");
  const plan = currentPlan(db, runId);
  const tasks = tasksOf(db, runId);
  const lines = [
    "【出来事】",
    eventBody,
    "",
    "【プロジェクト】",
    projectBlock(db, r.project_id),
    "",
    "【いまの状況】",
    `段階：${PHASE[r.phase] ?? r.phase}`,
  ];
  if (plan) {
    lines.push(
      `計画書：第${plan.revision}版（${{ submitted: "CEO確認待ち", approved: "承認済み", returned: "差し戻し" }[plan.status]}）`,
    );
    for (const s of plan.steps) {
      const t = tasks.filter((x) => x.stepId === s.id).at(-1);
      lines.push(
        `${s.seq}. ${s.title}（${handle(s.assigneeId)}）${STEP_STATUS[s.status] ?? s.status}・${afterLabel(s.after)}${s.area ? `・書いてよい場所：${s.area}` : ""}${s.workdir ? `・作業場所：${s.workdir}（作業用ブランチ ${s.branch}。報告のファイルはこのフォルダの中）` : s.branch ? `・作業用ブランチ：${s.branch}` : ""}${s.needsApproval ? "・CEOの承認が必要" : ""}${s.returnCount ? `・差し戻し${s.returnCount}回` : ""}${t ? `／依頼：${TASK_STATUS[t.status]}（${t.attempt}回目）` : ""}`,
      );
    }
    if (plan.status === "approved" && r.phase !== "completed" && r.phase !== "cancelled") {
      const { ready, staffing } = readySteps(plan);
      const working = plan.steps.filter((s) => s.status === "in_progress");
      lines.push(
        `いま依頼できるステップ：${ready.length ? describeSteps(db, ready) : "なし"}${staffing.length ? `（${stepList(staffing.map((s) => s.seq))}は人員待ち）` : ""}`,
        `作業中のステップ：${working.length ? describeSteps(db, working) : "なし"}`,
      );
    }
  } else {
    lines.push("計画書：まだありません");
  }
  const run = one<{ department_id: string }>(db, "SELECT department_id FROM project_runs WHERE id = ?", runId);
  if (run) {
    const list = (cs: string[]) => (cs.length ? cs.map(capabilityLabel).join("、") : "なし");
    const apps = approvedServices(db, runId);
    const dept = one<{ manager_id: string | null }>(
      db,
      "SELECT manager_id FROM departments WHERE id = ?",
      run.department_id,
    );
    const staff = all<{ id: string; handle: string }>(
      db,
      "SELECT id, handle FROM employees WHERE department_id = ? AND position = 'member' AND dismissed_at IS NULL ORDER BY created_at",
      run.department_id,
    );
    lines.push(
      "",
      "【権限】（部署の権限は部員全員、社員の権限はその社員、プロジェクトの権限はこのプロジェクトの間だけ使える。あなたは権限を渡せず、足りなければCEOに依頼する）",
      `部署の権限：${list(deptAllowed(db, run.department_id))}`,
      `あなたが使える道具：作業フォルダの読み取り${capabilitiesOf(db, {
        employeeId: dept?.manager_id ?? "",
        departmentId: run.department_id,
        runId,
        manager: true,
      })
        .map((c) => `、${capabilityLabel(c)}`)
        .join("")}`,
      ...staff.map(
        (m) =>
          `@${m.handle} が使える権限：${list(capabilitiesOf(db, { employeeId: m.id, departmentId: run.department_id, runId }))}`,
      ),
      `承認済みの利用申請（外部サービスの閲覧）：${apps.length ? apps.map((a) => `${a.service}（service:${a.service}、承認範囲：${a.approvedScope ?? ""}）`).join("、") : "なし"}`,
    );
    const pending = all<{ seq: number; handle: string; capability: string; status: string }>(
      db,
      `SELECT s.seq, e.handle, p.capability, p.status FROM permission_requests p
         JOIN tasks t ON t.id = p.task_id JOIN plan_steps s ON s.id = t.step_id JOIN employees e ON e.id = p.requester_id
        WHERE p.run_id = ? AND p.status IN ('open', 'escalated') ORDER BY p.created_at`,
      runId,
    );
    for (const p of pending) {
      lines.push(
        `権限の申請：ステップ${p.seq}の @${p.handle} が「${capabilityLabel(p.capability)}」を申請（${p.status === "open" ? "あなたの確認待ち" : "CEOの決裁待ち"}）`,
      );
    }
    const staffing = one<{ data: string }>(
      db,
      "SELECT data FROM ceo_requests WHERE run_id = ? AND kind = 'staffing' AND status = 'open'",
      runId,
    );
    if (staffing) {
      const d = JSON.parse(staffing.data) as { role?: string; steps?: number[] };
      lines.push(
        `人員の追加依頼：役割「${d.role ?? ""}」${d.steps?.length ? `（ステップ${d.steps.join("・")}）` : ""}をCEOに依頼中（CEOの対応待ち）`,
      );
    }
    const members = people.filter(
      (e) => e.department_id === run.department_id && e.position === "member" && e.status === "active",
    );
    lines.push(
      `部署のメンバー：${members.length ? members.map((e) => `@${e.handle}（${e.role_name}）`).join("、") : "いません"}`,
    );
  }
  return lines.join("\n");
}

/**
 * 部長の会話を新しくするときの引き継ぎ。【いまの状況】（計画・依頼・権限）に加えて、
 * 部屋の最近のやり取り、作った資料、CEOへの未対応の依頼を AIDC の記録から渡す
 */
export function managerHandover(db: DatabaseSync, runId: string) {
  const cut = (t: string, n = 300) => (t.length > n ? `${t.slice(0, n)}…` : t);
  const messages = all<{ name: string; handle: string; kind: string; body: string }>(
    db,
    `SELECT e.name, e.handle, m.kind, m.body FROM messages m JOIN employees e ON e.id = m.sender_id
      WHERE m.run_id = ? ORDER BY m.created_at DESC, m.rowid DESC LIMIT 20`,
    runId,
  ).reverse();
  const docs = all<{ title: string; kind: string; version: number }>(
    db,
    `SELECT d.title, d.kind, max(v.version) AS version FROM documents d JOIN document_versions v ON v.document_id = d.id
      WHERE d.run_id = ? GROUP BY d.id ORDER BY d.created_at`,
    runId,
  );
  const open = all<{ kind: string; title: string }>(
    db,
    "SELECT kind, title FROM ceo_requests WHERE run_id = ? AND status = 'open' ORDER BY created_at",
    runId,
  );
  const show = renderer(db);
  return [
    "【引き継ぎ】",
    "これまでの会話が長くなったため、新しい会話で続けます。経緯は下の記録と【いまの状況】のとおりです。資料の中身は作業フォルダと資料室で確かめてください。",
    "",
    "最近のやり取り（古い順）：",
    ...(messages.length
      ? messages.map((m) => `- ${m.name}（@${m.handle}）：${cut(show(m.body).replace(/\s+/g, " "))}`)
      : ["- なし"]),
    "",
    "作った資料：",
    ...(docs.length ? docs.map((d) => `- ${d.title}（第${d.version}版）`) : ["- なし"]),
    "",
    "CEOへの未対応の依頼：",
    ...(open.length ? open.map((o) => `- ${show(o.title)}`) : ["- なし"]),
    "",
    "",
  ].join("\n");
}

export function memberSystem(db: DatabaseSync, employeeId: string, departmentId: string) {
  const people = employeeRows(db);
  const me = people.find((e) => e.id === employeeId);
  if (!me) throw new Error("メンバーが見つかりません");
  const dept = department(db, departmentId);
  const skill = roleSkill(db, me.role_id);
  const manager = people.find((e) => e.department_id === departmentId && e.position === "manager");
  return {
    skillVersion: skill?.version,
    personalSkillVersion: me.skill_version,
    text: [
      skill?.body ?? "",
      "# 個別スキル",
      me.skill || "（なし）",
      "# あなたについて",
      `あなたは ${dept?.name ?? ""} のメンバー、${me.name}（@${me.handle}、役割：${me.role_name}）です。部長は ${manager ? `${manager.name}（@${manager.handle}）` : "未定"}。`,
      `部署の方針：${dept?.policy ?? ""}`,
      "# AIDCでの動き方",
      "- 作業フォルダ（いまのフォルダ）の中で作業します。成果物はこのフォルダにファイルとして保存します。",
      "- 終わったら、AIDCの道具 submit_report（mcp__aidc__submit_report）で部長に報告します。",
      "- 資料室では、Markdown（.md）は整形して表示され、色の番号（#RRGGBB）には色見本が付きます。図（.svg）は絵として表示されます。HTMLは文字のまま表示されます。",
      "- 配色や形など見た目に関わる成果は、Markdownの説明に加えて見本の図（.svg）も作って提出すると、CEOが見て確かめられます。図にはスクリプトや外部のファイル・フォントの読み込みを入れず、viewBox を付けます。",
      "- HTMLで動く成果（ゲームやWebページ）は、権限「ブラウザでの確認」があれば、AIDC の道具 check_in_browser（mcp__aidc__check_in_browser）で Chrome で開き、キー操作・クリック・待ち時間・画面の写しを使って確かめられます。sandbox の中のコマンドで Chrome を起動しようとしないでください（起動できません）。",
      ...githubLines(db, GITHUB_MEMBER),
      LANGUAGE,
    ].join("\n"),
  };
}

export function memberPrompt(db: DatabaseSync, taskId: string) {
  const t = one<{
    run_id: string;
    step_id: string;
    instruction: string;
    attempt: number;
    grants: string;
    assignee_id: string;
    department_id: string;
  }>(
    db,
    `SELECT t.run_id, t.step_id, t.instruction, t.attempt, t.grants, t.assignee_id, r.department_id
       FROM tasks t JOIN project_runs r ON r.id = t.run_id WHERE t.id = ?`,
    taskId,
  );
  if (!t) throw new Error("作業が見つかりません");
  const r = one<{ project_id: string }>(db, "SELECT project_id FROM project_runs WHERE id = ?", t.run_id);
  const s = one<{
    seq: number;
    title: string;
    deliverable: string;
    check_method: string;
    area: string;
    plan_id: string;
  }>(db, "SELECT seq, title, deliverable, check_method, area, plan_id FROM plan_steps WHERE id = ?", t.step_id);
  // 同時に進みうる、まだ終わっていないほかのステップの場所（M13 段階C）
  const planSteps = all<{ seq: number; title: string; depends_on: string; area: string; status: string }>(
    db,
    "SELECT seq, title, depends_on, area, status FROM plan_steps WHERE plan_id = ? ORDER BY seq",
    s?.plan_id ?? "",
  );
  const flow = planSteps.map((x) => ({ seq: x.seq, after: parseDeps(x.depends_on) }));
  const others = s
    ? concurrentWith(s.seq, flow)
        .map((n) => planSteps.find((x) => x.seq === n))
        .filter((x) => x && x.status !== "done" && x.area)
    : [];
  return [
    "【部長からの依頼】",
    t.instruction,
    "",
    `【ステップ】${s?.seq}. ${s?.title}（${t.attempt}回目）`,
    `成果物：${s?.deliverable}`,
    `確認方法：${s?.check_method}`,
    ...(s?.area
      ? [
          `書いてよい場所：${s.area}（この場所の外への書き込みは AIDC が止めます。外を変える必要があれば report_blocker で部長に知らせます）`,
          ...(others.length
            ? [
                `同時に進むほかのステップ：${others.map((x) => `ステップ${x?.seq}「${x?.title}」（${x?.area}）`).join("、")}。これらの場所はほかのメンバーが書いています`,
              ]
            : []),
        ]
      : []),
    "",
    "【使える権限】",
    `作業フォルダのファイルの読み書き${capabilitiesOf(db, {
      employeeId: t.assignee_id,
      departmentId: t.department_id,
      runId: t.run_id,
      extra: capabilityList(t.grants),
    })
      .map((c) => `、${capabilityLabel(c)}`)
      .join("")}`,
    "ほかの道具が要るときは、request_permission で部長に申請します（web、command、browser、service:<名前>）。",
    "",
    "【プロジェクト】",
    r ? projectBlock(db, r.project_id) : "",
  ].join("\n");
}
