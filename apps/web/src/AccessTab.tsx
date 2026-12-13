import type { AccessDestination } from "@aidc/shared";
import { useId, useState } from "react";
import { useLive } from "./api.ts";
import { when } from "./labels.ts";
import { Field } from "./Projects.tsx";
import type { TabProps } from "./Settings.tsx";
import { Notice } from "./ui.tsx";

// 設定 › アクセス権限（要件「設定 › アクセス権限」）：専用フォルダに選べる場所、アプリ全体で実行できる操作、
// 外部サービスへの送信と送信先。部署ごとの許可範囲は人事 › 部署の管理、部長の決裁範囲は部長の権限設定で扱う

const CAPS = [
  ["web", "Web検索・閲覧"],
  ["command", "コマンド実行（sandbox の中）"],
  ["browser", "ブラウザでの確認"],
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

export function AccessTab({ value, set }: TabProps) {
  return (
    <>
      <Folders value={value} set={set} />
      <Capabilities value={value} set={set} />
      <External value={value} set={set} />
    </>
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
        プロジェクトの専用フォルダ（AIが成果物を書き込むPCのフォルダ）を、登録した場所の中に限ります。登録がなければ、AIDCのデータ領域・ドライブ・ホームフォルダそのもの以外を選べます。登録した場所の外にある専用フォルダのプロジェクトは、実行の時点で止めて理由を示します。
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
      <div className="field">
        <span className="lab">どの部署でも使える操作</span>
        <div>
          <div className="inline">
            {CAPS.map(([k, label]) => (
              <label key={k} className="inline-check">
                <input
                  type="checkbox"
                  className="chk"
                  checked={on.includes(k)}
                  onChange={(e) => toggle(k, e.target.checked)}
                />
                {label}
              </label>
            ))}
          </div>
          <div className="help-in">
            部署ごとの許可範囲（人事 ›
            部署の管理）の上限です。外した操作は、部署の許可範囲や部長の決裁があっても使わせません。部署の設定は書き換えないため、ここで戻せば元どおり使えます。
          </div>
        </div>
      </div>
    </section>
  );
}

function External({ value, set }: TabProps) {
  const id = useId();
  const dest = useLive<AccessDestination[]>("/api/access/destinations", ["inbox", "projects"]);
  const web = value("access.capabilities").split(",").includes("web");
  const external = value("access.external");
  return (
    <section className="section">
      <h3>外部への送信</h3>
      <Field
        label="外部サービスへの送信"
        id={id}
        help="外部サービスは、部長が利用申請を出し、CEOが承認したものだけを、承認した場所（ドメイン）に限って使わせます。「すべて止める」では、承認済みのものも使わせず、新しい申請も受け付けません"
      >
        <div className="seg">
          {(
            [
              ["approved", "利用申請で承認したものだけ"],
              ["none", "すべて止める"],
            ] as const
          ).map(([v, label]) => (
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
          <tr>
            <td>検索サービスとWebのページ</td>
            <td>検索の言葉、開くページのアドレス</td>
            <td>{web ? "部署の許可範囲にあり、部長が使わせたとき" : "使わない（実行できる操作で外しています）"}</td>
          </tr>
          {(dest.data ?? []).map((d) => (
            <tr key={`${d.service}-${d.project}`}>
              <td>
                {d.service}
                {d.domains.length > 0 && <span className="muted">（{d.domains.join("、")}）</span>}
              </td>
              <td>承認した用途で使うもの</td>
              <td>
                {external === "none"
                  ? "使わない（外部サービスへの送信を止めています）"
                  : `${d.department}の「${d.project}」で、${when(d.approvedAt)}に承認`}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {dest.data && dest.data.length === 0 && (
        <p className="muted">進行中のプロジェクトで承認した外部サービスはありません。</p>
      )}
      <Notice text={dest.error} />
    </section>
  );
}
