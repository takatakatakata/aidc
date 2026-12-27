import {
  type ChromeSetupView,
  type ExpoAccountView,
  GITHUB_LEVEL_LABEL,
  type GithubConnectionView,
  type IosStatus,
  type SafetyDevice,
  splitGithubCapability,
} from "@aidc/shared";
import { useId, useState } from "react";
import { useLive } from "./api.ts";
import { CompanyTools, toolNamesOf } from "./ClaudeTools.tsx";
import { useApp } from "./context.tsx";
import { capabilityLabel } from "./labels.ts";
import { Field } from "./Projects.tsx";
import type { TabProps } from "./Settings.tsx";
import { Notice } from "./ui.tsx";

// 設定 › アクセス権限（要件「設定 › アクセス権限」）：AIDC の機能のうち、社員の作業がどこまで届くかを決めるもの。
// 専用フォルダに選べる場所、AIDC の道具を渡す操作と接続のオン・オフ、外部への送信と送信先（Q114）、安全装置（Q113）。
// 外部ツールの準備と接続（Chrome・iOS シミュレーター・Xcode と iPhone・Godot・Unity・GitHub・Expo）は設定 › 外部ツール（v0.117）。
// Claude Code 自体の設定（権限モード、サンドボックス、道具、Web とコマンド）は設定 › Claude Code（v0.108）。
// 社員の権限は人事 › 部署の管理と社員の詳細で扱う（Q110・Q121）

// Claude Code のツール（WebSearch・WebFetch・Bash・UltraCode）を渡す操作（設定 › Claude Code）
const CLAUDE_CODE_CAPS = [
  ["web", "WebSearch・WebFetch", "Claude Code の WebSearch と WebFetch で、検索サービスで調べ、Webのページを読む"],
  [
    "command",
    "Bash",
    "Claude Code の Bash で、作業フォルダの中のコマンドをサンドボックスの中で実行する。どこへ書け、どこへ通信できるかは、下のサンドボックスで決まる",
  ],
  [
    "ultracode",
    "UltraCode",
    "社員が1回の作業の中で、Claude Code の Workflow でサブエージェントを並列に動かせるようにします。サブエージェントは社員と同じ道具・書いてよい場所の中で動きます。利用枠を多く使います。オンにしたあと、人事で社員に付けます。規模は設定 › 実行管理で決めます",
  ],
] as const;

// AIDC の道具を渡す操作と接続（設定 › アクセス権限）。GitHub は接続した外部ツール（Q112）。準備と接続の設定は設定 › 外部ツール
const AIDC_CAPS = [
  ["browser", "ブラウザでの確認", "作ったページや画面を、AIDC が Chrome で開いて確かめる"],
  [
    "ios",
    "iOS での確認",
    "社員が Expo で作った iPhone・iPad のアプリを、AIDC が iOS シミュレーターで開いて確かめる。端末は毎回使い捨てで、別のサンドボックスで閉じ込め、その社員のサーバーだけを開く。Bash と合わせて使い、サンドボックスが「広い」かサンドボックスなしのプロジェクトで使える",
  ],
  [
    "github",
    "GitHub",
    "リポジトリを読み、作業用ブランチへの push と PR、試験が通った PR のマージ、版の印（リリース）を行う。操作は AIDC が sandbox の外で行い、トークンはAIに見せない",
  ],
] as const;

const CAPS = [...CLAUDE_CODE_CAPS, ...AIDC_CAPS];

export const foldersOf = (v: string): string[] => {
  try {
    const list = JSON.parse(v) as unknown;
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};

export const foldersText = (v: string) => {
  const list = foldersOf(v);
  return list.length ? list.join("、") : "制限しない";
};

export const capabilitiesText = (v: string) => {
  const on = v.split(",").filter(Boolean);
  return on.length
    ? CAPS.filter(([k]) => on.includes(k))
        .map(([, label]) => label)
        .join("、")
    : "なし";
};

/** 設定 › Claude Code のうち、社員に渡す Claude Code の設定（v0.108） */
export function ClaudeCodeSettings({ value, set }: TabProps) {
  return (
    <>
      <Capabilities value={value} set={set} list={CLAUDE_CODE_CAPS} />
      <PermissionMode value={value} set={set} />
      <FenceSetting value={value} set={set} />
      <CompanyTools />
    </>
  );
}

export function AccessTab({ value, set, go }: TabProps & { go(tab: "tools"): void }) {
  return (
    <>
      <Folders value={value} set={set} />
      <Capabilities value={value} set={set} list={AIDC_CAPS} go={go} />
      <External value={value} set={set} />
      <Safety />
    </>
  );
}

/** 権限モード（Q123）：社員が範囲の外の操作をしようとしたときに、だれが判断するか */
export const PERMISSION_MODES = [
  [
    "auto",
    "auto（分類器が判断）",
    "Claude Code の分類器が操作を1つずつ判断し、危ないものだけを止めます。続けて止められた操作と、サンドボックスの外で動かす操作はCEOに確認します。分類器の分の利用枠を使います。",
  ],
  ["ask", "Manual（毎回CEOに聞く）", "範囲の外の操作は、すべてCEOに確認します。"],
] as const;

export const permissionModeText = (v: string) => PERMISSION_MODES.find(([k]) => k === v)?.[1] ?? v;

function PermissionMode({ value, set }: TabProps) {
  const id = useId();
  const policyId = useId();
  const mode = value("access.permissionMode");
  const cur = PERMISSION_MODES.find(([k]) => k === mode);
  return (
    <section className="section">
      <h3>権限プロンプト</h3>
      <p className="muted">
        部長とメンバーが、許されていない操作（作業フォルダの外への書き込み、サンドボックスの外でのコマンドなど）をしようとしたときの扱いです。断らずに受信箱へ確認を出し、社員は返事を30分まで待ちます。過ぎたら作業を区切り、答えると続きから再開します。プロジェクトごとに変えられます。
      </p>
      <Field label="権限モード" id={id} help={cur?.[2]}>
        <div className="seg">
          {PERMISSION_MODES.map(([v, label]) => (
            <button
              key={v}
              type="button"
              className={mode === v ? "active" : ""}
              aria-pressed={mode === v}
              onClick={() => set("access.permissionMode", v)}
            >
              {label}
            </button>
          ))}
        </div>
      </Field>
      <Field
        label="auto モードの拒否ルール"
        id={policyId}
        help="auto モードの分類器に必ず止めさせることを1行に1つ書きます（例：本番のデータベースに触らない）。止めた操作は社員に返り、続けば確認が届きます。"
      >
        <textarea
          id={policyId}
          className="wide-input"
          value={value("access.policy")}
          onChange={(e) => set("access.policy", e.target.value)}
          placeholder="外部のサービスにデータを送らない"
        />
      </Field>
    </section>
  );
}

/** サンドボックス（Q124）：社員のコマンドを閉じ込める範囲。会社全体の既定はサンドボックス「作業フォルダだけ」かサンドボックス「広い」で、サンドボックスなしはプロジェクトごとに選ぶ */
export const FENCES = [
  [
    "standard",
    "作業フォルダだけ",
    "コマンドが書けるのは作業フォルダだけで、通信もサーバーの待ち受けもできません。ライブラリを入れるなど通信が要るときは、社員が許可するドメインの追加をし、CEOに確認が届きます（「このプロジェクトでは今後も」で許すと、そのドメインへの通信は、コマンドが違っても次から確認なしで通ります）。サーバーが要る確かめ方と iOS での確認は使えません。",
  ],
  [
    "wide",
    "広い",
    "コマンドは、ホームフォルダ・Homebrew・アプリケーションのフォルダ・Mac の一時フォルダにも書け、どこへでも通信でき、この Mac の中でサーバーを立てられます。npm・pip などのライブラリは確認なしで入れられます（Homebrew での導入は、サンドボックスの外の実行としてCEOに確認が届きます）。あなたの書類などを書き換えること、どこへでも送ることもできます。",
  ],
  [
    "none",
    "サンドボックスなし",
    "コマンドをサンドボックスの外で動かします。守りは権限モードだけになります（Manual では、コマンドのたびに確認が届きます）。",
  ],
] as const;

export const fenceText = (v: string) => FENCES.find(([k]) => k === v)?.[1] ?? v;

/** どのサンドボックスでも（サンドボックスなしを除く）守るもの */
export const FENCE_KEEPS =
  "どのサンドボックスでも、AIDC の合言葉と保存データ、ほかのプロジェクトのフォルダ、ログイン情報の置き場（~/.ssh・キーチェーンなど）は、社員のコマンドに読ませません。サンドボックス「広い」でも、AIDC 本体、Claude Code の設定、シェルの起動ファイルには書かせません。サンドボックスの外で実行する指定は、いつもCEOに確認します。";

function FenceSetting({ value, set }: TabProps) {
  const id = useId();
  const fence = value("access.fence");
  const cur = FENCES.find(([k]) => k === fence);
  return (
    <section className="section">
      <h3>サンドボックス</h3>
      <p className="muted">
        Bash
        の権限を持つ部長とメンバーのコマンドを、どこまで閉じ込めるかです。プロジェクトごとに変えられ、サンドボックスなしはプロジェクトの詳細でだけ選べます。
        {FENCE_KEEPS}
      </p>
      <Field label="会社全体の既定" id={id} help={cur?.[2]}>
        <div className="seg">
          {FENCES.filter(([k]) => k !== "none").map(([v, label]) => (
            <button
              key={v}
              type="button"
              className={fence === v ? "active" : ""}
              aria-pressed={fence === v}
              onClick={() => set("access.fence", v)}
            >
              {label}
            </button>
          ))}
        </div>
      </Field>
    </section>
  );
}

/** スマホ・タブレット：権限モードを「Manual（毎回CEOに聞く）」に狭めることだけできる */
export function PermissionStop({ value, set }: TabProps) {
  const id = useId();
  const fenceId = useId();
  const mode = value("access.permissionMode");
  const fence = value("access.fence");
  return (
    <section className="section">
      <h3>権限プロンプト</h3>
      <Field
        label="権限モード"
        id={id}
        help="異変に気づいたときは、Manual（毎回CEOに聞く）にできます。auto に戻すのはPCで行います。"
      >
        <div className="seg">
          {PERMISSION_MODES.map(([v, label]) => (
            <button
              key={v}
              type="button"
              className={mode === v ? "active" : ""}
              aria-pressed={mode === v}
              disabled={v !== "ask" && mode !== v}
              title={v !== "ask" && mode !== v ? "auto に戻すのはPCで行います" : undefined}
              onClick={() => set("access.permissionMode", v)}
            >
              {label}
            </button>
          ))}
        </div>
      </Field>
      <Field
        label="サンドボックス"
        id={fenceId}
        help="異変に気づいたときは、サンドボックス「作業フォルダだけ」に狭められます。サンドボックス「広い」に戻すのはPCで行います。"
      >
        <div className="seg">
          {FENCES.filter(([k]) => k !== "none").map(([v, label]) => (
            <button
              key={v}
              type="button"
              className={fence === v ? "active" : ""}
              aria-pressed={fence === v}
              disabled={v !== "standard" && fence !== v}
              title={v !== "standard" && fence !== v ? "サンドボックス「広い」に戻すのはPCで行います" : undefined}
              onClick={() => set("access.fence", v)}
            >
              {label}
            </button>
          ))}
        </div>
      </Field>
    </section>
  );
}

function Folders({ value, set }: TabProps) {
  const list = foldersOf(value("access.folders"));
  const pick = window.aidc?.pickFolder;
  const [error, setError] = useState<string>();
  const save = (next: string[]) => set("access.folders", JSON.stringify(next));
  const add = async () => {
    setError(undefined);
    const path = await pick?.();
    if (!path) return;
    if (list.includes(path)) {
      setError("このフォルダはすでに登録しています");
      return;
    }
    save([...list, path]);
  };
  return (
    <section className="section">
      <h3>専用フォルダに選べる場所</h3>
      <p className="muted">
        プロジェクトの専用フォルダ（AIが成果物を書き込むPCのフォルダ）を、登録した場所の中に限ります。ここに登録しただけでは、社員は書き込めません。書けるのは、プロジェクトで選んだ専用フォルダの中だけです。登録がなければ、AIDCのデータ領域・ドライブ・ホームフォルダそのもの以外を選べます。登録した場所の外にある専用フォルダのプロジェクトは、実行の時点で止めて理由を示します。
      </p>
      <Notice text={error} />
      {list.length > 0 ? (
        <ul className="plain-list">
          {list.map((f) => (
            <li key={f}>
              <span className="path">{f}</span>
              <button
                type="button"
                className="btn sm"
                aria-label={`${f}の登録を外す`}
                onClick={() => save(list.filter((x) => x !== f))}
              >
                外す
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">登録していません（制限しない）</p>
      )}
      <div className="btns">
        <button type="button" className="btn" disabled={!pick} onClick={() => void add()}>
          場所を加える
        </button>
        {!pick && <span className="muted">PCのアプリで選びます</span>}
      </div>
    </section>
  );
}

function Capabilities({
  value,
  set,
  list,
  go,
}: TabProps & { list: typeof CLAUDE_CODE_CAPS | typeof AIDC_CAPS; go?(tab: "tools"): void }) {
  const on = value("access.capabilities").split(",").filter(Boolean);
  const id = useId();
  const gh = useLive<GithubConnectionView>("/api/connections/github", ["settings"]);
  const { org, nav } = useApp();
  // ここで選んだだけではだれも使えないため、持っている人数を示す（Q121）
  const staff = (org?.employees ?? []).filter(
    (e) => !e.dismissed && (e.position === "manager" || e.position === "member"),
  );
  const holders = (k: string) =>
    staff.filter((e) => e.capabilities.some((c) => (k === "github" ? splitGithubCapability(c) : c === k))).length;
  const hasDept = org?.departments.some((d) => !d.dissolved);
  const toggle = (k: string, checked: boolean) =>
    set(
      "access.capabilities",
      CAPS.map(([c]) => c)
        .filter((c) => (c === k ? checked : on.includes(c)))
        .join(","),
    );
  return (
    <section className="section">
      <h3>{list === CLAUDE_CODE_CAPS ? "Claude Code の操作" : "AIDC の操作と接続"}</h3>
      <p className="muted">
        {list === CLAUDE_CODE_CAPS
          ? "社員に Claude Code のツール（WebSearch・WebFetch・Bash・UltraCode）を渡す操作の、アプリ全体のオン・オフです。"
          : "社員に AIDC の道具を渡す操作と、接続した外部ツールの、アプリ全体のオン・オフです。"}
        外した操作は、社員・プロジェクトの権限にあっても使わせず、権限の追加の依頼も受け付けません。権限の設定は書き換えないため、ここで戻せば元どおり使えます。
      </p>
      <div className="cap-hand">
        <p>ここで選んだだけでは、だれも使えません。使う社員にも持たせます。</p>
        {hasDept && (
          <button type="button" className="btn sm" onClick={() => nav.open({ kind: "dept", caps: true })}>
            部長とメンバーの権限を開く
          </button>
        )}
      </div>
      <ul className="cap-list">
        {list.map(([k, label, what]) => (
          <li key={k}>
            <label className="cap-row">
              <input
                type="checkbox"
                className="chk"
                checked={on.includes(k)}
                aria-describedby={`${id}-${k}`}
                onChange={(e) => toggle(k, e.target.checked)}
              />
              <span className="cap-name">{label}</span>
            </label>
            {on.includes(k) && org && (
              <span className={holders(k) ? "cap-holders" : "cap-holders none"}>
                {holders(k) ? `${holders(k)}名が持っています` : "持っている社員はいません"}
              </span>
            )}
            <div id={`${id}-${k}`} className="cap-what">
              {what}
              {k === "github" && !on.includes(k) && gh.data?.registered && (
                <div>トークンと設定は残しています。選び直すと元どおり使えます。</div>
              )}
            </div>
            {k === "ios" && on.includes(k) && !on.includes("command") && (
              <div className="cap-what">
                {capabilityLabel("command")}も選ぶと使えます（社員のサーバーを立てるために要ります）。
              </div>
            )}
            {go && on.includes(k) && (k === "browser" || k === "ios" || k === "github") && (
              <CapReady k={k} go={() => go("tools")} />
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** 選んだ操作の準備ができていないときに、足りないことを1行で示し、設定 › 外部ツールへ案内する */
function CapReady({ k, go }: { k: "browser" | "ios" | "github"; go(): void }) {
  const chrome = useLive<ChromeSetupView>(k === "browser" ? "/api/connections/chrome" : null, ["settings"]);
  const ios = useLive<IosStatus>(k === "ios" ? "/api/ios" : null, ["settings"]);
  const gh = useLive<GithubConnectionView>(k === "github" ? "/api/connections/github" : null, ["settings"]);
  const missing =
    k === "browser"
      ? chrome.data && !chrome.data.found && "Chrome が見つかりません。"
      : k === "ios"
        ? ios.data && !ios.data.ready && "Xcode・iOS のシミュレーター・操作の道具・Expo Go のどれかが足りません。"
        : gh.data &&
          (!gh.data.registered
            ? "接続を登録していません。"
            : gh.data.status.ok === false && "接続を確かめられませんでした。");
  if (!missing) return null;
  return (
    <div className="cap-ready">
      <span>{missing}</span>
      <button type="button" className="btn sm" onClick={go}>
        外部ツールで準備する
      </button>
    </div>
  );
}

export const EXTERNAL_LEVELS = [
  [
    "all",
    "権限のとおり",
    "社員・プロジェクトの権限とサンドボックスのとおりに、WebSearch・WebFetch、コマンドの通信、Claude Code の MCP・プラグイン、接続を使わせます。",
  ],
  [
    "read",
    "読むだけにする",
    "接続をすべて「読む」の段階に下げ、書く・送る操作を止めます。Claude Code の MCP・プラグインは使わせず、サンドボックス「広い」・サンドボックスなしも「作業フォルダだけ」と同じ通信先にします（許可するドメインの追加は、CEOの確認で許せます）。WebSearch・WebFetch は使えます。",
  ],
  [
    "none",
    "すべて止める",
    "WebSearch・WebFetch、Claude Code の MCP・プラグイン、接続、コマンドの外への通信（許可するドメインの追加も）をすべて止めます。iOS での確認は、端末が外へ送れないため使えます。作業中の社員は送信の道具が断られ、部長に報告します。",
  ],
] as const;

export const externalText = (v: string) => EXTERNAL_LEVELS.find(([k]) => k === v)?.[1] ?? v;

function External({ value, set }: TabProps) {
  const id = useId();
  const gh = useLive<GithubConnectionView>("/api/connections/github", ["settings", "org"]);
  const expo = useLive<ExpoAccountView>("/api/connections/expo", ["settings"]);
  const web = value("access.capabilities").split(",").includes("web");
  const github = value("access.capabilities").split(",").includes("github");
  const command = value("access.capabilities").split(",").includes("command");
  const wide = value("access.fence") !== "standard";
  const ccTools = toolNamesOf(value("access.claudeTools")).filter((n) => !n.startsWith("skill:"));
  const external = value("access.external");
  const cur = EXTERNAL_LEVELS.find(([k]) => k === external);
  return (
    <section className="section">
      <h3>外部への送信</h3>
      <Field
        label="送ってよい範囲"
        id={id}
        help={`${cur?.[2] ?? ""}どれを選んでも権限の設定は消さず、「権限のとおり」に戻せばそのまま使えます。止める・下げる操作はスマホ・タブレットからもでき、広げる操作はPCでだけ行えます。`}
      >
        <div className="seg">
          {EXTERNAL_LEVELS.map(([v, label]) => (
            <button
              key={v}
              type="button"
              className={external === v ? "active" : ""}
              aria-pressed={external === v}
              onClick={() => set("access.external", v)}
            >
              {label}
            </button>
          ))}
        </div>
      </Field>
      <h4 className="sub-h">送信先</h4>
      <table className="t">
        <thead>
          <tr>
            <th>送信先</th>
            <th>送るもの</th>
            <th>使う条件</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Anthropic（Claude Code の推論）</td>
            <td>AIへの指示、作業に使う資料・作業フォルダの内容、コマンドの結果</td>
            <td>AIを動かすとき（常に）</td>
          </tr>
          {expo.data?.registered && (
            <tr>
              <td>
                Expo<span className="muted">（アカウント：{expo.data.account}）</span>
              </td>
              <td>iPhone 用に組み立てたアプリ（プロジェクトの詳細の「iPhone に届ける」）</td>
              <td>
                {external === "all"
                  ? "CEOが届けるときだけ（毎回、送るものを示して承認を求める）。社員は使えない"
                  : "使わない（外部への送信を止めています）。公開をやめることはできる"}
              </td>
            </tr>
          )}
          <tr>
            <td>実機（iPhone・iPad）で動かすアプリの通信先</td>
            <td>部署がプロジェクトの「実機での確かめ」で動かすアプリが送るもの（Mac のサンドボックスで囲めない）</td>
            <td>
              {external === "all"
                ? "CEO が端末を選んだプロジェクトの部長とメンバー"
                : "使わない（「権限のとおり」のときだけ使えます）"}
            </td>
          </tr>
          <tr>
            <td>検索サービスとWebのページ</td>
            <td>検索の言葉、開くページのアドレス</td>
            <td>
              {external === "none"
                ? "使わない（外部への送信を止めています）"
                : web
                  ? "社員・プロジェクトの権限に「WebSearch・WebFetch」がある社員"
                  : "使わない（実行できる操作で外しています）"}
            </td>
          </tr>
          <tr>
            <td>コマンドの通信先（サンドボックスによる）</td>
            <td>入れるライブラリの名前と版など、コマンドが送るもの</td>
            <td>
              {external === "none"
                ? "使わない（外部への送信を止めています）"
                : !command
                  ? "使わない（実行できる操作で外しています）"
                  : external === "all" && wide
                    ? "Bash を持つ社員。サンドボックス「広い」とサンドボックスなしのプロジェクトではどこへでも、サンドボックス「作業フォルダだけ」のプロジェクトではCEOが確認で許した通信先だけ"
                    : "Bash を持つ社員。CEOが確認で許した通信先だけ"}
            </td>
          </tr>
          {ccTools.length > 0 && (
            <tr>
              <td>
                Claude Code の MCP・プラグインの相手
                <span className="muted">（{ccTools.map(capabilityLabel).join("、")}）</span>
              </td>
              <td>道具ごとに、その道具が送るもの</td>
              <td>
                {external === "all"
                  ? "道具を付けた社員（設定 › Claude Code・役割・社員で付ける）"
                  : "使わない（「権限のとおり」のときだけ使えます）"}
              </td>
            </tr>
          )}
          {(gh.data?.repos ?? []).map((r) => {
            const holders = (gh.data?.holders ?? []).flatMap((h) => {
              const g = splitGithubCapability(h.capability);
              return g && g.repo === r.repo ? [`${h.name}（${GITHUB_LEVEL_LABEL[g.level]}）`] : [];
            });
            return (
              <tr key={r.repo}>
                <td>GitHub（{r.repo}）</td>
                <td>
                  {external === "read" || r.max === "read"
                    ? "読む要求だけ"
                    : "push する変更、PR、課題や PR への書き込み"}
                  {external !== "read" && r.max === "main" && "、PR のマージ"}
                  {external !== "read" && r.max === "release" && "、PR のマージ、版の印"}
                </td>
                <td>
                  {external === "none"
                    ? "使わない（外部への送信を止めています）"
                    : !github
                      ? "使わない（実行できる操作で外しています）"
                      : holders.length
                        ? `${holders.join("、")}。上限は「${GITHUB_LEVEL_LABEL[r.max]}」${external === "read" ? "（いまは読むだけ）" : ""}`
                        : "権限を持つ社員はいません"}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

/** スマホ・タブレットから外部への送信を止める・下げる（広げるのはPCだけ。Q114） */
export function ExternalStop({ value, set }: TabProps) {
  const id = useId();
  const external = value("access.external");
  const level = EXTERNAL_LEVELS.findIndex(([k]) => k === external);
  return (
    <section className="section">
      <h3>外部への送信</h3>
      <Field
        label="送ってよい範囲"
        id={id}
        help="異変に気づいたときは、ここで止められます。下げる・止める操作はこの端末からでき、広げる操作はPCで行います。"
      >
        <div className="seg">
          {EXTERNAL_LEVELS.map(([v, label], i) => (
            <button
              key={v}
              type="button"
              className={external === v ? "active" : ""}
              aria-pressed={external === v}
              disabled={i < level}
              title={i < level ? "広げる操作はPCで行います" : undefined}
              onClick={() => set("access.external", v)}
            >
              {label}
            </button>
          ))}
        </div>
      </Field>
    </section>
  );
}

/** 安全装置：どの権限や段階でも外せない歯止め。内容といまの状態を常に示す（Q113） */
function Safety() {
  const list = useLive<SafetyDevice[]>("/api/access/safety", ["settings"]);
  return (
    <section className="section" aria-labelledby="safety-h">
      <h3 id="safety-h">安全装置</h3>
      <p className="muted">
        接続（GitHub
        など外部ツールの操作）には、次の安全装置が常に付きます。権限や段階の設定では外せません。安全装置で断った操作は、どの安全装置で断ったかを社員に返し、記録に残します。
      </p>
      <Notice text={list.error} />
      {list.data && (
        <dl className="safety">
          {list.data.map((d) => (
            <div key={d.key} className="safety-item">
              <dt>{d.name}</dt>
              <dd>
                <div>{d.what}</div>
                <div className="level-note">
                  <div>
                    <span className="k">いまの状態</span>
                    {d.state}
                  </div>
                </div>
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
