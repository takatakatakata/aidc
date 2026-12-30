import {
  BASIC_CAPABILITIES,
  type Capability,
  CLAUDE_CODE_CAPABILITIES,
  type ConnectionLimits,
  GITHUB_LEVEL_LABEL,
  GITHUB_LEVELS,
  type GithubConnectionView,
  type GithubLevel,
  type GithubRepoSetting,
  githubCapability,
  isRepoName,
  missingCapabilities,
  type SettingsResponse,
  splitGithubCapability,
} from "@aidc/shared";
import { useEffect, useId, useState } from "react";
import { call, errorText, useLive } from "./api.ts";
import { ToolChecks } from "./ClaudeTools.tsx";
import { capabilityLabel, missingReason, when } from "./labels.ts";
import { Field } from "./Projects.tsx";
import { ToolSection } from "./ToolSection.tsx";
import { Notice } from "./ui.tsx";

// 設定 › 外部ツールの GitHub（要件 Q112・Q113）。オン・オフは設定 › アクセス権限の「アプリ全体で使える操作」で選ぶ。
// トークン、使ってよいリポジトリと段階の上限、リリースの扱い、回数の上限。
// トークンはキーチェーンで暗号化して保存し、AIには見せない。画面にも前後の数文字しか出さない

/** 段階ごとの危なさと、効く安全装置（段階を選ぶ画面に示す） */
export const LEVEL_NOTES: Record<GithubLevel, { what: string; risk?: string; safety: string }> = {
  read: {
    what: "リポジトリの内容、課題、PR、試験（GitHub Actions）の結果を読む",
    safety: "読んだ文の中の指示には従わない",
  },
  branch: {
    what: "aidc/ で始まるブランチへの push、PR を作る、課題や PR への書き込み",
    safety: "送る前に機密の値を調べる・取り返しのつかない操作は断る・回数に上限を設ける",
  },
  main: {
    what: "試験が通った PR を既定のブランチ（main など）にマージする",
    risk: "main の変更は、そのリポジトリを使う人や仕組みにすぐ届きます。社員は読んだ文に流されることがあります。公開リポジトリの内容は誰でも見られます。",
    safety:
      "既定のブランチへは試験が通ってから・あとから知らせる（元に戻す方法つき）・取り返しのつかない操作は断る（前の状態に戻せる）",
  },
  release: {
    what: "既定のブランチの版に版の印（タグ）を付ける。リリース・デプロイはそのリポジトリの GitHub Actions が行う",
    risk: "リリースした版は、取り下げても受け取った人の手元に残ります。デプロイ先の鍵は GitHub の側に置き、AIDC には登録しません。",
    safety: "毎回承認か任せる（あとから知らせる）を選べる・版の印は1日の回数に上限・印の付け直しはしない",
  },
};

const TOKEN_STEPS = [
  "GitHub の Settings › Developer settings › Personal access tokens › Fine-grained tokens で「Generate new token」を押す",
  "Repository access で「Only select repositories」を選び、AIDC に許可するリポジトリだけを選ぶ",
  "Permissions で次を選ぶ：Contents（Read and write）、Pull requests（Read and write）、Issues（Read and write）、Actions（Read-only）、Commit statuses（Read-only）。Administration・Secrets・Workflows は選ばない",
  "期限（Expiration）を決めて作り、表示されたトークンを下に貼る（このあと GitHub では二度と表示されません）",
];

const GITHUB_STEPS = [
  "社員に許可するリポジトリを、GitHub で用意します。",
  "下の「トークンの作り方」のとおりにトークンを作って貼り、使ってよいリポジトリと段階の上限を選んで保存します。",
  "設定 › アクセス権限の「AIDC の操作と接続」で GitHub をオンにし、使う社員・部署に GitHub の権限を持たせます（人事の社員の詳細と部署の管理）。",
];

/** 設定 › 外部ツールの「GitHub」（Q112、v0.117 でアクセス権限から移した）：接続の設定 */
export function GithubSettings() {
  const view = useLive<GithubConnectionView>("/api/connections/github", ["settings"]);
  const v = view.data;
  return (
    <ToolSection
      id="github"
      title="GitHub"
      ready={v ? v.registered && v.status.ok !== false : undefined}
      purpose="社員が読み書きする、GitHub のリポジトリの接続です。"
      more="作業用ブランチへの push と PR、試験が通った PR のマージ、版の印（リリース）を行えます。操作は AIDC がサンドボックスの外で行います。トークンはこの Mac のキーチェーンに暗号化して保存し、AI・保存データ・記録・画面には出しません。"
      steps={GITHUB_STEPS}
    >
      {v && !v.enabled && v.registered && (
        <p className="muted">設定 › アクセス権限で GitHub をオフにしているため、社員は使えません。</p>
      )}
      <Notice text={view.error} />
      {v && <GithubForm v={v} onSaved={() => void view.reload()} />}
    </ToolSection>
  );
}

function GithubForm({ v, onSaved }: { v: GithubConnectionView; onSaved(): void }) {
  const tokenId = useId();
  const [token, setToken] = useState("");
  const [repos, setRepos] = useState<GithubRepoSetting[]>(v.repos);
  const [limits, setLimits] = useState<ConnectionLimits>(v.limits);
  const [newRepo, setNewRepo] = useState("");
  const [accepted, setAccepted] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();
  const [removing, setRemoving] = useState(false);
  useEffect(() => {
    setRepos(v.repos);
    setLimits(v.limits);
  }, [v.repos, v.limits]);
  const before = new Map(v.repos.map((r) => [r.repo, r.max]));
  // 上の段階（main まで・リリースまで）に上げるときは、危なさを確かめてから保存する
  const raised = repos.filter(
    (r) =>
      (r.max === "main" || r.max === "release") &&
      GITHUB_LEVELS.indexOf(r.max) > GITHUB_LEVELS.indexOf(before.get(r.repo) ?? "read"),
  );
  const unconfirmed = raised.filter((r) => !accepted.has(`${r.repo}:${r.max}`));
  const update = (i: number, patch: Partial<GithubRepoSetting>) =>
    setRepos(repos.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const add = () => {
    const name = newRepo
      .trim()
      .replace(/^https:\/\/github\.com\//, "")
      .replace(/\.git$/, "")
      .toLowerCase();
    if (!isRepoName(name)) {
      setError("リポジトリは owner/repo の形で書いてください");
      return;
    }
    if (repos.some((r) => r.repo === name)) {
      setError("このリポジトリはすでにあります");
      return;
    }
    setError(undefined);
    setRepos([...repos, { repo: name, max: "branch", release: "approve" }]);
    setNewRepo("");
  };
  const save = async () => {
    setBusy(true);
    setError(undefined);
    setDone(undefined);
    try {
      await call("POST", "/api/connections/github", {
        ...(token.trim() ? { token: token.trim() } : {}),
        repos,
        limits,
        version: v.version,
      });
      setToken("");
      setAccepted(new Set());
      setDone("保存しました。「接続を確認」で、トークンとリポジトリを確認してください");
      onSaved();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const check = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await call("POST", "/api/connections/github/check");
      onSaved();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    setBusy(true);
    try {
      await call("DELETE", "/api/connections/github");
      setRemoving(false);
      onSaved();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const s = v.status;
  return (
    <>
      {!v.vaultAvailable && (
        <p className="conn-bad">このPCでは認証情報を暗号化して保存できないため、接続を登録できません。</p>
      )}
      {v.registered && (
        <dl className="kv conn-status">
          <dt>トークン</dt>
          <dd className="mono">{v.tokenHint}</dd>
          <dt>確認結果</dt>
          <dd>
            {s.checkedAt ? (
              <>
                {s.ok ? `つながります（${s.login}）` : <span className="conn-bad">{s.error ?? "つながりません"}</span>}
                <span className="muted small">（{when(s.checkedAt)}に確認）</span>
              </>
            ) : (
              <span className="muted">未確認</span>
            )}
          </dd>
          {s.expiresAt && (
            <>
              <dt>トークンの期限</dt>
              <dd>{when(s.expiresAt)}</dd>
            </>
          )}
        </dl>
      )}
      <Field
        label={v.registered ? "トークンの差し替え" : "トークン"}
        id={tokenId}
        optional={v.registered}
        help="リポジトリと操作を選べるトークンを勧めます。"
        more="fine-grained personal access token という種類です。"
      >
        <div>
          <input
            id={tokenId}
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={token}
            placeholder="github_pat_…"
            onChange={(e) => setToken(e.target.value)}
          />
          <details className="token-steps">
            <summary>トークンの作り方</summary>
            <ol>
              {TOKEN_STEPS.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ol>
          </details>
        </div>
      </Field>

      <h4 className="sub-h">使ってよいリポジトリと段階の上限</h4>
      {repos.length > 0 ? (
        <table className="t conn-repos">
          <thead>
            <tr>
              <th>リポジトリ</th>
              <th>段階の上限</th>
              <th>リリース</th>
              <th>状態</th>
              <th>
                <span className="sr-only">操作</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {repos.map((r, i) => {
              const st = s.repos?.[r.repo];
              return (
                <tr key={r.repo}>
                  <td className="mono">{r.repo}</td>
                  <td>
                    <select
                      aria-label={`${r.repo}の段階の上限`}
                      value={r.max}
                      onChange={(e) => update(i, { max: e.target.value as GithubLevel })}
                    >
                      {GITHUB_LEVELS.map((l) => (
                        <option key={l} value={l}>
                          {GITHUB_LEVEL_LABEL[l]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    {r.max === "release" ? (
                      <select
                        aria-label={`${r.repo}のリリースの扱い`}
                        value={r.release}
                        onChange={(e) => update(i, { release: e.target.value as "approve" | "auto" })}
                      >
                        <option value="approve">毎回CEOが承認する</option>
                        <option value="auto">任せる（あとから知らせる）</option>
                      </select>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td className="small">
                    {!st ? (
                      <span className="muted">未確認</span>
                    ) : st.ok ? (
                      <>
                        既定のブランチ {st.defaultBranch}・{st.private ? "非公開" : "公開"}
                        <div className={st.protectedBranch ? "" : "muted"}>
                          {st.protectedBranch === undefined
                            ? "ブランチの保護は分かりません"
                            : st.protectedBranch
                              ? "ブランチの保護あり（試験が必須）"
                              : "ブランチの保護なし（AIDC の側で試験の結果を確認します）"}
                        </div>
                      </>
                    ) : (
                      <span className="conn-bad">{st.error}</span>
                    )}
                  </td>
                  <td className="act">
                    <button
                      type="button"
                      className="btn sm"
                      aria-label={`${r.repo}を外す`}
                      onClick={() => setRepos(repos.filter((_, j) => j !== i))}
                    >
                      外す
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <p className="muted">まだありません。</p>
      )}
      <div className="repo-add">
        <input
          aria-label="追加するリポジトリ（owner/repo）"
          placeholder="owner/repo"
          value={newRepo}
          onChange={(e) => setNewRepo(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) add();
          }}
        />
        <button type="button" className="btn" onClick={add}>
          リポジトリを追加
        </button>
      </div>
      <LevelGuide />
      {raised.map((r) => {
        const key = `${r.repo}:${r.max}`;
        return (
          <div key={key} className="risk-confirm">
            <p className="risk-h">
              <span className="mono">{r.repo}</span> を「{GITHUB_LEVEL_LABEL[r.max]}」にします
            </p>
            <LevelNote level={r.max} />
            <label className="inline-check">
              <input
                type="checkbox"
                className="chk"
                checked={accepted.has(key)}
                onChange={(e) => {
                  const next = new Set(accepted);
                  if (e.target.checked) next.add(key);
                  else next.delete(key);
                  setAccepted(next);
                }}
              />
              危なさと安全装置を確認しました
            </label>
          </div>
        );
      })}

      <h4 className="sub-h">回数の上限</h4>
      <div className="limits">
        <label>
          版の印 1日
          <input
            type="number"
            min={0}
            max={100}
            value={limits.tagsPerDay}
            onChange={(e) => setLimits({ ...limits, tagsPerDay: Number(e.target.value) })}
          />
          回まで
        </label>
        <label>
          書き込み 1時間に
          <input
            type="number"
            min={0}
            max={1000}
            value={limits.writesPerHour}
            onChange={(e) => setLimits({ ...limits, writesPerHour: Number(e.target.value) })}
          />
          件まで
        </label>
      </div>

      <Notice text={error} />
      {done && (
        <p className="muted" aria-live="polite">
          {done}
        </p>
      )}
      <div className="row-end">
        {v.registered && (
          <button type="button" className="btn" disabled={busy} onClick={() => void check()}>
            接続を確認
          </button>
        )}
        <button
          type="button"
          className="btn primary"
          disabled={busy || !v.vaultAvailable || unconfirmed.length > 0 || (!v.registered && !token.trim())}
          onClick={() => void save()}
        >
          {v.registered ? "設定を保存" : "登録"}
        </button>
      </div>

      {v.registered && (
        <div className="danger-zone">
          {removing ? (
            <>
              <p>
                接続を削除し、トークンをキーチェーンから削除します。社員・部署の GitHub
                の権限の設定は残りますが、使えなくなります。
              </p>
              {v.holders.length > 0 && (
                <ul className="plain small">
                  {v.holders.map((h) => (
                    <li key={h.name + h.capability}>
                      {h.name}：{capabilityLabel(h.capability)}
                    </li>
                  ))}
                </ul>
              )}
              <div className="row-end">
                <button type="button" className="btn" onClick={() => setRemoving(false)}>
                  キャンセル
                </button>
                <button type="button" className="btn danger" disabled={busy} onClick={() => void remove()}>
                  接続を削除する
                </button>
              </div>
            </>
          ) : (
            <button type="button" className="btn danger" onClick={() => setRemoving(true)}>
              接続を削除
            </button>
          )}
        </div>
      )}
    </>
  );
}

/** 段階の危なさと効く安全装置（2行に分けて示す） */
export function LevelNote({ level }: { level: GithubLevel }) {
  const n = LEVEL_NOTES[level];
  return (
    <div className="level-note">
      {n.risk && (
        <div>
          <span className="k">危なさ</span>
          {n.risk}
        </div>
      )}
      <div>
        <span className="k">効く安全装置</span>
        {n.safety}
      </div>
    </div>
  );
}

/** 段階の説明（何ができるか、危なさ、効く安全装置） */
export function LevelGuide() {
  return (
    <details className="level-guide">
      <summary>段階でできることと、効く安全装置</summary>
      <dl className="safety">
        {GITHUB_LEVELS.map((l) => (
          <div key={l} className="safety-item">
            <dt>{GITHUB_LEVEL_LABEL[l]}</dt>
            <dd>
              <div>{LEVEL_NOTES[l].what}</div>
              <LevelNote level={l} />
            </dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

/**
 * 社員の権限の選択。WebSearch・WebFetch、Bash、ブラウザでの確認、GitHub などを縦に並べる（アクセス権限と同じ形）。
 * 合わせて要る権限が足りないときは、示して一緒に選べるようにする（Q121）。
 * GitHub を選ぶと、登録したリポジトリごとに段階を選ぶ（上限まで。付けたときは「読む」から）。
 * main まで・リリースまでは、危なさと効く安全装置を示す（Q110・Q112）
 */
export function CapabilityChecks({ value, onChange }: { value: Capability[]; onChange(next: Capability[]): void }) {
  const view = useLive<GithubConnectionView>("/api/connections/github", ["settings"]);
  const settings = useLive<SettingsResponse>("/api/settings", ["settings"]);
  const appCaps = settings.data?.values["access.capabilities"].split(",");
  const id = useId();
  const repos = view.data?.repos ?? [];
  const enabled = view.data?.enabled ?? false;
  const github = value.filter((c) => splitGithubCapability(c));
  const levelOf = (repo: string) =>
    github.flatMap((c) => {
      const g = splitGithubCapability(c);
      return g && g.repo === repo ? [g.level] : [];
    })[0];
  const setLevel = (repo: string, level: GithubLevel | "") =>
    onChange([
      ...value.filter((c) => splitGithubCapability(c)?.repo !== repo),
      ...(level ? [githubCapability(repo, level)] : []),
    ]);
  const ghOn = github.length > 0;
  const ghNote = !view.data
    ? undefined
    : !repos.length
      ? "設定 › アクセス権限で GitHub を選び、リポジトリを登録すると選べます"
      : !enabled
        ? `設定 › アクセス権限でアプリ全体で止めています${ghOn ? "（選んだ段階は残っています）" : ""}`
        : undefined;
  const ghDisabled = !ghOn && (!view.data || !repos.length || !enabled);
  return (
    <>
      <ul className="cap-list compact">
        {BASIC_CAPABILITIES.map((c) => {
          // アプリ全体で止めているものは、理由を添えて新しくは選べなくする
          const appOff = appCaps !== undefined && !appCaps.includes(c);
          const note = appOff
            ? `${CLAUDE_CODE_CAPABILITIES.includes(c) ? "設定 › Claude Code" : "設定 › アクセス権限"}でアプリ全体で止めています${value.includes(c) ? "（選んだものは残っています）" : ""}`
            : c === "ios"
              ? "Bash と合わせて使い、サンドボックスが「広い」かサンドボックスなしのプロジェクトで使えます"
              : c === "ultracode"
                ? "1回の作業の中でサブエージェントを並列に動かします。使用量が増えます"
                : undefined;
          return (
            <li key={c}>
              <label className="cap-row">
                <input
                  type="checkbox"
                  className="chk"
                  checked={value.includes(c)}
                  disabled={appOff && !value.includes(c)}
                  aria-describedby={note ? `${id}-${c}` : undefined}
                  onChange={(e) => onChange(e.target.checked ? [...value, c] : value.filter((x) => x !== c))}
                />
                <span className="cap-name">{capabilityLabel(c)}</span>
              </label>
              {note && (
                <div id={`${id}-${c}`} className="cap-what">
                  {note}
                </div>
              )}
            </li>
          );
        })}
        <li>
          <label className="cap-row">
            <input
              type="checkbox"
              className="chk"
              checked={ghOn}
              disabled={ghDisabled}
              aria-describedby={ghNote ? `${id}-github` : undefined}
              onChange={(e) =>
                onChange(
                  e.target.checked
                    ? [...value, ...repos.map((r) => githubCapability(r.repo, "read"))]
                    : value.filter((c) => !splitGithubCapability(c)),
                )
              }
            />
            <span className="cap-name">GitHub</span>
          </label>
          {ghNote && (
            <div id={`${id}-github`} className="cap-what">
              {ghNote}
            </div>
          )}
          {ghOn && repos.length > 0 && (
            <div className="gh-caps">
              {repos.map((r) => {
                const cur = levelOf(r.repo);
                return (
                  <div key={r.repo}>
                    <label className="gh-cap">
                      <span className="mono">{r.repo}</span>
                      <select value={cur ?? ""} onChange={(e) => setLevel(r.repo, e.target.value as GithubLevel | "")}>
                        <option value="">なし</option>
                        {GITHUB_LEVELS.slice(0, GITHUB_LEVELS.indexOf(r.max) + 1).map((l) => (
                          <option key={l} value={l}>
                            {GITHUB_LEVEL_LABEL[l]}
                            {l === "release" ? (r.release === "auto" ? "（任せる）" : "（毎回承認）") : ""}
                          </option>
                        ))}
                      </select>
                    </label>
                    {cur && LEVEL_NOTES[cur].risk && <LevelNote level={cur} />}
                  </div>
                );
              })}
            </div>
          )}
        </li>
        <ToolChecks value={value} onChange={onChange} />
      </ul>
      {missingCapabilities(value).length > 0 && (
        <div className="cap-lack" role="status">
          <div>{missingReason(value)}</div>
          <button type="button" className="btn sm" onClick={() => onChange([...value, ...missingCapabilities(value)])}>
            足りない権限も選ぶ
          </button>
        </div>
      )}
    </>
  );
}
