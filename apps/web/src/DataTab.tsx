import type { BackupInfo, BackupsResponse, SecretItem, SettingsValues } from "@aidc/shared";
import { useId, useRef, useState } from "react";
import { Folders } from "./AccessTab.tsx";
import { backupReason, backupSize } from "./Advisor.tsx";
import { call, errorText, useLive } from "./api.ts";
import { useApp, useUnsaved } from "./context.tsx";
import { HISTORY_CATEGORY } from "./History.tsx";
import { when } from "./labels.ts";
import { Field } from "./Projects.tsx";
import { Notice, OpenRow, SectionHead } from "./ui.tsx";

// 設定の「データ」のまとまり（要件「設定 › データ」Q018・Q019・Q021）：業務履歴の保存期間・出力・削除、
// 機密値の登録と伏せ字、バックアップの一覧と保存場所。保存場所、診断ログの出力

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

/** 設定 › データ：保存場所、業務履歴、機密情報の伏せ字、バックアップ */
export function DataTab({
  value,
  set,
  onOpen,
}: TabProps & { onOpen(v: "export" | "delete" | "secrets" | "backup"): void }) {
  const patternsId = useId();
  const backups = useLive<BackupsResponse>("/api/data/backups", ["data"]);
  const secrets = useLive<SecretItem[]>("/api/data/secrets", ["data"]);
  const d = backups.data;
  const last = d?.backups[0];
  return (
    <>
      <Folders value={value} set={set} />
      <section className="section">
        <h3>業務履歴</h3>
        <KeepField value={value} set={set} />
        <OpenRow
          name="出力"
          note="期間や部署を選び、CSV か JSON で保存します。"
          label="業務履歴の出力を開く"
          k="export"
          onOpen={() => onOpen("export")}
        />
        <OpenRow
          name="削除"
          note="指定した日より前の履歴を削除します。"
          label="業務履歴の削除を開く"
          k="delete"
          onOpen={() => onOpen("delete")}
        />
      </section>
      <section className="section">
        <h3>機密情報の伏せ字</h3>
        <Field
          label="APIキーなどの自動検出"
          id={patternsId}
          help="オンにして保存すると、保存済みのデータも伏せ字にします。元に戻せません。"
          more="Anthropic・OpenAI・GitHub・AWS・Google・Slack・Stripe のキーやトークン、秘密鍵、JWT を「［機密］」に置き換えます。"
        >
          <label className="switch">
            <input
              id={patternsId}
              type="checkbox"
              checked={value("data.maskPatterns") === "1"}
              onChange={(e) => set("data.maskPatterns", e.target.checked ? "1" : "0")}
            />
            伏せ字にする
          </label>
        </Field>
        <OpenRow
          name="機密値の登録"
          note={
            secrets.data ? `${secrets.data.length}件を登録済み` : secrets.error ? "確認できません" : "確認しています…"
          }
          label="機密値の登録を開く"
          k="secrets"
          onOpen={() => onOpen("secrets")}
        />
      </section>
      <section className="section">
        <h3>バックアップ</h3>
        <OpenRow
          name="バックアップの一覧"
          note={
            d
              ? last
                ? `${d.backups.length}件。最新：${when(last.createdAt)}`
                : "まだありません"
              : (backups.error ?? "確認しています…")
          }
          label="バックアップの一覧を開く"
          k="backup"
          onOpen={() => onOpen("backup")}
        />
        <div className="status">
          <div className="row">
            <span className="label">AIDC のデータの保存先</span>
            <span className="value path">{d?.dataDir ?? "確認しています…"}</span>
          </div>
        </div>
      </section>
    </>
  );
}

function KeepField({ value, set }: TabProps) {
  const id = useId();
  return (
    <Field
      label="業務履歴を残す期間"
      id={id}
      help="過ぎたものは自動で削除します。元に戻せません。"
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

export function Backups() {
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
        <div className="section-head">
          <SectionHead
            title={`バックアップ${d ? `（${d.backups.length}件）` : ""}`}
            note={`自動バックアップは直近${d?.keepAutomatic ?? 7}回分、手動バックアップは削除するまで保存します。`}
            more={
              <ul>
                <li>自動バックアップは、1日1回のほか、更新で保存データを移行する前と、復元の直前に作成します。</li>
                <li>専用フォルダと Claude Code のログイン情報は含みません。</li>
                <li>復元は、Message の相談役に「更新前のバックアップから復元して」のように依頼します。</li>
                <li>アプリが起動しないときの手順は、README の「バックアップからの復元」にあります。</li>
              </ul>
            }
          />
          <button type="button" className="btn" disabled={busy} onClick={() => void now()}>
            {busy ? "作成中…" : "今すぐバックアップ"}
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
                <th>種類</th>
                <th>バージョン</th>
                <th>内容</th>
                <th>サイズ</th>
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

export function Secrets() {
  const list = useLive<SecretItem[]>("/api/data/secrets", ["data"]);
  const nameId = useId();
  const valueId = useId();
  const [name, setName] = useState("");
  const [secret, setSecret] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [ask, setAsk] = useState<SecretItem>();
  const [need, setNeed] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const valueRef = useRef<HTMLInputElement>(null);
  useUnsaved(Boolean(name || secret));
  const noName = !name.trim();
  const noValue = secret.trim().length < 8;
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
      setAsk(undefined);
      await list.reload();
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <>
      <section className="section">
        <SectionHead
          title="機密値の登録"
          note="登録した値を、保存するときに伏せ字にします。登録と削除は、すぐに反映します。"
          more="仕事の記録・資料室の資料・バックアップに保存する時点で「［機密：登録名］」に置き換え、元の値を残しません。登録した値そのものも保存しません（照合に使う要約値と前後2文字だけを残します）。"
        />
        <Notice text={error ?? list.error} />
        {ask && (
          <div className="confirm-bar" role="alert">
            <span className="confirm-text">
              「{ask.name}」の登録を削除します。今後は伏せ字にしません。伏せ字にしたものは元に戻りません。
            </span>
            <button type="button" className="btn sm" onClick={() => setAsk(undefined)}>
              キャンセル
            </button>
            <button type="button" className="btn sm danger-fill" onClick={() => void remove(ask)}>
              削除する
            </button>
          </div>
        )}
        {list.data?.length === 0 && <p className="empty">まだ登録はありません。</p>}
        {list.data && list.data.length > 0 && (
          <table className="t">
            <thead>
              <tr>
                <th>登録名</th>
                <th>値の一部</th>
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
                      onClick={() => setAsk(s)}
                    >
                      登録を削除
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <Field label="登録名" id={nameId} help="30文字まで。値の代わりに「［機密：登録名］」と表示します。">
          <input
            id={nameId}
            ref={nameRef}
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
        <Field
          label="機密値"
          id={valueId}
          help="8文字以上。空白は使えません。登録すると、保存済みのものも伏せ字にします。"
        >
          <input
            id={valueId}
            ref={valueRef}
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
              登録する
            </button>
          </div>
        ) : (
          <div className="btns">
            <button
              type="button"
              className="btn"
              onClick={() => {
                setNeed(noName || noValue);
                if (noName) nameRef.current?.focus();
                else if (noValue) valueRef.current?.focus();
                else setConfirm(true);
              }}
            >
              機密値を登録
            </button>
            {need && (noName || noValue) && (
              <span className="need-text" role="alert">
                {noName ? "登録名を入力してください" : "機密値を8文字以上で入力してください"}
              </span>
            )}
            {done && (
              <span className="muted" aria-live="polite">
                {done}
              </span>
            )}
          </div>
        )}
      </section>
    </>
  );
}

export function HistoryExport() {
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
        note="範囲を選んで保存します。機密値は伏せ字のままです。"
        more="CSV（表計算ソフト向け）か JSON で保存します。"
      />
      <Field label="期間" id={`${id}-from`} help="空欄の場合は、最初から今日までを出力します">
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

export function HistoryDelete() {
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
        label="この日より前"
        id={id}
        help="バックアップの中の履歴は削除されません。"
        more="削除したこと自体は、業務履歴に記録します。"
      >
        <input id={id} type="date" value={before} onChange={(e) => void check(e.target.value)} />
      </Field>
      <Notice text={error} />
      {count !== undefined && (
        <div className="confirm-bar" role="alert">
          <span className="confirm-text">
            {count > 0 ? `${count}件の業務履歴を削除します。元に戻せません。` : "この日より前の業務履歴はありません。"}
          </span>
          <button type="button" className="btn sm" onClick={() => void check("")}>
            {count > 0 ? "キャンセル" : "閉じる"}
          </button>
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

export function Diagnostics() {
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
        more="アプリと保存データのバージョン、設定、件数、失敗した実行の理由、バックアップの一覧を含みます。仕事の本文や、機密値の照合に使う値は含めません。"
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
