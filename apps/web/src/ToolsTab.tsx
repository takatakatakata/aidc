import type {
  ChromeSetupView,
  ExpoAccountView,
  GithubConnectionView,
  GodotSetupView,
  IosStatus,
  IphoneSetupView,
  ToolKind,
  UnitySetupView,
} from "@aidc/shared";
import { splitGithubCapability, TOOL_KIND_LABEL, TOOL_KINDS, toolCapability } from "@aidc/shared";
import { type ReactNode, useId, useState } from "react";
import { CAPS } from "./AccessTab.tsx";
import { call, errorText, useLive } from "./api.ts";
import { installOf, pending, type ToolsDraft, toolOn, useClaudeTools } from "./ClaudeTools.tsx";
import { useApp } from "./context.tsx";
import { ExpoSettings } from "./ExpoGo.tsx";
import { GithubSettings } from "./GithubSettings.tsx";
import { GodotSettings } from "./GodotApp.tsx";
import { IosSetup } from "./IosSetup.tsx";
import { IphoneSettings, Row } from "./IphoneApp.tsx";
import { capabilityLabel } from "./labels.ts";
import type { TabProps } from "./Settings.tsx";
import { useToolInstalls } from "./ToolInstalls.tsx";
import { ToolSection } from "./ToolSection.tsx";
import { UnitySettings } from "./UnityApp.tsx";
import { Notice, OpenRow, SectionHead, WithMore } from "./ui.tsx";

// 設定 › ツール：社員に許可するかと、使うための準備を1つの一覧で示す。同じツールの「許可」と「準備」を
// 別の画面に分けない。準備が要るものは「開く」で1つずつ開き、開いた画面はどれも同じ形（準備の状態、何に使うか、
// 接続の手順、再確認、接続の設定）にする

export type ToolId = "chrome" | "ios" | "iphone" | "godot" | "unity" | "github" | "expo";

/** 許可を選ぶツールのうち、準備が要るもの */
const SETUP: Record<string, ToolId> = { browser: "chrome", ios: "ios", github: "github" };
/** 会社全体の許可を選ばないもの。準備ができていれば使える */
const MAKE: [ToolId, string, string][] = [
  ["iphone", "iPhone・iPad の実機", "接続した端末にアプリをインストールします。Xcode が必要です。"],
  ["godot", "Godot", "ゲームを制作し、Web 版や iPhone アプリに書き出します。"],
  ["unity", "Unity", "3D ゲームを制作し、Mac 版や iPhone アプリに書き出します。"],
  ["expo", "Expo", "アプリを公開し、iPhone の Expo Go で表示します。"],
];

const VIEW: Record<ToolId, () => ReactNode> = {
  chrome: ChromeTool,
  ios: IosSetup,
  iphone: IphoneSettings,
  godot: GodotSettings,
  unity: UnitySettings,
  github: GithubSettings,
  expo: ExpoSettings,
};

/** それぞれの準備の状態。確かめている途中は undefined */
function useReady(): Record<ToolId, boolean | "failed" | undefined> {
  const chrome = useLive<ChromeSetupView>("/api/connections/chrome", ["settings"]);
  const ios = useLive<IosStatus>("/api/ios", ["settings"]);
  const iphone = useLive<IphoneSetupView>("/api/connections/iphone", ["settings"]);
  const godot = useLive<GodotSetupView>("/api/connections/godot", ["settings"]);
  const unity = useLive<UnitySetupView>("/api/connections/unity", ["settings"]);
  const github = useLive<GithubConnectionView>("/api/connections/github", ["settings"]);
  const expo = useLive<ExpoAccountView>("/api/connections/expo", ["settings"]);
  const of = <T,>(r: { data?: T; error?: string }, ready: (d: T) => boolean) =>
    r.data ? ready(r.data) : r.error ? "failed" : undefined;
  return {
    chrome: of(chrome, (d) => d.found),
    ios: of(ios, (d) => d.ready),
    iphone: of(iphone, (d) => d.missing.length === 0),
    godot: of(godot, (d) => d.usable),
    unity: of(unity, (d) => d.usable),
    github: of(github, (d) => d.registered && d.status.ok !== false),
    expo: of(expo, (d) => d.registered && d.status.ok !== false),
  };
}

/** 1つのツールの準備と接続 */
export function ToolView({ tool }: { tool: ToolId }) {
  const View = VIEW[tool];
  return <View />;
}

export function ToolsTab({
  value,
  set,
  skills,
  onOpen,
}: TabProps & { skills: ToolsDraft | undefined; onOpen(v: ToolId | ToolKind): void }) {
  const claude = useClaudeTools();
  const installs = useToolInstalls();
  const picked = skills ?? claude.data;
  const id = useId();
  const ready = useReady();
  const { org, nav } = useApp();
  const on = value("access.capabilities").split(",").filter(Boolean);
  // ここで許可しただけではだれも使えないため、付与した人数を示す（Q121）
  const staff = (org?.employees ?? []).filter(
    (e) => !e.dismissed && (e.position === "manager" || e.position === "member"),
  );
  const holders = (k: string) =>
    staff.filter((e) => e.capabilities.some((c) => (k === "github" ? splitGithubCapability(c) : c === k))).length;
  const toggle = (k: string, checked: boolean) =>
    set(
      "access.capabilities",
      CAPS.map(([c]) => c)
        .filter((c) => (c === k ? checked : on.includes(c)))
        .join(","),
    );
  const setup = (t: ToolId, name: string) => (
    <>
      <span className={ready[t] === true ? "tool-ready ok" : "tool-ready"}>
        {ready[t] === undefined
          ? "確認中…"
          : ready[t] === "failed"
            ? "確認できません"
            : ready[t]
              ? "準備完了"
              : "準備が必要"}
      </span>
      <button type="button" className="btn sm" data-open={t} aria-label={`${name}を開く`} onClick={() => onOpen(t)}>
        開く
      </button>
    </>
  );
  return (
    <>
      <section className="section">
        <div className="section-head">
          <SectionHead
            title="社員に許可するツール"
            note="会社全体で選びます。使うには、社員への権限の付与も必要です。"
            more="オフにしたツールは、権限のある社員も使えず、権限の追加の依頼もできません。社員ごとの権限は残るため、オンに戻すと再び使えます。"
          />
          {org?.departments.some((d) => !d.dissolved) && (
            <button type="button" className="btn" onClick={() => nav.open({ kind: "dept", caps: true })}>
              社員の権限を開く
            </button>
          )}
        </div>
        <ul className="tool-set">
          {CAPS.map(([k, label, what, more]) => {
            const t = SETUP[k];
            return (
              <li key={k}>
                <div className="tool-main">
                  <WithMore more={more}>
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
                  </WithMore>
                  <div id={`${id}-${k}`} className="cap-what">
                    {what}
                    {on.includes(k) && org && (
                      <span className={holders(k) ? "tool-staff" : "tool-staff none"}>
                        {holders(k) ? `${holders(k)}名に付与` : "付与した社員がいません"}
                      </span>
                    )}
                    {k === "ios" && on.includes(k) && !on.includes("command") && (
                      <div>{capabilityLabel("command")}がオフのため、使えません。</div>
                    )}
                    {k === "github" && !on.includes(k) && ready.github === true && (
                      <div>トークンと設定は残っています。オンに戻すと再び使えます。</div>
                    )}
                  </div>
                </div>
                {t && setup(t, label)}
              </li>
            );
          })}
        </ul>
      </section>
      <section className="section">
        <SectionHead
          title="スキル・プラグイン・MCP"
          note="あなたの Claude Code にあるものです。社員が使えるものと、使う人を決めます。"
        />
        <Notice text={claude.error} />
        {claude.data &&
          TOOL_KINDS.map((k) => {
            const all = claude.data?.tools.filter((x) => x.kind === k) ?? [];
            const staff = all.map((x) => installOf(installs.data, toolCapability(k, x.name)));
            const ok = all.filter((x, i) => picked && toolOn(picked, k, x.name) && !pending(staff[i])).length;
            const count = (s: string) => staff.filter((t) => t?.status === s).length;
            const tags = [
              ["使う人の決定待ち", count("checked")],
              ["停止中", count("held")],
              ["中身の変更あり", staff.filter((t) => t?.edited && !pending(t)).length],
              ["確認中", count("checking")],
            ] as const;
            const fresh = all.filter((x) => x.isNew).length;
            return (
              <OpenRow
                key={k}
                name={TOOL_KIND_LABEL[k]}
                note={all.length ? `${all.length}件中${ok}件を許可` : "Claude Code にありません"}
                label={`${TOOL_KIND_LABEL[k]}を開く`}
                k={k}
                onOpen={() => onOpen(k)}
              >
                {fresh > 0 && <span className="tool-tag">新規{fresh}件</span>}
                {tags.map(
                  ([label, n]) =>
                    n > 0 && (
                      <span key={label} className="tool-tag">
                        {label} {n}件
                      </span>
                    ),
                )}
              </OpenRow>
            );
          })}
      </section>
      <section className="section">
        <SectionHead
          title="アプリ・ゲームの制作"
          note="ここでの許可は不要です。使うものだけ準備します。"
          more="設定はCEOが行います。パスワード・トークン・Apple ID などの値は、画面にも記録にも残しません。"
        />
        <ul className="tool-set">
          {MAKE.map(([t, name, use]) => (
            <li key={t}>
              <div className="tool-main">
                <span className="cap-name">{name}</span>
                <div className="cap-what">{use}</div>
              </div>
              {setup(t, name)}
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

const CHROME_STEPS = [
  "Google のサイト（google.com/chrome）から、Mac 用の Google Chrome をダウンロードします。",
  "ダウンロードしたファイルを開き、Google Chrome を「アプリケーション」フォルダへドラッグします。",
  "ここで「再確認」を押します。AIDC は毎回新しい一時プロフィールで開くため、Chrome へのログインや設定は不要です。",
];

/** Chrome（ブラウザでの確認。Q109） */
function ChromeTool() {
  const res = useLive<ChromeSetupView>("/api/connections/chrome", ["settings"]);
  const [fresh, setFresh] = useState<ChromeSetupView>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const s = fresh ?? res.data;
  const recheck = async () => {
    setBusy(true);
    setError(undefined);
    try {
      setFresh(await call<ChromeSetupView>("GET", "/api/connections/chrome"));
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(false);
  };
  return (
    <ToolSection
      id="chrome"
      title="ブラウザでの確認"
      ready={s?.found}
      purpose="社員が作成したページやゲームの動作確認に使います。"
      more="Chrome を使います。AIDC がバックグラウンドで開き、この Mac の中だけに接続します。CEO が使っている Chrome の履歴やログインは使用しません。"
      steps={CHROME_STEPS}
    >
      <Notice text={error ?? res.error} />
      {s && (
        <>
          <ul className="ios-parts">
            <Row
              name="Google Chrome"
              ok={s.found}
              text={s.found ? `${s.app}${s.version ? `（${s.version}）` : ""}` : "見つかりません"}
            />
          </ul>
          <button type="button" className="btn sm" disabled={busy} onClick={() => void recheck()}>
            再確認
          </button>
        </>
      )}
    </ToolSection>
  );
}
