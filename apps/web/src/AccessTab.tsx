import {
  type AccessDestination,
  type ExpoAccountView,
  GITHUB_LEVEL_LABEL,
  type GithubConnectionView,
  PACKAGE_LANGUAGES,
  type SafetyDevice,
  splitGithubCapability,
} from "@aidc/shared";
import { useId, useState } from "react";
import { useLive } from "./api.ts";
import { CompanyTools } from "./ClaudeTools.tsx";
import { useApp } from "./context.tsx";
import { ExpoSettings } from "./ExpoGo.tsx";
import { GithubSettings } from "./GithubSettings.tsx";
import { IosSetup } from "./IosSetup.tsx";
import { capabilityLabel, when } from "./labels.ts";
import { Field } from "./Projects.tsx";
import type { TabProps } from "./Settings.tsx";
import { Notice } from "./ui.tsx";

// 設定 › アクセス権限（要件「設定 › アクセス権限」）：専用フォルダに選べる場所、アプリ全体で実行できる操作、
// 外部への送信と送信先（Q114）、安全装置（Q113）。社員の権限は人事 › 部署の管理と社員の詳細で扱う（Q110・Q121）

// アプリ全体で使える操作。GitHub は接続した外部ツール（Q112）で、選ぶとその下に接続の設定を開く
const CAPS = [
  ["web", "Web検索・閲覧", "検索サービスで調べ、Webのページを開く"],
  ["command", "コマンド実行（sandbox の中）", "作業フォルダの中でコマンドを実行する"],
  ["browser", "ブラウザでの確認", "作ったページや画面をブラウザで開いて確かめる"],
  [
    "packages",
    "ライブラリの取得",
    "コマンドから、下で選んだ言語のライブラリの置き場にだけ通信してライブラリを入れ、この Mac の中だけで開くサーバーを立てる。言語そのものはCEOが Mac に入れておく。コマンド実行と合わせて使う",
  ],
  [
    "ios",
    "iOS での確認",
    "社員が Expo で作った iPhone・iPad のアプリを、AIDC が iOS シミュレーターで開いて確かめる。端末は毎回使い捨てで、別の柵で閉じ込め、その社員のサーバーだけを開く。コマンド実行・ライブラリの取得と合わせて使う",
  ],
  [
    "github",
    "GitHub",
    "リポジトリを読み、作業用ブランチへの push と PR、試験が通った PR のマージ、版の印（リリース）を行う。操作は AIDC が sandbox の外で行い、トークンはAIに見せない",
  ],
] as const;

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

export const languagesText = (v: string) => {
  const on = v.split(",").filter(Boolean);
  const list = PACKAGE_LANGUAGES.filter((l) => on.includes(l.id)).map((l) => l.label);
  return list.length ? list.join("、") : "なし";
};

export function AccessTab({ value, set }: TabProps) {
  return (
    <>
      <PermissionMode value={value} set={set} />
      <FenceSetting value={value} set={set} />
      <Folders value={value} set={set} />
      <Capabilities value={value} set={set} />
      <CompanyTools />
      <ExpoSettings />
      <External value={value} set={set} />
      <Safety />
    </>
  );
}

/** 許可のモード（Q123）：社員が範囲の外の操作をしようとしたときに、だれが判断するか */
export const PERMISSION_MODES = [
  [
    "auto",
    "自動の審査",
    "Claude Code の判定役が操作を1つずつ判断し、危ないものだけを止めます。続けて止められた操作と、柵の外で動かす操作はCEOに確認します。判定役の分の利用枠を使います。",
  ],
  ["ask", "毎回CEOに聞く", "範囲の外の操作は、すべてCEOに確認します。"],
] as const;

export const permissionModeText = (v: string) => PERMISSION_MODES.find(([k]) => k === v)?.[1] ?? v;

function PermissionMode({ value, set }: TabProps) {
  const id = useId();
  const policyId = useId();
  const mode = value("access.permissionMode");
  const cur = PERMISSION_MODES.find(([k]) => k === mode);
  return (
    <section className="section">
      <h3>操作の確認</h3>
      <p className="muted">
        部長とメンバーが、許されていない操作（作業フォルダの外への書き込み、柵の外でのコマンドなど）をしようとしたときの扱いです。断らずに受信箱へ確認を出し、社員は返事を30分まで待ちます。過ぎたら作業を区切り、答えると続きから再開します。プロジェクトごとに変えられます。
      </p>
      <Field label="許可のモード" id={id} help={cur?.[2]}>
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
        label="CEOの方針"
        id={policyId}
        help="自動の審査で、判定役に必ず止めさせることを1行に1つ書きます（例：本番のデータベースに触らない）。止めた操作は社員に返り、続けば確認が届きます。"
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

/** 柵（Q124）：社員のコマンドを閉じ込める範囲。会社全体の既定はいまの柵か広い柵で、柵なしはプロジェクトごとに選ぶ */
export const FENCES = [
  [
    "standard",
    "いまの柵",
    "コマンドが書けるのは作業フォルダだけです。通信できるのは、ライブラリの取得を持つ社員のライブラリの置き場だけです。",
  ],
  [
    "wide",
    "広い柵",
    "コマンドは、ホームフォルダ・Homebrew・アプリケーションのフォルダにも書け、どこへでも通信できます。npm・pip などのライブラリは確認なしで入れられます（Homebrew での導入は、柵の外の実行としてCEOに確認が届きます）。あなたの書類などを書き換えること、どこへでも送ることもできます。",
  ],
  [
    "none",
    "柵なし",
    "コマンドを柵の外で動かします。守りは許可のモードだけになります（毎回CEOに聞くでは、コマンドのたびに確認が届きます）。",
  ],
] as const;

export const fenceText = (v: string) => FENCES.find(([k]) => k === v)?.[1] ?? v;

/** どの柵でも（柵なしを除く）守るもの */
export const FENCE_KEEPS =
  "どの柵でも、AIDC の合言葉と保存データ、ほかのプロジェクトのフォルダ、ログイン情報の置き場（~/.ssh・キーチェーンなど）は、社員のコマンドに読ませません。広い柵でも、AIDC 本体、Claude Code の設定、シェルの起動ファイルには書かせません。柵の外で動かす指定は、いつもCEOに確認します。";

function FenceSetting({ value, set }: TabProps) {
  const id = useId();
  const fence = value("access.fence");
  const cur = FENCES.find(([k]) => k === fence);
  return (
    <section className="section">
      <h3>コマンドの柵</h3>
      <p className="muted">
        コマンド実行の権限を持つ部長とメンバーのコマンドを、どこまで閉じ込めるかです。プロジェクトごとに変えられ、柵なしはプロジェクトの詳細でだけ選べます。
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

/** スマホ・タブレット：許可のモードを「毎回CEOに聞く」に狭めることだけできる */
export function PermissionStop({ value, set }: TabProps) {
  const id = useId();
  const fenceId = useId();
  const mode = value("access.permissionMode");
  const fence = value("access.fence");
  return (
    <section className="section">
      <h3>操作の確認</h3>
      <Field
        label="許可のモード"
        id={id}
        help="異変に気づいたときは、毎回CEOに聞く形にできます。自動の審査に戻すのはPCで行います。"
      >
        <div className="seg">
          {PERMISSION_MODES.map(([v, label]) => (
            <button
              key={v}
              type="button"
              className={mode === v ? "active" : ""}
              aria-pressed={mode === v}
              disabled={v !== "ask" && mode !== v}
              title={v !== "ask" && mode !== v ? "自動の審査に戻すのはPCで行います" : undefined}
              onClick={() => set("access.permissionMode", v)}
            >
              {label}
            </button>
          ))}
        </div>
      </Field>
      <Field
        label="コマンドの柵"
        id={fenceId}
        help="異変に気づいたときは、いまの柵に狭められます。広い柵に戻すのはPCで行います。"
      >
        <div className="seg">
          {FENCES.filter(([k]) => k !== "none").map(([v, label]) => (
            <button
              key={v}
              type="button"
              className={fence === v ? "active" : ""}
              aria-pressed={fence === v}
              disabled={v !== "standard" && fence !== v}
              title={v !== "standard" && fence !== v ? "広い柵に戻すのはPCで行います" : undefined}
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

function Capabilities({ value, set }: TabProps) {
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
      <h3>実行できる操作</h3>
      <p className="muted">
        アプリ全体で使える操作です。外した操作は、社員・プロジェクトの権限にあっても使わせず、権限の追加の依頼も受け付けません。権限の設定は書き換えないため、ここで戻せば元どおり使えます。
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
        {CAPS.map(([k, label, what]) => (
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
            {k === "packages" && on.includes(k) && <Languages value={value} set={set} />}
            {k === "ios" && on.includes(k) && (
              <IosSetup needs={["command", "packages"].filter((c) => !on.includes(c)).map(capabilityLabel)} />
            )}
            {k === "github" && on.includes(k) && <GithubSettings />}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** ライブラリの取得で通す言語（Q117）。言語ごとに、通る道具と置き場を示す */
function Languages({ value, set }: TabProps) {
  const on = value("access.packages").split(",").filter(Boolean);
  const hosts = value("access.packageHosts").split(",").filter(Boolean);
  const toggle = (k: string, checked: boolean) =>
    set(
      "access.packages",
      PACKAGE_LANGUAGES.map((l) => l.id)
        .filter((c) => (c === k ? checked : on.includes(c)))
        .join(","),
    );
  return (
    <fieldset className="lang-list">
      <legend>通す言語</legend>
      <ul>
        {PACKAGE_LANGUAGES.map((l) => (
          <li key={l.id}>
            <label className="cap-row">
              <input
                type="checkbox"
                className="chk"
                checked={on.includes(l.id)}
                onChange={(e) => toggle(l.id, e.target.checked)}
              />
              <span className="cap-name">{l.label}</span>
              <span className="muted">{l.tools}</span>
            </label>
            <div className="cap-what mono">{l.domains.join("、")}</div>
          </li>
        ))}
      </ul>
      {hosts.length > 0 && (
        <>
          <h5 className="lang-sub">足した置き場</h5>
          <ul>
            {hosts.map((h) => (
              <li key={h} className="host-row">
                <span className="mono">{h}</span>
                <button
                  type="button"
                  className="btn sm"
                  aria-label={`${h} を外す`}
                  onClick={() => set("access.packageHosts", hosts.filter((x) => x !== h).join(","))}
                >
                  外す
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {on.length === 0 && hosts.length === 0 && (
        <p className="muted">言語を選んでいないため、どの置き場にも通信させません。</p>
      )}
      <p className="muted">ほかの場所が要るときは、部長が置き場の追加を申請します。承認するとここに並びます。</p>
    </fieldset>
  );
}

export const EXTERNAL_LEVELS = [
  [
    "all",
    "権限のとおり",
    "社員・プロジェクトの権限のとおりに、Web検索・閲覧、外部サービスの閲覧、ライブラリの取得、接続を使わせます。",
  ],
  [
    "read",
    "読むだけにする",
    "接続をすべて「読む」の段階に下げ、書く・送る操作を止めます。Web検索・閲覧、外部サービスの閲覧、ライブラリの取得は使えます。",
  ],
  [
    "none",
    "すべて止める",
    "Web検索・閲覧、外部サービスの閲覧、ライブラリの取得（合わせて使う iOS での確認も）、接続をすべて止めます。作業中の社員は送信の道具が断られ、部長に報告します。",
  ],
] as const;

export const externalText = (v: string) => EXTERNAL_LEVELS.find(([k]) => k === v)?.[1] ?? v;

function External({ value, set }: TabProps) {
  const id = useId();
  const dest = useLive<AccessDestination[]>("/api/access/destinations", ["inbox", "projects"]);
  const gh = useLive<GithubConnectionView>("/api/connections/github", ["settings", "org"]);
  const expo = useLive<ExpoAccountView>("/api/connections/expo", ["settings"]);
  const web = value("access.capabilities").split(",").includes("web");
  const github = value("access.capabilities").split(",").includes("github");
  const packages = value("access.capabilities").split(",").includes("packages");
  const languages = PACKAGE_LANGUAGES.filter((l) => value("access.packages").split(",").includes(l.id));
  const hosts = value("access.packageHosts").split(",").filter(Boolean);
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
            <td>検索サービスとWebのページ</td>
            <td>検索の言葉、開くページのアドレス</td>
            <td>
              {external === "none"
                ? "使わない（外部への送信を止めています）"
                : web
                  ? "社員・プロジェクトの権限に「Web検索・閲覧」がある社員"
                  : "使わない（実行できる操作で外しています）"}
            </td>
          </tr>
          {packages &&
            languages.map((l) => (
              <tr key={`pkg-${l.id}`}>
                <td>
                  {l.label}のライブラリの置き場<span className="muted">（{l.domains.join("、")}）</span>
                </td>
                <td>入れるライブラリの名前と版</td>
                <td>
                  {external === "none"
                    ? "使わない（外部への送信を止めています）"
                    : "社員・プロジェクトの権限に「ライブラリの取得」と「コマンド実行」がある社員"}
                </td>
              </tr>
            ))}
          {packages && hosts.length > 0 && (
            <tr>
              <td>
                足した置き場<span className="muted">（{hosts.join("、")}）</span>
              </td>
              <td>ライブラリが取りにいく部品の名前と版</td>
              <td>
                {external === "none"
                  ? "使わない（外部への送信を止めています）"
                  : "社員・プロジェクトの権限に「ライブラリの取得」と「コマンド実行」がある社員"}
              </td>
            </tr>
          )}
          {(dest.data ?? []).map((d) => (
            <tr key={`${d.service}-${d.project}`}>
              <td>
                {d.service}
                {d.domains.length > 0 && <span className="muted">（{d.domains.join("、")}）</span>}
              </td>
              <td>承認した用途で使うもの（閲覧）</td>
              <td>
                {external === "none"
                  ? "使わない（外部への送信を止めています）"
                  : `${d.department}の「${d.project}」の間、部員が使える（${when(d.approvedAt)}に承認）`}
              </td>
            </tr>
          ))}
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
      {dest.data && dest.data.length === 0 && (
        <p className="muted">進行中のプロジェクトで承認した外部サービスはありません。</p>
      )}
      <Notice text={dest.error} />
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
