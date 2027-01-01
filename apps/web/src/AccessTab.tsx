import {
  type ExpoAccountView,
  GITHUB_LEVEL_LABEL,
  type GithubConnectionView,
  type PermissionRules,
  type SafetyDevice,
  splitGithubCapability,
  toolCapability,
} from "@aidc/shared";
import { useId, useState } from "react";
import { useLive } from "./api.ts";
import { toolOn, useClaudeTools } from "./ClaudeTools.tsx";
import { capabilityLabel } from "./labels.ts";
import { RulesRow } from "./PermissionRules.tsx";
import { Field } from "./Projects.tsx";
import type { TabProps } from "./Settings.tsx";
import { Notice, OpenRow, RadioList, SectionHead } from "./ui.tsx";

// 設定の「権限」のまとまり：外部送信の制限と送信先（Q114）、権限モード、サンドボックス。専用フォルダの範囲は
// 設定 › データ、安全対策（Q113）は使い方に出す。ツールの許可と準備は設定 › ツール。社員の権限は人事 › 部署と社員の詳細で扱う（Q110・Q121）

// 会社全体で社員に使わせるツール。Claude Code と AIDC のどちらが動かすかでは分けず、人事の権限の一覧と同じ並びにする
export const CAPS: readonly (readonly [string, string, string, string?])[] = [
  ["web", "WebSearch・WebFetch", "Web を検索し、ページを読み取ります。"],
  [
    "command",
    "Bash",
    "サンドボックスの中でコマンドを実行します。",
    "書き込みと通信の範囲は、設定 › 権限のサンドボックスで決まります。",
  ],
  [
    "ultracode",
    "UltraCode",
    "サブエージェントを並列に動かします。使用量が増えます。",
    "Claude Code の Workflow を使う機能です。サブエージェントの権限は、社員と同じです。規模は、設定 › 実行で変更できます。",
  ],
  ["browser", "ブラウザでの確認", "作成したページや画面の動作を、Chrome で確認します。"],
  [
    "ios",
    "iOS での確認",
    "Expo のアプリを iOS シミュレーターで確認します。Bash が必要です。",
    "サンドボックスが「標準」かサンドボックスなしのプロジェクトで使えます。シミュレーターは毎回新しく作成し、専用のサンドボックスで動かします。App Store への提出はできません。",
  ],
  [
    "install",
    "スキル・道具の導入",
    "スキルを作り、プラグインや MCP を調べて、導入を申請します。",
    "導入の前に、毎回あなたに確認が届きます。社員が自分で導入することはありません。送信許可が「権限に従う」のときだけ使えます。",
  ],
  ["github", "GitHub", "リポジトリごとに決めた上限まで操作します。"],
];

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

/** 権限モード（Q123）：社員が範囲の外の操作をしようとしたときに、だれが判断するか */
export const PERMISSION_MODES = [
  [
    "auto",
    "Auto",
    "危険な操作だけを自動で止めます。判断のために使用量が増えます。",
    "Auto では、Claude Code の分類器が操作を1つずつ判断します。続けて止められた操作と、サンドボックスの外で実行する操作は、CEOに確認します。",
  ],
  ["ask", "Manual", "許可されていない操作は、すべてCEOに確認します。", undefined],
] as const;

export const permissionModeText = (v: string) => PERMISSION_MODES.find(([k]) => k === v)?.[1] ?? v;

export function PermissionMode({ value, set }: TabProps) {
  const id = useId();
  const policyId = useId();
  const mode = value("access.permissionMode");
  return (
    <section className="section">
      <SectionHead
        title="権限モード"
        note="社員が、許可されていない操作をしようとしたときの扱いです。"
        more="作業フォルダの外への書き込みや、サンドボックスの外でのコマンド実行などが対象です。確認は受信箱に届きます。30分以内に回答がなければ作業をいったん区切り、回答すると続きから再開します。プロジェクトごとに変更できます。"
      />
      <Field label="会社全体の既定" id={id} more={PERMISSION_MODES[0][3]}>
        <RadioList
          label="権限モード"
          options={PERMISSION_MODES.map(([v, label, note]) => ({ value: v, label, note }))}
          value={mode}
          onChange={(v) => set("access.permissionMode", v)}
        />
      </Field>
      <Field
        label="Auto の拒否ルール"
        id={policyId}
        help="分類器が必ず止める操作を、1行に1つ書きます。"
        more="止められた操作が続くと、CEOに確認が届きます。"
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

/** サンドボックス（Q124）：社員のコマンドを閉じ込める範囲。会社全体の既定はサンドボックス「強化」かサンドボックス「標準」で、サンドボックスなしはプロジェクトごとに選ぶ */
export const FENCES = [
  [
    "standard",
    "強化",
    "書き込みは作業フォルダに限り、通信とサーバーの起動はできません。",
    "「強化」では、ライブラリの追加などで通信が必要なとき、社員が「許可するドメインの追加」を申請し、CEOに確認が届きます。「このプロジェクトでは今後も」で許可すると、そのドメインへの通信は次から確認なしで行えます。サーバーが必要な確認方法と iOS での確認は使えません。",
  ],
  [
    "wide",
    "標準",
    "通信先に制限がなく、あなたの書類なども書き換えられます。",
    "「標準」では、ホームフォルダ・Homebrew・アプリケーションのフォルダ・Mac の一時フォルダにも書き込め、この Mac でサーバーを起動できます。npm・pip などのライブラリは確認なしで追加できます（Homebrew での追加は、サンドボックスの外での実行としてCEOに確認が届きます）。",
  ],
  [
    "none",
    "サンドボックスなし",
    "コマンドを隔離しません。制限は権限モードだけになります。",
    "Manual では、コマンドのたびに確認が届きます。",
  ],
] as const;

export const fenceText = (v: string) => FENCES.find(([k]) => k === v)?.[1] ?? v;

/** どのサンドボックスでも（サンドボックスなしを除く）守るもの */
export const FENCE_KEEPS =
  "どのサンドボックスでも、AIDC の認証情報と保存データ、ほかのプロジェクトのフォルダ、ログイン情報の保存場所（~/.ssh・キーチェーンなど）は、社員のコマンドから読み取れません。サンドボックス「標準」でも、AIDC 本体、Claude Code の設定、シェルの起動ファイルには書き込めません。サンドボックスの外で実行するときは、必ずCEOに確認します。";

/** 会社全体の許可ルール（Q135） */
export function CompanyRules() {
  return (
    <section className="section">
      <SectionHead
        title="許可ルール"
        note="操作を先に「許可・確認・禁止」に分けます。社員とプロジェクトでも決められます。"
      />
      <RulesRow scope="company" name="会社全体の許可ルール" />
    </section>
  );
}

export function FenceSetting({ value, set }: TabProps) {
  const id = useId();
  const fence = value("access.fence");
  return (
    <section className="section">
      <SectionHead
        title="サンドボックス"
        note="社員が実行するコマンド（Bash）の、書き込みと通信の範囲です。"
        more={
          <>
            <p>プロジェクトごとに変更できます。「サンドボックスなし」は、プロジェクトの詳細でだけ選べます。</p>
            <p>{FENCE_KEEPS}</p>
          </>
        }
      />
      <Field
        label="会社全体の既定"
        id={id}
        more={
          <>
            <p>{FENCES[0][3]}</p>
            <p>{FENCES[1][3]}</p>
          </>
        }
      >
        <RadioList
          label="会社全体の既定のサンドボックス"
          options={FENCES.filter(([k]) => k !== "none").map(([v, label, note]) => ({ value: v, label, note }))}
          value={fence}
          onChange={(v) => set("access.fence", v)}
        />
      </Field>
      <p className="muted small">サンドボックスの外で動かすコマンドは、許可ルールで決めます。</p>
    </section>
  );
}

/** スマホ・タブレット：権限モードを「Manual」に狭めることだけできる */
export function PermissionStop({ value, set }: TabProps) {
  const id = useId();
  const fenceId = useId();
  const mode = value("access.permissionMode");
  const fence = value("access.fence");
  return (
    <>
      <section className="section">
        <h3>権限モード</h3>
        <Field
          label="会社全体の既定"
          id={id}
          help="ここでは「Manual」への変更だけができます。戻すのはPCで行います。"
          more="異変に気づいたときに使います。"
        >
          <RadioList
            label="権限モード"
            options={PERMISSION_MODES.map(([v, label, note]) => {
              const off = v !== "ask" && mode !== v;
              return { value: v, label, note, disabled: off, title: off ? "Auto に戻すのはPCで行います" : undefined };
            })}
            value={mode}
            onChange={(v) => set("access.permissionMode", v)}
          />
        </Field>
      </section>
      <CompanyRules />
      <section className="section">
        <h3>サンドボックス</h3>
        <Field
          label="会社全体の既定"
          id={fenceId}
          help="ここでは「強化」への変更だけができます。戻すのはPCで行います。"
          more="異変に気づいたときに使います。"
        >
          <RadioList
            label="サンドボックス"
            options={FENCES.filter(([k]) => k !== "none").map(([v, label, note]) => {
              const off = v !== "standard" && fence !== v;
              return {
                value: v,
                label,
                note,
                disabled: off,
                title: off ? "「標準」に戻すのはPCで行います" : undefined,
              };
            })}
            value={fence}
            onChange={(v) => set("access.fence", v)}
          />
        </Field>
      </section>
    </>
  );
}

export function Folders({ value, set }: TabProps) {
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
        title="専用フォルダの範囲"
        note="登録すると、選べるのはその中だけになります。外を使うプロジェクトは、実行時に停止します。"
        more={
          <ul>
            <li>専用フォルダは、AIが成果物を保存する、PCのフォルダです。</li>
            <li>
              登録しただけでは、社員は書き込めません。書き込めるのは、プロジェクトで選んだ専用フォルダの中だけです。
            </li>
            <li>登録がなければ、AIDCのデータ領域と、ドライブ全体・ホームフォルダ全体を除き、どこでも選べます。</li>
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
        <p className="muted">登録していません。どこでも選べます。</p>
      )}
      <div className="btns">
        <button type="button" className="btn" disabled={!pick} onClick={() => void add()}>
          フォルダを追加
        </button>
        {!pick && <span className="muted">PCのアプリで選びます</span>}
      </div>
    </section>
  );
}

export const EXTERNAL_LEVELS = [
  [
    "all",
    "権限に従う",
    "社員・プロジェクトの権限とサンドボックスの範囲で送信できます。",
    "「権限に従う」の対象は、WebSearch・WebFetch、コマンドの通信、Claude Code の MCP・プラグイン、GitHub などの接続です。",
  ],
  [
    "read",
    "読み取りのみ",
    "Web の閲覧と GitHub の読み取りだけを許可します。",
    "「読み取りのみ」では、Claude Code の MCP・プラグインは使えません。コマンドの通信は、どのサンドボックスでも「強化」と同じ扱いです（許可するドメインの追加は、CEOの確認で許可できます）。",
  ],
  [
    "none",
    "すべて禁止",
    "AIへの送信を除き、外部との通信をすべて止めます。",
    "「すべて禁止」では、Web、MCP・プラグイン、GitHub などの接続、コマンドの通信が使えず、許可するドメインの追加もできません。iOS での確認は、外部に送信しないため使えます。",
  ],
] as const;

export const externalText = (v: string) => EXTERNAL_LEVELS.find(([k]) => k === v)?.[1] ?? v;

export function External({ value, set, onDest }: TabProps & { onDest(): void }) {
  const id = useId();
  const external = value("access.external");
  return (
    <section className="section">
      <h3>外部送信の制限</h3>
      <Field
        label="送信許可"
        id={id}
        more={
          <>
            {EXTERNAL_LEVELS.map(([k, , , more]) => (
              <p key={k}>{more}</p>
            ))}
            <p>
              権限の設定は残るため、「権限に従う」に戻すと元の状態で使えます。スマホ・タブレットからは、制限を強める変更だけができます。
            </p>
          </>
        }
      >
        <RadioList
          label="送信許可"
          options={EXTERNAL_LEVELS.map(([v, label, note]) => ({ value: v, label, note }))}
          value={external}
          onChange={(v) => set("access.external", v)}
        />
      </Field>
      <OpenRow
        name="送信先の一覧"
        note="今の設定で、どこへ何を送るかを確認できます。"
        label="送信先の一覧を開く"
        k="dest"
        onOpen={onDest}
      />
    </section>
  );
}

/** 設定 › 権限の「送信先の一覧」：今の設定で、どこへ何を送るか（読むだけ。Q114） */
export function Destinations({ value }: Pick<TabProps, "value">) {
  const gh = useLive<GithubConnectionView>("/api/connections/github", ["settings", "org"]);
  const expo = useLive<ExpoAccountView>("/api/connections/expo", ["settings"]);
  const web = value("access.capabilities").split(",").includes("web");
  const github = value("access.capabilities").split(",").includes("github");
  const command = value("access.capabilities").split(",").includes("command");
  const wide = value("access.fence") !== "standard";
  const rules = useLive<PermissionRules>("/api/permission-rules/company", ["settings"]);
  const outside = rules.data?.rules.filter((r) => r.outside).map((r) => r.pattern) ?? [];
  const tools = useClaudeTools();
  const ccTools =
    tools.data?.tools.flatMap((t) =>
      t.kind !== "skill" && t.present && tools.data && toolOn(tools.data, t.kind, t.name)
        ? [toolCapability(t.kind, t.name)]
        : [],
    ) ?? [];
  const external = value("access.external");
  return (
    <section className="section">
      <SectionHead
        title="送信先の一覧"
        note={`送信許可が「${externalText(external)}」のときに、外部へ送る内容です。`}
      />
      <Notice text={gh.error ?? expo.error ?? rules.error ?? tools.error} />
      <table className="t">
        <thead>
          <tr>
            <th>送信先</th>
            <th>送信内容</th>
            <th>送信する条件</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Anthropic（Claude Code の推論）</td>
            <td>AIへの指示、作業に使う資料・作業フォルダの内容、コマンドの結果</td>
            <td>AIを動かすとき（常に）</td>
          </tr>
          {expo.error && !expo.data && (
            <tr>
              <td>Expo</td>
              <td colSpan={2}>確認できません</td>
            </tr>
          )}
          {expo.data?.registered && (
            <tr>
              <td>
                Expo<span className="muted">（アカウント：{expo.data.account}）</span>
              </td>
              <td>iPhone 用にビルドしたアプリ（プロジェクトの詳細の「Expo に公開」）</td>
              <td>
                {external === "all"
                  ? "CEOが公開するときだけ（毎回、送信内容を確認して承認）。社員は使用不可"
                  : "なし（外部送信を禁止中）。公開の停止は可能"}
              </td>
            </tr>
          )}
          <tr>
            <td>実機（iPhone・iPad）で動かすアプリの通信先</td>
            <td>部署がプロジェクトの「実機での確認」で動かすアプリが送信する内容（Mac のサンドボックスの対象外）</td>
            <td>
              {external === "all"
                ? "CEO が端末を選んだプロジェクトの部長とメンバー"
                : "なし（「権限に従う」のときだけ使用可）"}
            </td>
          </tr>
          <tr>
            <td>検索サービスとWebのページ</td>
            <td>検索キーワード、開くページのURL</td>
            <td>
              {external === "none"
                ? "なし（外部送信を禁止中）"
                : web
                  ? "社員・プロジェクトの権限に「WebSearch・WebFetch」がある社員"
                  : "なし（「ツール」でオフ）"}
            </td>
          </tr>
          <tr>
            <td>コマンドの通信先（サンドボックスによる）</td>
            <td>追加するライブラリの名前とバージョンなど、コマンドが送信する内容</td>
            <td>
              {external === "none"
                ? "なし（外部送信を禁止中）"
                : !command
                  ? "なし（「ツール」でオフ）"
                  : external === "all" && wide
                    ? "Bash を持つ社員。「標準」と「サンドボックスなし」のプロジェクトでは制限なし、「強化」のプロジェクトではCEOが許可した通信先だけ"
                    : "Bash を持つ社員。CEOが許可した通信先だけ"}
            </td>
          </tr>
          <tr>
            <td>サンドボックスの外で動かすコマンドの通信先（制限なし）</td>
            <td>GitHub への送信など、コマンドが送信する内容</td>
            <td>
              {external !== "all"
                ? "なし（「権限に従う」のときだけ使用可）"
                : !command
                  ? "なし（「ツール」でオフ）"
                  : `Bash を持つ社員。許可ルールで決めたコマンドだけ（会社全体：${outside.length ? outside.join("、") : "なし"}。ほかにプロジェクトごとに追加したもの）`}
            </td>
          </tr>
          {ccTools.length > 0 && (
            <tr>
              <td>
                Claude Code の MCP・プラグインの接続先
                <span className="muted">（{ccTools.map(capabilityLabel).join("、")}）</span>
              </td>
              <td>ツールごとに異なる</td>
              <td>
                {external === "all"
                  ? "プラグインは全員、MCP は付与した社員。操作は許可ルールと権限モードに従う"
                  : "なし（「権限に従う」のときだけ使用可）"}
              </td>
            </tr>
          )}
          {gh.error && !gh.data && (
            <tr>
              <td>GitHub</td>
              <td colSpan={2}>確認できません</td>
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
                    ? "読み取りの要求だけ"
                    : "push する変更、PR、課題や PR への書き込み"}
                  {external !== "read" && r.max === "main" && "、PR のマージ"}
                  {external !== "read" && r.max === "release" && "、PR のマージ、バージョンタグ"}
                </td>
                <td>
                  {external === "none"
                    ? "なし（外部送信を禁止中）"
                    : !github
                      ? "なし（「ツール」でオフ）"
                      : holders.length
                        ? `${holders.join("、")}。上限は「${GITHUB_LEVEL_LABEL[r.max]}」${external === "read" ? "（現在は読み取りのみ）" : ""}`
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
      <h3>外部送信の制限</h3>
      <Field label="送信許可" id={id} help="ここでは、制限を強める変更だけができます。戻すのはPCで行います。">
        <RadioList
          label="送信許可"
          options={EXTERNAL_LEVELS.map(([v, label, note], i) => ({
            value: v,
            label,
            note,
            disabled: i < level,
            title: i < level ? "制限をゆるめる変更はPCで行います" : undefined,
          }))}
          value={external}
          onChange={(v) => set("access.external", v)}
        />
      </Field>
    </section>
  );
}

/** 安全対策：どの権限や段階でも外せない歯止め。内容といまの状態を常に示す（Q113） */
export function Safety() {
  const list = useLive<SafetyDevice[]>("/api/access/safety", ["settings"]);
  return (
    <section className="section" aria-labelledby="safety-h">
      <SectionHead
        id="safety-h"
        title="安全対策"
        note="GitHub などの操作に常に適用します。設定では解除できません。"
        more="安全対策で拒否した操作は、理由を社員に伝え、記録に残します。"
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
                    <span className="k">状態</span>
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
