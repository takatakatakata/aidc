import {
  BASIC_CAPABILITIES,
  type Capability,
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
import { useEffect, useId, useRef, useState } from "react";
import { call, errorText, useLive } from "./api.ts";
import { ToolChecks } from "./ClaudeTools.tsx";
import { useUnsaved } from "./context.tsx";
import { capabilityLabel, missingReason, when } from "./labels.ts";
import { Field } from "./Projects.tsx";
import { ToolSection } from "./ToolSection.tsx";
import { Notice } from "./ui.tsx";

// 設定 › ツールの GitHub（要件 Q112・Q113）。オン・オフは同じ画面の「社員に許可するツール」で選ぶ。
// トークン、許可するリポジトリ、リリースの扱い、回数の上限。
// トークンはキーチェーンで暗号化して保存し、AIには見せない。画面にも前後の数文字しか出さない

/** 段階ごとのリスクと、安全対策（段階を選ぶ画面に示す） */
export const LEVEL_NOTES: Record<GithubLevel, { what: string; risk?: string; safety: string }> = {
  read: {
    what: "リポジトリの内容、課題、PR、テスト（GitHub Actions）の結果の読み取り",
    safety: "読み取った文章に含まれる指示には従わない",
  },
  branch: {
    what: "aidc/ で始まるブランチへの push、PR の作成、課題や PR への書き込み",
    safety: "送信前の機密情報チェック・取り消せない操作の拒否・操作回数の制限",
  },
  main: {
    what: "テストに合格した PR の、既定のブランチ（main など）へのマージ",
    risk: "main の変更は、そのリポジトリを使う人やシステムにすぐ反映されます。社員が、読み取った文章の影響で誤った操作をすることがあります。公開リポジトリの内容は誰でも見られます。",
    safety: "テスト合格後のみマージ・事後の通知（元に戻す方法つき）・取り消せない操作の拒否（前の状態に戻せる）",
  },
  release: {
    what: "既定のブランチへのバージョンタグの追加。リリース・デプロイは、そのリポジトリの GitHub Actions が行う",
    risk: "リリースしたものは、取り下げても受け取った人の手元に残ります。デプロイ先の認証情報は GitHub に保存し、AIDC には登録しません。",
    safety: "毎回承認か自動（事後に通知）を選択・バージョンタグは1日の回数を制限・タグの付け直しはしない",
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
  "下の「トークンの作り方」に沿ってトークンを作成して貼り付け、許可するリポジトリと操作の上限を選んで保存します。",
  "設定 › ツールで GitHub をオンにし、使う社員に GitHub の権限を付与します（「人事」の社員の詳細か、部署の「権限を変更」）。",
];

/** 設定 › ツールの「GitHub」（Q112、v0.117 でアクセス権限から移した）：接続の設定 */
export function GithubSettings() {
  const view = useLive<GithubConnectionView>("/api/connections/github", ["settings"]);
  const v = view.data;
  return (
    <ToolSection
      id="github"
      title="GitHub"
      ready={v ? v.registered && v.status.ok !== false : undefined}
      purpose="社員が読み書きする、GitHub のリポジトリの接続です。"
      more="作業用ブランチへの push と PR、テストに合格した PR のマージ、バージョンタグの追加（リリース）を行えます。操作は AIDC がサンドボックスの外で行います。トークンはこの Mac のキーチェーンに暗号化して保存し、AI・保存データ・記録・画面には表示しません。"
      steps={GITHUB_STEPS}
    >
      {v && !v.enabled && v.registered && <p>設定 › ツールで GitHub をオフにしているため、社員は使えません。</p>}
      <Notice text={view.error} />
      {v && <GithubForm v={v} onSaved={() => void view.reload()} />}
    </ToolSection>
  );
}

/** 回数の上限が、入力できる範囲の整数か */
const inside = (n: number, max: number) => Number.isInteger(n) && n >= 0 && n <= max;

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
  const [need, setNeed] = useState<string>();
  const tokenRef = useRef<HTMLInputElement>(null);
  useUnsaved(
    Boolean(token || newRepo) ||
      JSON.stringify(repos) !== JSON.stringify(v.repos) ||
      JSON.stringify(limits) !== JSON.stringify(v.limits),
  );
  const badLimit = !inside(limits.tagsPerDay, 100) || !inside(limits.writesPerHour, 1000);
  const before = new Map(v.repos.map((r) => [r.repo, r.max]));
  // 上の段階（マージ・リリース）に上げるときは、リスクを確かめてから保存する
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
      setError("リポジトリは owner/repo の形式で入力してください");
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
    const lack =
      !v.registered && !token.trim()
        ? "トークンを入力してください"
        : unconfirmed.length > 0
          ? "リスクと安全対策を確認し、チェックを付けてください"
          : badLimit
            ? "回数の上限を、入力できる範囲に直してください"
            : undefined;
    setNeed(lack);
    if (lack) {
      if (!v.registered && !token.trim()) tokenRef.current?.focus();
      return;
    }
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
                {s.ok ? `接続済み（${s.login}）` : <span className="conn-bad">{s.error ?? "接続できません"}</span>}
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
        help="対象のリポジトリと操作を限定できるトークンを推奨します。"
        more="fine-grained personal access token という種類のトークンです。"
      >
        <div>
          <input
            ref={tokenRef}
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

      <h4 className="sub-h">許可するリポジトリ</h4>
      {repos.length > 0 ? (
        <table className="t conn-repos">
          <thead>
            <tr>
              <th>リポジトリ</th>
              <th>操作の上限</th>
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
                      aria-label={`${r.repo}の操作の上限`}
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
                        <option value="approve">毎回CEOが承認</option>
                        <option value="auto">自動（事後に通知）</option>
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
                            ? "ブランチの保護：不明"
                            : st.protectedBranch
                              ? "ブランチの保護あり（テスト必須）"
                              : "ブランチの保護なし（AIDC がテスト結果を確認）"}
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
              リスクと安全対策を確認しました
            </label>
          </div>
        );
      })}

      <h4 className="sub-h">回数の上限</h4>
      <div className="limits">
        <label>
          バージョンタグ 1日
          <input
            type="number"
            min={0}
            max={100}
            value={limits.tagsPerDay}
            onChange={(e) => setLimits({ ...limits, tagsPerDay: Number(e.target.value) })}
          />
          回まで<span className="muted small">（0〜100）</span>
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
          件まで<span className="muted small">（0〜1000）</span>
        </label>
      </div>

      <Notice text={error} />
      {need && (
        <p className="need-text" role="alert">
          {need}
        </p>
      )}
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
        <button type="button" className="btn primary" disabled={busy || !v.vaultAvailable} onClick={() => void save()}>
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
                <button type="button" className="btn danger-fill" disabled={busy} onClick={() => void remove()}>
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

/** 段階のリスクと安全対策（2行に分けて示す） */
export function LevelNote({ level }: { level: GithubLevel }) {
  const n = LEVEL_NOTES[level];
  return (
    <div className="level-note">
      {n.risk && (
        <div>
          <span className="k">リスク</span>
          {n.risk}
        </div>
      )}
      <div>
        <span className="k">安全対策</span>
        {n.safety}
      </div>
    </div>
  );
}

/** 段階の説明（何ができるか、リスク、安全対策） */
export function LevelGuide() {
  return (
    <details className="level-guide">
      <summary>操作ごとの内容と安全対策</summary>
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
 * 社員の権限の選択。WebSearch・WebFetch、Bash、ブラウザでの確認、GitHub などを縦に並べる（設定 › ツールと同じ形）。
 * 合わせて要る権限が足りないときは、示して一緒に選べるようにする（Q121）。
 * GitHub を選ぶと、登録したリポジトリごとに段階を選ぶ（上限まで。付けたときは「読む」から）。
 * マージ・リリースは、リスクと安全対策を示す（Q110・Q112）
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
      ? "設定 › ツールで GitHub をオンにし、リポジトリを登録すると選べます"
      : !enabled
        ? `設定 › ツールで会社全体でオフにしています${ghOn ? "（選んだ内容は残っています）" : ""}`
        : undefined;
  const ghDisabled = !ghOn && (!view.data || !repos.length || !enabled);
  return (
    <>
      <ul className="cap-list compact">
        {BASIC_CAPABILITIES.map((c) => {
          // 会社全体でオフにしているものは、理由を添えて新しくは選べなくする
          const appOff = appCaps !== undefined && !appCaps.includes(c);
          const note = appOff
            ? `設定 › ツールで会社全体でオフにしています${value.includes(c) ? "（選んだものは残っています）" : ""}`
            : c === "ios"
              ? "Bash と合わせて使い、サンドボックスが「標準」かサンドボックスなしのプロジェクトで使えます"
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
                            {l === "release" ? (r.release === "auto" ? "（自動）" : "（毎回承認）") : ""}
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
