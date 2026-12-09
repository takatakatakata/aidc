import {
  type AgentSetupState,
  type AgentStatus,
  agentSetupState,
  type SettingsResponse,
  type SetupResponse,
  type UpdateInfo,
} from "@aidc/shared";
import { useState } from "react";
import { foldersOf } from "./AccessTab.tsx";
import { call, errorText, useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { useHealth } from "./Status.tsx";
import { Icon, Notice, Sheet } from "./ui.tsx";

// 初回の案内（要件定義書 Q011・開発計画 M10）：Claude Code の導入とログイン、作業フォルダの選択、使い始め方。
// 初めて起動したときに開き、閉じたら終えたことにする。設定 › 初回設定手順から開き直せる（PCでだけ）

const SETUP_DOC = "https://code.claude.com/docs/en/setup";
const INSTALL = "curl -fsSL https://claude.ai/install.sh | bash";
const RELEASES = "https://github.com/takatakatakata/aidc/releases/latest";

/** Claude Code の状態の見出し */
export const AGENT_STATE_TEXT: Record<AgentSetupState, { text: string; ok: boolean }> = {
  ready: { text: "使えます", ok: true },
  missing: { text: "Claude Code が見つかりません", ok: false },
  notLoggedIn: { text: "Claude Code にログインしていません", ok: false },
  apiKey: { text: "APIキーで動きます（従量課金）", ok: false },
  unknown: { text: "ログインの状態を確かめられませんでした", ok: true },
  replay: { text: "試験用の応答で動いています（開発用）", ok: true },
};

const markDone = () => call("POST", "/api/setup/done").catch(() => undefined);

export function SetupSheet() {
  const { nav } = useApp();
  const setup = useLive<SetupResponse>("/api/setup", []);
  const [step, setStep] = useState(0);
  const close = () => {
    void markDone();
    nav.close();
  };
  const STEPS = ["Claude Code", "作業フォルダ", "使い始める"];
  return (
    <Sheet
      title="AIDC を使い始める"
      sub={`手順 ${step + 1} / ${STEPS.length}：${STEPS[step]}`}
      onClose={close}
      footer={
        <div className="row-end">
          {step > 0 && (
            <button type="button" className="btn" onClick={() => setStep(step - 1)}>
              前へ
            </button>
          )}
          {step < STEPS.length - 1 ? (
            <button type="button" className="btn primary" onClick={() => setStep(step + 1)}>
              次へ
            </button>
          ) : (
            <button type="button" className="btn primary" onClick={close}>
              閉じて始める
            </button>
          )}
        </div>
      }
    >
      <Notice text={setup.error} />
      {step === 0 && <AgentStep initial={setup.data?.agent} />}
      {step === 1 && <FolderStep dataDir={setup.data?.dataDir} />}
      {step === 2 && (
        <StartStep
          go={(s) => {
            void markDone();
            nav.replace(s);
          }}
        />
      )}
    </Sheet>
  );
}

/** 手順1：Claude Code の導入とログインを確かめ、状態ごとにすることを示す */
function AgentStep({ initial }: { initial?: AgentStatus }) {
  const [checked, setChecked] = useState<AgentStatus>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const agent = checked ?? initial;
  const recheck = async () => {
    setBusy(true);
    setError(undefined);
    try {
      setChecked(await call<AgentStatus>("POST", "/api/agent/test"));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const state = agent ? agentSetupState(agent) : undefined;
  return (
    <section className="section">
      <p>
        AIDC は、この Mac に入っている Claude Code を起動して、AI の社員を動かします。Claude Code
        は同梱していないので、ご自身で入れて、Claude の有料プラン（Pro・Max など）でログインしてください。AIDC
        はログイン情報を読まず、保存もしません。
      </p>
      <div className="setup-state" aria-live="polite">
        {state ? (
          <>
            <span className={AGENT_STATE_TEXT[state].ok ? "setup-mark ok" : "setup-mark"}>
              <Icon name={AGENT_STATE_TEXT[state].ok ? "check" : "minus"} />
            </span>
            <div className="setup-state-body">
              <b>{AGENT_STATE_TEXT[state].text}</b>
              <span className="muted">
                {[agent?.version && `版 ${agent.version.replace(/ \(Claude Code\)$/, "")}`, agent?.plan]
                  .filter(Boolean)
                  .join("・") || (state === "missing" ? "" : agent?.detail)}
              </span>
            </div>
          </>
        ) : (
          <span className="muted">確かめています…</span>
        )}
      </div>
      {state === "missing" && (
        <ol className="setup-steps">
          <li>
            ターミナル（アプリケーション › ユーティリティ）を開き、次を実行して入れます。
            <Command text={INSTALL} />
          </li>
          <li>
            続けて <code>claude</code> を実行し、ブラウザの案内に沿ってログインします。終わったら <code>/exit</code>{" "}
            で閉じます。
          </li>
          <li>下の「もう一度確かめる」を押します。</li>
        </ol>
      )}
      {state === "notLoggedIn" && (
        <ol className="setup-steps">
          <li>
            ターミナルで <code>claude</code> を実行し、ブラウザの案内に沿って、普段使っている Claude
            のアカウントでログインします。
          </li>
          <li>
            終わったら <code>/exit</code> で閉じ、下の「もう一度確かめる」を押します。
          </li>
        </ol>
      )}
      {state === "apiKey" && (
        <p className="setup-warn">
          環境変数 <code>ANTHROPIC_API_KEY</code> が設定されているため、Claude Code
          はサブスクリプションではなく、このキーで API の従量課金として動きます。サブスクリプションで使うときは、
          <code>~/.zshrc</code> などから設定を外し、AIDC を終了して開き直してください。このまま使うこともできます。
        </p>
      )}
      <div className="test-row">
        <button type="button" className="btn" disabled={busy} onClick={() => void recheck()}>
          {busy ? "確かめています…" : "もう一度確かめる"}
        </button>
        <a className="setup-link" href={SETUP_DOC} target="_blank" rel="noreferrer">
          Claude Code の公式の導入手順
        </a>
      </div>
      <Notice text={error} />
    </section>
  );
}

/** コピーできるコマンド */
function Command({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="setup-command">
      <code className="setup-command-text">{text}</code>
      <button type="button" className="btn sm" onClick={() => void copy()}>
        {copied ? "コピーしました" : "コピー"}
      </button>
    </div>
  );
}

/** 手順2：AIが成果物を書き込むフォルダを置く場所（設定 › アクセス権限の「専用フォルダに選べる場所」）を選ぶ */
function FolderStep({ dataDir }: { dataDir?: string }) {
  const settings = useLive<SettingsResponse>("/api/settings", ["settings"]);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const list = foldersOf(settings.data?.values["access.folders"] ?? "[]");
  const pick = window.aidc?.pickFolder;
  const add = async () => {
    if (!settings.data || !pick) return;
    setError(undefined);
    const path = await pick();
    if (!path || list.includes(path)) return;
    setBusy(true);
    try {
      await call("POST", "/api/settings", {
        values: { "access.folders": JSON.stringify([...list, path]) },
        version: settings.data.version,
      });
      void settings.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="section">
      <p>
        既存のコードや資料を使うプロジェクトでは、AI が作業するフォルダ（専用フォルダ）を Mac
        の中から選べます。専用フォルダを置く場所を選んでおくと、AI が書き込めるのはその中だけになります。
      </p>
      {list.length > 0 ? (
        <ul className="plain-list">
          {list.map((f) => (
            <li key={f}>
              <span className="path">{f}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">まだ選んでいません。</p>
      )}
      <div className="test-row">
        <button type="button" className="btn" disabled={!pick || busy || !settings.data} onClick={() => void add()}>
          <Icon name="folder" />
          {list.length ? "場所を追加する" : "場所を選ぶ"}
        </button>
        {!pick && <span className="muted">場所は PC のアプリで選べます</span>}
      </div>
      <Notice text={error} />
      <p className="muted small gap-top">
        選ばなくても使えます。専用フォルダを決めないプロジェクトは、AIDC のデータ領域
        {dataDir && (
          <>
            （<span className="path">{dataDir}</span>）
          </>
        )}
        の中に、回ごとの作業フォルダを作って作業します。場所はあとから設定 › アクセス権限で変えられます。
      </p>
    </section>
  );
}

/** 手順3：使い始め方 */
function StartStep({ go }: { go(s: { kind: "dept"; chart: true } | { kind: "hr" }): void }) {
  return (
    <section className="section">
      <p>新しい会社には、CEO（あなた）と相談役だけがいます。次の順で始めます。</p>
      <ol className="setup-steps">
        <li>部署を作り、部長とメンバーを雇います（名前や見た目の案は AI が作ります）。</li>
        <li>「プロジェクトを作成」で仕事を書き、部署に依頼します。</li>
        <li>部長が出す計画書を承認すると、AI が仕事を進めます。承認や確認は Message の受信箱に届きます。</li>
      </ol>
      <p className="muted">
        何から始めればよいか迷ったら、オフィスの相談役に話しかけてください。部署の作成や雇用の案を出します。
      </p>
      <div className="test-row">
        <button type="button" className="btn" onClick={() => go({ kind: "dept", chart: true })}>
          <Icon name="building" />
          部署を開く
        </button>
        <button type="button" className="btn" onClick={() => go({ kind: "hr" })}>
          <Icon name="people" />
          人事を開く
        </button>
      </div>
    </section>
  );
}

/** 設定 › 初回設定手順：ダウンロード・インストール、AI接続、作業場所の手順と、いまの状態 */
export function SetupTab() {
  const { nav } = useApp();
  const health = useHealth();
  const setup = useLive<SetupResponse>("/api/setup", ["settings"]);
  const settings = useLive<SettingsResponse>("/api/settings", ["settings"]);
  const agent = setup.data?.agent;
  const state = agent ? agentSetupState(agent) : undefined;
  const folders = foldersOf(settings.data?.values["access.folders"] ?? "[]");
  const version = health.state.kind === "ok" ? health.state.health.appVersion : undefined;
  const update = useUpdate();
  return (
    <section className="section">
      <ol className="setup-overview">
        <li>
          <b className="setup-overview-title">ダウンロードとインストール</b>
          <span className="setup-overview-text">
            README の「Mac版をダウンロード（.dmg）」から入れ、初回だけシステム設定 ›
            プライバシーとセキュリティの「このまま開く」で許可します。新しい版は同じ手順で置き換えます（データは残ります）。
            {version && `いまの版は ${version} です。`}
            {update && `新しい版 ${update.latest} があります。`}
          </span>
          <a className="setup-link" href={RELEASES} target="_blank" rel="noreferrer">
            リリースページ（版ごとの変更点）
          </a>
        </li>
        <li>
          <b className="setup-overview-title">AI接続</b>
          <span className="setup-overview-text">
            Claude Code を入れて、ご自身のサブスクリプションでログインします。いまの状態：
            {state ? AGENT_STATE_TEXT[state].text : "確かめています…"}
          </span>
        </li>
        <li>
          <b className="setup-overview-title">作業場所</b>
          <span className="setup-overview-text">
            専用フォルダを置く場所：{folders.length ? folders.join("、") : "選んでいません"}。選ばないプロジェクトは
            AIDC のデータ領域{setup.data && `（${setup.data.dataDir}）`}の中で作業します。
          </span>
        </li>
      </ol>
      <Notice text={setup.error} />
      <div className="test-row">
        <button type="button" className="btn primary" onClick={() => nav.open({ kind: "setup" })}>
          初回の案内を開く
        </button>
      </div>
    </section>
  );
}

/** 新しい版のお知らせ（GitHub の最新リリースの版番号だけを確かめた結果。設定で止めると出ない） */
export function useUpdate() {
  return useLive<{ update: UpdateInfo | null }>("/api/update", ["settings"]).data?.update ?? null;
}

/** 画面の左上のお知らせ。閉じた版は、次の新しい版が出るまで出さない */
export function UpdateNotice() {
  const update = useUpdate();
  if (!update) return null;
  return (
    <div className="update-chip" role="status">
      <span>
        新しい版 {update.latest} があります（いまは {update.current}）
      </span>
      <a className="setup-link" href={update.url} target="_blank" rel="noreferrer">
        リリースページを開く
      </a>
      <button
        type="button"
        className="btn quiet icon"
        aria-label="お知らせを閉じる"
        onClick={() => void call("POST", "/api/update/dismiss", { version: update.latest }).catch(() => undefined)}
      >
        <Icon name="close" />
      </button>
    </div>
  );
}
