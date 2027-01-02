import {
  BASIC_CAPABILITIES,
  type BasicCapability,
  type Capability,
  type Department,
  type Employee,
  isToolCapability,
  type SettingsResponse,
} from "@aidc/shared";
import { useEffect, useId, useRef, useState } from "react";
import { Avatar } from "./Avatar.tsx";
import { ApiError, call, errorText, useLive } from "./api.ts";
import { CapabilityChecks } from "./CapabilityChecks.tsx";
import { useApp, usePlainGuard } from "./context.tsx";
import { capabilitiesLabel, POSITION, shortCapability } from "./labels.ts";
import { ActionPlace, Notice } from "./ui.tsx";

// 社員の権限の付け方（要件 Q110・Q121）：人事 › 部署に置く「社員 × 権限」の一覧と、配属するときの確かめ。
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

/** 部長とメンバーの権限の一覧。1人ずつでも、権限ごとに全員まとめてでも変えられる。「保存」で確定する */
export function DeptCapabilities({
  d,
  members,
  slot,
}: {
  d: Department;
  members: Employee[];
  slot: HTMLElement | null;
}) {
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
  usePlainGuard(changed.length > 0);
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

  if (!members.length) return <p className="muted">社員がいません。</p>;
  return (
    <>
      <div className="table-scroll">
        <table className="t mid caps-t">
          <thead>
            <tr>
              <th>社員</th>
              {BASIC_CAPABILITIES.map((c) => (
                <th key={c}>
                  {shortCapability(c)}
                  {off(c) && <small>オフ</small>}
                </th>
              ))}
              <th>
                スキル・プラグイン・MCP<small>役割と社員の詳細で変更</small>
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
                      title={`${shortCapability(c)}${off(c) ? "（会社全体でオフ）" : ""}`}
                      checked={n === members.length}
                      mixed={n > 0 && n < members.length}
                      disabled={off(c) && n === 0}
                      onChange={(on) => put(members, toggle(c, on && !off(c)))}
                    />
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
                        title={`${shortCapability(c)}${off(c) ? "（会社全体でオフ）" : ""}`}
                        checked={list.includes(c)}
                        disabled={off(c) && !list.includes(c)}
                        onChange={(on) => put([e], toggle(c, on))}
                      />
                    </td>
                  ))}
                  <td className="small">{toolsOf(e)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {BASIC_CAPABILITIES.some(off) && (
        <p className="muted small">選べない権限は、会社全体でオフです。「設定 › ツール」でオンにできます。</p>
      )}
      <Notice text={error} onRetry={stale ? reset : undefined} />
      <ActionPlace slot={slot}>
        <span className="note-left" aria-live="polite">
          {changed.length ? `${changed.length}名の変更があります` : "次の実行から反映します"}
        </span>
        <button type="button" className="btn" disabled={!changed.length || busy} onClick={reset}>
          元に戻す
        </button>
        <button type="button" className="btn primary" disabled={!changed.length || busy} onClick={() => void save()}>
          保存
        </button>
      </ActionPlace>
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
      <div className="assign-act">
        <button type="button" className="btn sm" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
          {open ? "権限を閉じる" : "権限を変更"}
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
