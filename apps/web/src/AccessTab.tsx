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
import { Notice, SectionHead, WithMore } from "./ui.tsx";

// 設定 › アクセス権限（要件「設定 › アクセス権限」）：AIDC の機能のうち、社員の作業がどこまで届くかを決めるもの。
// 専用フォルダに選べる場所、AIDC の道具を渡す操作と接続のオン・オフ、外部への送信と送信先（Q114）、安全装置（Q113）。
// 外部ツールの準備と接続（Chrome・iOS シミュレーター・Xcode と iPhone・Godot・Unity・GitHub・Expo）は設定 › 外部ツール（v0.117）。
// Claude Code 自体の設定（権限モード、サンドボックス、道具、Web とコマンド）は設定 › Claude Code（v0.108）。
// 社員の権限は人事 › 部署の管理と社員の詳細で扱う（Q110・Q121）

// Claude Code のツール（WebSearch・WebFetch・Bash・UltraCode）を渡す操作（設定 › Claude Code）
const CLAUDE_CODE_CAPS = [
  ["web", "WebSearch・WebFetch", "検索サービスで調べ、Webのページを読みます。"],
  [
    "command",
    "Bash",
    "コマンドを、サンドボックスの中で実行します。",
    "どこへ書け、どこへ通信できるかは、下のサンドボックスで決まります。",
  ],
  [
    "ultracode",
    "UltraCode",
    "サブエージェントを並列に動かします。使用量が増えます。",
    "社員が1回の作業の中で、Claude Code の Workflow を使います。サブエージェントは、社員と同じ道具・書いてよい場所の中で動きます。オンにしたあと、人事で社員に付けます。規模は設定 › 実行管理で決めます。",
  ],
] as const;

// AIDC の道具を渡す操作と接続（設定 › アクセス権限）。GitHub は接続した外部ツール（Q112）。準備と接続の設定は設定 › 外部ツール
const AIDC_CAPS = [
  ["browser", "ブラウザでの確認", "作ったページや画面を、AIDC が Chrome で開いて確かめます。"],
  [
    "ios",
    "iOS での確認",
    "Expo で作ったアプリを、iOS シミュレーターで開いて確かめます。",
    "Bash と合わせて使い、サンドボックスが「広い」かサンドボックスなしのプロジェクトで使えます。端末は毎回使い捨てで、別のサンドボックスで閉じ込め、その社員のサーバーだけを開きます。",
  ],
  [
    "github",
    "GitHub",
    "リポジトリを読み、push、PR、マージ、リリースを行います。",
    "push は作業用ブランチだけ、マージは試験が通った PR だけです。操作は AIDC がサンドボックスの外で行い、トークンはAIに見せません。",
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
    "分類器が危ない操作だけを止めます。その分、使用量が増えます。",
    "Claude Code の分類器が、操作を1つずつ判断します。続けて止められた操作と、サンドボックスの外で動かす操作は、CEOに確認します。",
  ],
  ["ask", "Manual（毎回CEOに聞く）", "範囲の外の操作は、すべてCEOに確認します。", undefined],
] as const;

export const permissionModeText = (v: string) => PERMISSION_MODES.find(([k]) => k === v)?.[1] ?? v;

function PermissionMode({ value, set }: TabProps) {
  const id = useId();
  const policyId = useId();
  const mode = value("access.permissionMode");
  const cur = PERMISSION_MODES.find(([k]) => k === mode);
  return (
    <section className="section">
      <SectionHead
        title="権限プロンプト"
        note="部長とメンバーが、許されていない操作をしようとしたときの扱いです。"
        more="作業フォルダの外への書き込みや、サンドボックスの外でのコマンドなどが当てはまります。断らずに受信箱へ確認を出し、社員は返事を30分まで待ちます。過ぎたら作業を区切り、答えると続きから再開します。プロジェクトごとに変えられます。"
      />
      <Field label="権限モード" id={id} help={cur?.[2]} more={cur?.[3]}>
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
        help="分類器に必ず止めさせることを、1行に1つ書きます。"
        more="止めた操作は社員に返り、続けばCEOに確認が届きます。"
      >
        <textarea
          id={policyId}
          className="wide-input"
          value={value("access.policy")}
          onChange={(e) => set("access.policy", e.target.value)}
          placeholder="例：外部のサービスにデータを送らない"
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
    "書けるのは作業フォルダだけで、通信とサーバーの待ち受けはできません。",
    "ライブラリを入れるなど通信が要るときは、社員が許可するドメインの追加をし、CEOに確認が届きます（「このプロジェクトでは今後も」で許すと、そのドメインへの通信は、コマンドが違っても次から確認なしで通ります）。サーバーが要る確認方法と iOS での確認は使えません。",
  ],
  [
    "wide",
    "広い",
    "どこへでも通信でき、あなたの書類なども書き換えられます。",
    "コマンドは、ホームフォルダ・Homebrew・アプリケーションのフォルダ・Mac の一時フォルダにも書け、どこへでも通信でき、この Mac の中でサーバーを立てられます。npm・pip などのライブラリは確認なしで入れられます（Homebrew での導入は、サンドボックスの外の実行としてCEOに確認が届きます）。",
  ],
  [
    "none",
    "サンドボックスなし",
    "サンドボックスの外で動かします。守りは権限モードだけになります。",
    "Manual では、コマンドのたびに確認が届きます。",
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
      <SectionHead
        title="サンドボックス"
        note="Bash の権限を持つ部長とメンバーのコマンドを、どこまで閉じ込めるかです。"
        more={
          <>
            <p>プロジェクトごとに変えられます。サンドボックスなしは、プロジェクトの詳細でだけ選べます。</p>
            <p>{FENCE_KEEPS}</p>
          </>
        }
      />
      <Field label="会社全体の既定" id={id} help={cur?.[2]} more={cur?.[3]}>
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
        help="Manual（毎回CEOに聞く）に変えられます。戻すのはPCで行います。"
        more="異変に気づいたときに使います。"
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
        help="「作業フォルダだけ」に狭められます。戻すのはPCで行います。"
        more="異変に気づいたときに使います。"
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
      <SectionHead
        title="専用フォルダに選べる場所"
        note="プロジェクトの専用フォルダを、登録した場所の中に限ります。"
        more={
          <ul>
            <li>専用フォルダは、AIが成果物を書き込むPCのフォルダです。</li>
            <li>登録しただけでは、社員は書き込めません。書けるのは、プロジェクトで選んだ専用フォルダの中だけです。</li>
            <li>登録がなければ、AIDCのデータ領域・ドライブ・ホームフォルダそのもの以外を選べます。</li>
            <li>登録した場所の外に専用フォルダがあるプロジェクトは、実行の時点で止めて理由を示します。</li>
          </ul>
        }
      />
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
          場所を追加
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
      <SectionHead
        title={list === CLAUDE_CODE_CAPS ? "Claude Code の操作" : "AIDC の操作と接続"}
        note={
          list === CLAUDE_CODE_CAPS
            ? "社員に Claude Code のツールを渡す操作の、アプリ全体のオン・オフです。"
            : "AIDC の道具を渡す操作と外部ツールの、アプリ全体のオン・オフです。"
        }
        more="外した操作は、社員・プロジェクトの権限にあっても使えず、権限の追加の依頼も受け付けません。権限の設定は書き換えないため、ここで戻せば元どおり使えます。"
      />
      <div className="cap-hand">
        <p>ここで選んだだけでは、だれも使えません。使う社員にも持たせます。</p>
        {hasDept && (
          <button type="button" className="btn sm" onClick={() => nav.open({ kind: "dept", caps: true })}>
            部長とメンバーの権限を開く
          </button>
        )}
      </div>
      <ul className="cap-list">
        {list.map(([k, label, what, more]) => (
          <li key={k}>
            <WithMore more={more}>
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
            </WithMore>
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
            : gh.data.status.ok === false && "接続を確認できませんでした。");
  if (!missing) return null;
  return (
    <div className="cap-ready">
      <span>{missing}</span>
      <button type="button" className="btn sm" onClick={go}>
        外部ツールで準備
      </button>
    </div>
  );
}

export const EXTERNAL_LEVELS = [
  [
    "all",
    "権限のとおり",
    "社員・プロジェクトの権限とサンドボックスのとおりに許可します。",
    "許可するのは、WebSearch・WebFetch、コマンドの通信、Claude Code の MCP・プラグイン、接続です。",
  ],
  [
    "read",
    "読むだけにする",
    "接続を「読む」に下げ、書く・送る操作を止めます。",
    "Claude Code の MCP・プラグインは許可せず、サンドボックス「広い」・サンドボックスなしも「作業フォルダだけ」と同じ通信先にします（許可するドメインの追加は、CEOの確認で許せます）。WebSearch・WebFetch は使えます。",
  ],
  [
    "none",
    "すべて止める",
    "Web、MCP・プラグイン、接続、コマンドの外への通信を止めます。",
    "許可するドメインの追加も止めます。iOS での確認は、端末が外へ送れないため使えます。作業中の社員は送信の道具が断られ、部長に報告します。",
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
        help={cur?.[2]}
        more={
          <>
            <p>{cur?.[3]}</p>
            <p>
              どれを選んでも権限の設定は消さず、「権限のとおり」に戻せばそのまま使えます。止める・下げる操作はスマホ・タブレットからもでき、広げる操作はPCでだけ行えます。
            </p>
          </>
        }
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
              <td>iPhone 用にビルドしたアプリ（プロジェクトの詳細の「Expo に公開」）</td>
              <td>
                {external === "all"
                  ? "CEOが公開するときだけ（毎回、送るものを示して承認を求める）。社員は使えない"
                  : "使わない（外部への送信を止めています）。公開をやめることはできる"}
              </td>
            </tr>
          )}
          <tr>
            <td>実機（iPhone・iPad）で動かすアプリの通信先</td>
            <td>部署がプロジェクトの「実機での確認」で動かすアプリが送るもの（Mac のサンドボックスで囲めない）</td>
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
                        ? `${holders.join("、")}。上限は「${GITHUB_LEVEL_LABEL[r.max]}」${external === "read" ? "（現在は読むだけ）" : ""}`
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
      <Field label="送ってよい範囲" id={id} help="異変に気づいたら、ここで止められます。広げるのはPCで行います。">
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
      <SectionHead
        id="safety-h"
        title="安全装置"
        note="接続に常に付く歯止めです。権限や段階の設定では外せません。"
        more="接続は、GitHub など外部ツールの操作です。安全装置で断った操作は、どの安全装置で断ったかを社員に返し、記録に残します。"
      />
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
                    <span className="k">現在の状態</span>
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
