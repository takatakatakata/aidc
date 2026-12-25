import {
  BASIC_CAPABILITIES,
  type BasicCapability,
  type Capability,
  CLAUDE_CODE_CAPABILITIES,
  type Department,
  type Employee,
  GITHUB_LEVEL_LABEL,
  GITHUB_LEVELS,
  type GithubConnectionView,
  type GithubLevel,
  githubCapability,
  isToolCapability,
  missingCapabilities,
  type SettingsResponse,
  splitGithubCapability,
} from "@aidc/shared";
import { useEffect, useId, useRef, useState } from "react";
import { Avatar } from "./Avatar.tsx";
import { ApiError, call, errorText, useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { CapabilityChecks, LEVEL_NOTES, LevelNote } from "./GithubSettings.tsx";
import { capabilitiesLabel, capabilityLabel, missingReason, POSITION, shortCapability } from "./labels.ts";
import { Notice } from "./ui.tsx";

// 社員の権限の付け方（要件 Q110・Q121）：部署の管理に置く「社員 × 権限」の一覧と、配属するときの確かめ。
// 権限は部長もメンバーも1人ずつ持つ。部署そのものは権限を持たない

/** 社員が使えるスキル・プラグイン・MCP（役割・社員・プロジェクトから。Q125） */
const toolsOf = (e: Employee) => {
  const list = e.effective.filter((c) => isToolCapability(c.capability)).map((c) => shortCapability(c.capability));
  return list.length ? list.join("、") : <span className="muted">なし</span>;
};

const same = (a: readonly Capability[], b: readonly Capability[]) =>
  a.length === b.length && a.every((c) => b.includes(c));
interface Draft {
  version: number;
  list: Capability[];
}

/** チェックか選択の1マス。スマホでは権限の名前を横に出す */
function Cell({
  label,
  title,
  checked,
  mixed,
  disabled,
  onChange,
}: {
  label: string;
  title: string;
  checked: boolean;
  mixed?: boolean;
  disabled?: boolean;
  onChange(on: boolean): void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = Boolean(mixed);
  }, [mixed]);
  return (
    <label className="cap-cell">
      <input
        ref={ref}
        type="checkbox"
        className="chk"
        aria-label={label}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="cap-cell-t" aria-hidden="true">
        {title}
      </span>
    </label>
  );
}

/** 部長とメンバーの権限の一覧。1人ずつでも、権限ごとに全員まとめてでも変えられる。「保存する」で確定する */
export function DeptCapabilities({ d, members }: { d: Department; members: Employee[] }) {
  const gh = useLive<GithubConnectionView>("/api/connections/github", ["settings"]);
  const settings = useLive<SettingsResponse>("/api/settings", ["settings"]);
  const appCaps = settings.data?.values["access.capabilities"].split(",");
  const [draft, setDraft] = useState<Record<string, Draft>>({});
  const [error, setError] = useState<string>();
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const listOf = (e: Employee) => draft[e.id]?.list ?? e.capabilities;
  const changed = members.filter((e) => draft[e.id] && !same(listOf(e), e.capabilities));
  const put = (people: Employee[], next: (list: Capability[]) => Capability[]) =>
    setDraft((cur) => ({
      ...cur,
      ...Object.fromEntries(
        people.map((e) => [
          e.id,
          { version: cur[e.id]?.version ?? e.version, list: next(cur[e.id]?.list ?? e.capabilities) },
        ]),
      ),
    }));
  const reset = () => {
    setDraft({});
    setError(undefined);
    setStale(false);
  };
  const save = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await call("POST", `/api/departments/${d.id}/capabilities`, {
        people: changed.map((e) => ({ id: e.id, version: draft[e.id]?.version, capabilities: listOf(e) })),
      });
      reset();
    } catch (e) {
      setError(errorText(e));
      setStale(e instanceof ApiError && e.stale);
    } finally {
      setBusy(false);
    }
  };

  const off = (c: BasicCapability) => appCaps !== undefined && !appCaps.includes(c);
  const toggle = (c: BasicCapability, on: boolean) => (list: Capability[]) =>
    on ? (list.includes(c) ? list : [...list, c]) : list.filter((x) => x !== c);

  // GitHub はリポジトリごとに1列。登録を外したリポジトリの権限を持つ社員がいれば、その列も出す
  const repoOf = (list: readonly Capability[]) => list.flatMap((c) => splitGithubCapability(c)?.repo ?? []);
  const repos = [
    ...new Set([...(gh.data?.repos ?? []).map((r) => r.repo), ...members.flatMap((e) => repoOf(listOf(e)))]),
  ];
  const levelOf = (list: readonly Capability[], repo: string) =>
    list.flatMap((c) => {
      const g = splitGithubCapability(c);
      return g?.repo === repo ? [g.level] : [];
    })[0];
  const setLevel = (repo: string, level: GithubLevel | "") => (list: Capability[]) => [
    ...list.filter((c) => splitGithubCapability(c)?.repo !== repo),
    ...(level ? [githubCapability(repo, level)] : []),
  ];
  const levels = (repo: string, cur?: GithubLevel) => {
    const max = gh.data?.enabled ? gh.data.repos.find((r) => r.repo === repo)?.max : undefined;
    return GITHUB_LEVELS.filter((l, i) => l === cur || (max !== undefined && i <= GITHUB_LEVELS.indexOf(max)));
  };
  // 危なさのある段階を新しく選んだときは、危なさと効く安全装置を示す
  const risky = [
    ...new Set(
      changed.flatMap((e) =>
        listOf(e).flatMap((c) => {
          const g = splitGithubCapability(c);
          return g && LEVEL_NOTES[g.level].risk && !e.capabilities.includes(c) ? [g.level] : [];
        }),
      ),
    ),
  ];
  const lacking = members.flatMap((e) => {
    const list = missingCapabilities(listOf(e));
    return list.length ? [{ e, list }] : [];
  });

  if (!members.length) return <p className="muted">社員がいません。</p>;
  return (
    <>
      <table className="t mid caps-t">
        <thead>
          <tr>
            <th>社員</th>
            {BASIC_CAPABILITIES.map((c) => (
              <th key={c}>
                {shortCapability(c)}
                {off(c) && <small>停止中</small>}
              </th>
            ))}
            {repos.map((r) => (
              <th key={r}>
                GitHub<small>{r}</small>
                {gh.data && !gh.data.enabled && <small>停止中</small>}
              </th>
            ))}
            <th>
              スキル・プラグイン・MCP<small>役割と社員の詳細で付ける</small>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr className="all">
            <th scope="row">全員</th>
            {BASIC_CAPABILITIES.map((c) => {
              const n = members.filter((e) => listOf(e).includes(c)).length;
              return (
                <td key={c}>
                  <Cell
                    label={`全員：${shortCapability(c)}`}
                    title={`${shortCapability(c)}${off(c) ? "（アプリ全体で停止中）" : ""}`}
                    checked={n === members.length}
                    mixed={n > 0 && n < members.length}
                    disabled={off(c) && n === 0}
                    onChange={(on) => put(members, toggle(c, on && !off(c)))}
                  />
                </td>
              );
            })}
            {repos.map((r) => {
              const all = new Set(members.map((e) => levelOf(listOf(e), r) ?? ""));
              const cur = all.size === 1 ? [...all][0] : "mixed";
              return (
                <td key={r}>
                  <label className="cap-cell">
                    <span className="cap-cell-t">GitHub「{r}」</span>
                    <select
                      aria-label={`全員：GitHub「${r}」`}
                      value={cur}
                      onChange={(e) => put(members, setLevel(r, e.target.value as GithubLevel | ""))}
                    >
                      {cur === "mixed" && (
                        <option value="mixed" disabled>
                          社員ごとに違う
                        </option>
                      )}
                      <option value="">なし</option>
                      {levels(r, cur && cur !== "mixed" ? cur : undefined).map((l) => (
                        <option key={l} value={l}>
                          {GITHUB_LEVEL_LABEL[l]}
                        </option>
                      ))}
                    </select>
                  </label>
                </td>
              );
            })}
            <td />
          </tr>
          {members.map((e) => {
            const list = listOf(e);
            return (
              <tr key={e.id} className={changed.includes(e) ? "changed" : undefined}>
                <th scope="row">
                  <span className="avname">
                    <Avatar look={e.appearance} position={e.position} />
                    <span>
                      {e.name}
                      <small>{POSITION[e.position]}</small>
                    </span>
                  </span>
                </th>
                {BASIC_CAPABILITIES.map((c) => (
                  <td key={c}>
                    <Cell
                      label={`${e.name}：${shortCapability(c)}`}
                      title={`${shortCapability(c)}${off(c) ? "（アプリ全体で停止中）" : ""}`}
                      checked={list.includes(c)}
                      disabled={off(c) && !list.includes(c)}
                      onChange={(on) => put([e], toggle(c, on))}
                    />
                  </td>
                ))}
                {repos.map((r) => {
                  const cur = levelOf(list, r);
                  return (
                    <td key={r}>
                      <label className="cap-cell">
                        <span className="cap-cell-t">GitHub「{r}」</span>
                        <select
                          aria-label={`${e.name}：GitHub「${r}」`}
                          value={cur ?? ""}
                          onChange={(ev) => put([e], setLevel(r, ev.target.value as GithubLevel | ""))}
                        >
                          <option value="">なし</option>
                          {levels(r, cur).map((l) => (
                            <option key={l} value={l}>
                              {GITHUB_LEVEL_LABEL[l]}
                            </option>
                          ))}
                        </select>
                      </label>
                    </td>
                  );
                })}
                <td className="small">{toolsOf(e)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {(BASIC_CAPABILITIES.some(off) || (repos.length > 0 && gh.data && !gh.data.enabled)) && (
        <p className="muted small">
          停止中の権限は、
          {BASIC_CAPABILITIES.some((c) => off(c) && CLAUDE_CODE_CAPABILITIES.includes(c))
            ? BASIC_CAPABILITIES.some((c) => off(c) && !CLAUDE_CODE_CAPABILITIES.includes(c))
              ? "設定 › Claude Code と設定 › アクセス権限"
              : "設定 › Claude Code"
            : "設定 › アクセス権限"}
          で、アプリ全体で止めています。選べるようにするには、先にそちらで選びます。
        </p>
      )}
      {lacking.length > 0 && (
        <div className="cap-lack" role="status">
          <div>
            {lacking.map(({ e, list }) => (
              <div key={e.id}>
                {e.name}：{missingReason(listOf(e))}
                {list.some((c) => off(c as BasicCapability)) && "（アプリ全体で止めています）"}
              </div>
            ))}
          </div>
          <button
            type="button"
            className="btn sm"
            onClick={() =>
              put(
                lacking.map((x) => x.e),
                (list) => [...list, ...missingCapabilities(list)],
              )
            }
          >
            足りない権限も選ぶ
          </button>
        </div>
      )}
      {risky.map((l) => (
        <div key={l} className="cap-risk">
          <b className="strong">GitHub「{GITHUB_LEVEL_LABEL[l]}」</b>
          <LevelNote level={l} />
        </div>
      ))}
      <Notice text={error} onRetry={stale ? reset : undefined} />
      <div className="row-end">
        <span className="note-left" aria-live="polite">
          {changed.length
            ? `${changed.length}名の権限を変えています。保存すると、次の実行から使います。`
            : "チェックを変えて「保存する」を押します。次の実行から使います。"}
        </span>
        <button type="button" className="btn" disabled={!changed.length || busy} onClick={reset}>
          やめる
        </button>
        <button type="button" className="btn primary" disabled={!changed.length || busy} onClick={() => void save()}>
          保存する
        </button>
      </div>
    </>
  );
}

/** 配属・任命の画面で、その人のいまの権限を確かめ、その場で変える。前の部長がいれば、その権限にそろえられる */
export function AssignCapabilities({
  e,
  value,
  onChange,
  previousId,
}: {
  e: Employee;
  value: Capability[];
  onChange(next: Capability[]): void;
  previousId?: string;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const github = value.filter((c) => splitGithubCapability(c));
  return (
    <div className="assign-caps">
      <div>
        <span className="k">権限</span>
        {value.length ? (
          capabilitiesLabel(value)
        ) : (
          <b className="strong">1つも持っていません（ファイルの読み書きだけ）</b>
        )}
      </div>
      {github.length > 0 && (
        <p className="assign-strong">
          {e.name}は、{github.map(capabilityLabel).join("、")}の権限を持ったまま移ります。
        </p>
      )}
      <div className="assign-act">
        <button type="button" className="btn sm" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
          {open ? "権限を閉じる" : "権限を変える"}
        </button>
        <MatchPrevious previousId={previousId} value={value} onChange={onChange} />
      </div>
      <div id={id}>{open && <CapabilityChecks value={value} onChange={onChange} />}</div>
    </div>
  );
}

/** 前の部長と同じ権限にするボタン。権限が違うときだけ出す */
export function MatchPrevious({
  previousId,
  value,
  onChange,
}: {
  previousId?: string;
  value: Capability[];
  onChange(next: Capability[]): void;
}) {
  const { org } = useApp();
  const prev = previousId ? org?.employees.find((x) => x.id === previousId) : undefined;
  if (!prev || same(prev.capabilities, value)) return null;
  return (
    <button
      type="button"
      className="btn sm"
      title={capabilitiesLabel(prev.capabilities)}
      onClick={() => onChange([...prev.capabilities])}
    >
      前の部長（{prev.name}）と同じ権限にする
    </button>
  );
}
