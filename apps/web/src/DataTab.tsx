import type { BackupInfo, BackupsResponse, SecretItem, SettingsValues } from "@aidc/shared";
import { useId, useState } from "react";
import { backupReason, backupSize } from "./Advisor.tsx";
import { call, errorText, useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { HISTORY_CATEGORY } from "./History.tsx";
import { when } from "./labels.ts";
import { Field } from "./Projects.tsx";
import { Notice, SectionHead } from "./ui.tsx";

// 設定 › データ管理（要件「設定 › データ管理」Q018・Q019・Q021）：データの保存場所、バックアップの一覧と
// 「今すぐバックアップ」、業務履歴の保存期間、機密値の登録と伏せ字、業務履歴の出力と削除、診断ログ

type Key = keyof SettingsValues;
type TabProps = { value(k: Key): string; set(k: Key, v: string): void };

const KEEP = [
  ["0", "無期限（削除しない）"],
  ["30", "30日"],
  ["90", "90日"],
  ["180", "180日"],
  ["365", "1年"],
] as const;

export const historyDaysText = (v: string) => KEEP.find(([k]) => k === v)?.[1] ?? v;

/** 文字のファイルを保存する（PCでは保存先を選ぶ） */
async function saveText(fileName: string, text: string): Promise<string | undefined> {
  if (window.aidc?.saveText) return window.aidc.saveText(fileName, text);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(a.href);
  return fileName;
}

export function DataTab({ value, set }: TabProps) {
  return (
    <>
      <Backups />
      <section className="section">
        <h3>業務履歴の保存期間</h3>
        <KeepField value={value} set={set} />
      </section>
      <Secrets value={value} set={set} />
      <HistoryExport />
      <HistoryDelete />
      <Diagnostics />
    </>
  );
}

function KeepField({ value, set }: TabProps) {
  const id = useId();
  return (
    <Field
      label="保存期間"
      id={id}
      help="過ぎた業務履歴は、自動で削除します。"
      more="1時間ごとに確認します。仕事の記録（プロジェクト・計画書・資料・Message）は削除しません。"
    >
      <select id={id} value={value("data.historyDays")} onChange={(e) => set("data.historyDays", e.target.value)}>
        {KEEP.map(([v, label]) => (
          <option key={v} value={v}>
            {label}
          </option>
        ))}
      </select>
    </Field>
  );
}

function Backups() {
  const list = useLive<BackupsResponse>("/api/data/backups", ["data"]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [ask, setAsk] = useState<BackupInfo>();
  const d = list.data;
  const now = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await call("POST", "/api/data/backups");
      await list.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (b: BackupInfo) => {
    setError(undefined);
    try {
      await call("DELETE", `/api/data/backups/${b.id}`);
      setAsk(undefined);
      await list.reload();
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <>
      <section className="section">
        <h3>データの保存場所</h3>
        <div className="status">
          <div className="row">
            <span className="label">保存場所</span>
            <span className="value path">{d?.dataDir ?? "確認しています…"}</span>
          </div>
          {d && (
            <div className="row">
              <span className="label">保存データの版</span>
              <span className="value">{d.schemaVersion}</span>
            </div>
          )}
        </div>
      </section>
      <section className="section">
        <div className="section-head">
          <SectionHead
            title={`バックアップ${d ? `（${d.backups.length}件）` : ""}`}
            note={`自動の分は直近${d?.keepAutomatic ?? 7}回まで残し、手動の分は削除するまで残します。`}
            more={
              <ul>
                <li>1日1回、更新で保存データを移行する前、復元の直前に、自動で作ります。</li>
                <li>専用フォルダと Claude Code のログインは含みません。</li>
                <li>復元は、Message の相談役に「更新前のバックアップから復元して」のように頼みます。</li>
                <li>アプリが起動しないときの手順は、README の「バックアップからの復元」にあります。</li>
              </ul>
            }
          />
          <button type="button" className="btn" disabled={busy} onClick={() => void now()}>
            {busy ? "作っています…" : "今すぐバックアップ"}
          </button>
        </div>
        <Notice text={error ?? list.error} />
        {ask && (
          <div className="confirm-bar" role="alert">
            <span className="confirm-text">{when(ask.createdAt)}のバックアップを削除します。元に戻せません。</span>
            <button type="button" className="btn sm" onClick={() => setAsk(undefined)}>
              キャンセル
            </button>
            <button type="button" className="btn sm danger-fill" onClick={() => void remove(ask)}>
              削除する
            </button>
          </div>
        )}
        {d && d.backups.length > 0 && (
          <table className="t">
            <thead>
              <tr>
                <th>日時</th>
                <th>理由</th>
                <th>版</th>
                <th>中身</th>
                <th>大きさ</th>
                <th>
                  <span className="sr-only">操作</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {d.backups.map((b) => (
                <tr key={b.id}>
                  <td className="nowrap">{when(b.createdAt)}</td>
                  <td className="nowrap">{backupReason(b.reason)}</td>
                  <td className="nowrap">
                    保存データ {b.schemaVersion}・アプリ {b.appVersion}
                  </td>
                  <td>
                    プロジェクト{b.counts.projects}件・資料{b.counts.documents}件・ファイル{b.counts.files}個
                  </td>
                  <td className="num">{backupSize(b.counts.bytes)}</td>
                  <td>
                    {b.reason === "manual" && (
                      <button
                        type="button"
                        className="btn sm"
                        aria-label={`${when(b.createdAt)}のバックアップを削除`}
                        onClick={() => setAsk(b)}
                      >
                        削除
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {d && d.backups.length === 0 && <p className="empty">まだバックアップはありません。</p>}
      </section>
    </>
  );
}

function Secrets({ value, set }: TabProps) {
  const list = useLive<SecretItem[]>("/api/data/secrets", ["data"]);
  const nameId = useId();
  const valueId = useId();
  const patternsId = useId();
  const [name, setName] = useState("");
  const [secret, setSecret] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();
  const register = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const r = await call<{ item: SecretItem; masked: { records: number; files: number; backups: number } }>(
        "POST",
        "/api/data/secrets",
        { name, value: secret },
      );
      setName("");
      setSecret("");
      setDone(
        `「${r.item.name}」を登録し、保存済みの記録${r.masked.records}件・ファイル${r.masked.files}個・バックアップ${r.masked.backups}件から伏せました`,
      );
      await list.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  };
  const remove = async (s: SecretItem) => {
    setError(undefined);
    try {
      await call("DELETE", `/api/data/secrets/${s.id}`);
      await list.reload();
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <section className="section">
      <SectionHead
        title="機密情報"
        note="登録した値を伏せて保存します。伏せた値は元に戻せません。"
        more="仕事の記録・資料室の資料・バックアップに保存する時点で「［機密：登録名］」に置き換え、元の値を残しません。登録すると、すでに保存したものからも伏せます。登録した値そのものも保存しません（照合に使う要約値と前後2文字だけを残します）。"
      />
      <Field
        label="APIキーなどの決まった形も伏せる"
        id={patternsId}
        help="保存すると、すでに保存したものからも伏せます。元に戻せません。"
        more="Anthropic・OpenAI・GitHub・AWS・Google・Slack・Stripe のキーやトークン、秘密鍵、JWT を「［機密］」に置き換えます。"
      >
        <label className="switch">
          <input
            id={patternsId}
            type="checkbox"
            checked={value("data.maskPatterns") === "1"}
            onChange={(e) => set("data.maskPatterns", e.target.checked ? "1" : "0")}
          />
          伏せる
        </label>
      </Field>
      <Notice text={error ?? list.error} />
      {list.data && list.data.length > 0 && (
        <table className="t">
          <thead>
            <tr>
              <th>登録名</th>
              <th>照合の手がかり</th>
              <th>登録した日時</th>
              <th>
                <span className="sr-only">操作</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {list.data.map((s) => (
              <tr key={s.id}>
                <td>{s.name}</td>
                <td className="nowrap">{s.hint}</td>
                <td className="nowrap">{when(s.createdAt)}</td>
                <td>
                  <button
                    type="button"
                    className="btn sm"
                    aria-label={`機密値「${s.name}」の登録を削除`}
                    title="これから保存するものは伏せなくなります。伏せたものは戻りません"
                    onClick={() => void remove(s)}
                  >
                    登録を削除
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Field label="登録名" id={nameId} help="30文字まで。伏せた場所に「［機密：登録名］」と出ます">
        <input
          id={nameId}
          type="text"
          value={name}
          maxLength={30}
          placeholder="例：社内システムのAPIキー"
          onChange={(e) => {
            setDone(undefined);
            setName(e.target.value);
          }}
        />
      </Field>
      <Field label="機密値" id={valueId} help="8文字以上。空白は含められません">
        <input
          id={valueId}
          type="password"
          autoComplete="off"
          value={secret}
          onChange={(e) => {
            setDone(undefined);
            setSecret(e.target.value);
          }}
        />
      </Field>
      {confirm ? (
        <div className="confirm-bar" role="alert">
          <span className="confirm-text">
            すでに保存した記録・資料・バックアップからも「［機密：{name.trim()}］」に置き換えます。元に戻せません。
          </span>
          <button type="button" className="btn sm" disabled={busy} onClick={() => setConfirm(false)}>
            キャンセル
          </button>
          <button type="button" className="btn sm danger-fill" disabled={busy} onClick={() => void register()}>
            登録
          </button>
        </div>
      ) : (
        <div className="btns">
          <button
            type="button"
            className="btn"
            disabled={!name.trim() || secret.trim().length < 8}
            onClick={() => setConfirm(true)}
          >
            機密値を登録
          </button>
          {done && (
            <span className="muted" aria-live="polite">
              {done}
            </span>
          )}
        </div>
      )}
    </section>
  );
}

function HistoryExport() {
  const { org } = useApp();
  const id = useId();
  const [f, setF] = useState({ from: "", to: "", category: "", departmentId: "", format: "csv" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();
  const run = async () => {
    setBusy(true);
    setError(undefined);
    setDone(undefined);
    try {
      const q = new URLSearchParams(Object.entries(f).filter(([, v]) => v));
      const r = await call<{ fileName: string; text: string; count: number }>(
        "GET",
        `/api/data/history/export?${q.toString()}`,
      );
      const path = await saveText(r.fileName, r.text);
      if (path) setDone(`${r.count}件を「${path}」に保存しました`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const set = (k: keyof typeof f, v: string) => setF((x) => ({ ...x, [k]: v }));
  return (
    <section className="section">
      <SectionHead
        title="業務履歴の出力"
        note="範囲を選んで保存します。機密値は伏せたままです。"
        more="CSV（表計算ソフト向け）か JSON で保存します。"
      />
      <Field label="期間" id={`${id}-from`} help="空にすると、最初から、または今日までを出力します">
        <span className="with-unit">
          <input
            id={`${id}-from`}
            type="date"
            aria-label="開始日"
            value={f.from}
            onChange={(e) => set("from", e.target.value)}
          />
          〜
          <input type="date" aria-label="終了日" value={f.to} onChange={(e) => set("to", e.target.value)} />
        </span>
      </Field>
      <Field label="種類" id={`${id}-cat`}>
        <select id={`${id}-cat`} value={f.category} onChange={(e) => set("category", e.target.value)}>
          <option value="">すべて</option>
          {Object.entries(HISTORY_CATEGORY).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="部署" id={`${id}-dept`}>
        <select id={`${id}-dept`} value={f.departmentId} onChange={(e) => set("departmentId", e.target.value)}>
          <option value="">すべて</option>
          {(org?.departments ?? []).map((d) => (
            <option key={d.id} value={d.id}>
              {d.dissolved ? `解体した${d.name}` : d.name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="形式" id={`${id}-fmt`}>
        <select id={`${id}-fmt`} value={f.format} onChange={(e) => set("format", e.target.value)}>
          <option value="csv">CSV（表計算ソフト向け）</option>
          <option value="json">JSON</option>
        </select>
      </Field>
      <Notice text={error} />
      <div className="btns">
        <button type="button" className="btn" disabled={busy} onClick={() => void run()}>
          業務履歴を出力
        </button>
        {done && (
          <span className="muted" aria-live="polite">
            {done}
          </span>
        )}
      </div>
    </section>
  );
}

function HistoryDelete() {
  const id = useId();
  const [before, setBefore] = useState("");
  const [count, setCount] = useState<number>();
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();
  const [busy, setBusy] = useState(false);
  const check = async (v: string) => {
    setBefore(v);
    setCount(undefined);
    setDone(undefined);
    setError(undefined);
    if (!v) return;
    try {
      setCount((await call<{ count: number }>("GET", `/api/data/history/count?before=${v}`)).count);
    } catch (e) {
      setError(errorText(e));
    }
  };
  const remove = async () => {
    setBusy(true);
    try {
      const r = await call<{ deleted: number }>("POST", "/api/data/history/delete", { before });
      setDone(`${r.deleted}件を削除しました`);
      setBefore("");
      setCount(undefined);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="section">
      <h3>業務履歴の削除</h3>
      <Field
        label="この日より前の業務履歴を削除"
        id={id}
        help="バックアップの中の履歴は削除されません。"
        more="削除したという記録は、業務履歴に残ります。"
      >
        <input id={id} type="date" value={before} onChange={(e) => void check(e.target.value)} />
      </Field>
      <Notice text={error} />
      {count !== undefined && (
        <div className="confirm-bar" role="alert">
          <span className="confirm-text">
            {count > 0 ? `${count}件の業務履歴を削除します。元に戻せません。` : "この日より前の業務履歴はありません。"}
          </span>
          {count > 0 && (
            <button type="button" className="btn sm danger-fill" disabled={busy} onClick={() => void remove()}>
              削除する
            </button>
          )}
        </div>
      )}
      {done && (
        <p className="muted" aria-live="polite">
          {done}
        </p>
      )}
    </section>
  );
}

function Diagnostics() {
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();
  const run = async () => {
    setError(undefined);
    setDone(undefined);
    try {
      const r = await call<{ fileName: string; text: string }>("GET", "/api/data/diagnostics");
      const path = await saveText(r.fileName, r.text);
      if (path) setDone(`「${path}」に保存しました`);
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <section className="section">
      <SectionHead
        title="診断ログ"
        note="不具合を調べるための情報を JSON で保存します。"
        more="アプリと保存データの版、設定、件数、失敗した実行の理由、バックアップの一覧を含みます。仕事の本文や、機密値の照合に使う値は含めません。"
      />
      <Notice text={error} />
      <div className="btns">
        <button type="button" className="btn" onClick={() => void run()}>
          診断ログを出力
        </button>
        {done && (
          <span className="muted" aria-live="polite">
            {done}
          </span>
        )}
      </div>
    </section>
  );
}
