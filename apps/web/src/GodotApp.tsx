import type { GodotSetupView } from "@aidc/shared";
import { useState } from "react";
import { call, errorText, useLive } from "./api.ts";
import { Row } from "./IphoneApp.tsx";
import { ToolSection } from "./ToolSection.tsx";
import { Notice } from "./ui.tsx";

// 設定 › 外部ツールの「Godot」（要件 Q122 (10)、v0.117 でアクセス権限から移した）。CEO が入れた Godot を AIDC が
// 確かめた結果と、社員に必ず付ける AIDC のスキル「godot」の中身（編集できない）を示す

const GODOT_STEPS = [
  "Godot の公式サイト（godotengine.org）から、Mac 用の Godot 4 をダウンロードします（「.NET」と付いていないもの）。",
  "Godot.app を「アプリケーション」フォルダへ移します。",
  "Godot を開き、最初の画面（プロジェクトマネージャー）で新しいプロジェクトを作って開きます。場所はどこでもよく、あとで削除してかまいません（最初の画面には、次のメニューがありません）。",
  "画面の上のメニューバーの「エディター」から「エクスポートテンプレートの管理…」を開き、「ダウンロードしてインストール」を押します（約1GB）。",
  "「再確認」を押します。Godot の版を上げたときは、新しい版のエクスポートテンプレートも同じように入れます。",
];

export function GodotSettings() {
  const res = useLive<GodotSetupView>("/api/connections/godot", ["settings"]);
  const [fresh, setFresh] = useState<GodotSetupView>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const s = fresh ?? res.data;
  const recheck = async () => {
    setBusy(true);
    setError(undefined);
    try {
      setFresh(await call<GodotSetupView>("GET", "/api/connections/godot?fresh=1"));
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(false);
  };
  const versionOk = Boolean(s?.app && s.version && s.templates.dir);
  return (
    <ToolSection
      id="godot"
      title="Godot"
      ready={s?.usable}
      purpose="ゲームを作り、Web 版と iPhone のアプリに書き出すために使います。"
      more="使えるのは、権限「Bash」を持ち、プロジェクトのサンドボックスが「広い」かサンドボックスなしの社員です。使える状態のときは、その社員に下のスキルを必ず付けます。対応する版は Godot 4 です。"
      steps={GODOT_STEPS}
    >
      <Notice text={error ?? res.error} />
      {!s && !res.error && <p className="muted">この Mac を確認しています…</p>}
      {s && (
        <>
          <p>
            {s.usable
              ? "条件に合う社員に、Godot の場所と版を伝え、下のスキルを必ず付けます。"
              : "足りないものがあります。そろうと社員が使えます。"}
          </p>
          <ul className="ios-parts">
            <Row
              name="Godot の本体"
              ok={versionOk}
              text={s.app ? `${s.app}${s.version ? `（${s.version}）` : ""}` : "見つかりません"}
            />
            <Row
              name="Web 用のひな形"
              ok={s.templates.web}
              text={s.templates.web ? "あります" : s.templates.dir ? "ありません" : "本体の版が分かると確認します"}
            />
            <Row
              name="iOS 用のひな形"
              ok={s.templates.ios}
              text={s.templates.ios ? "あります" : s.templates.dir ? "ありません" : "本体の版が分かると確認します"}
            />
          </ul>
          {s.missing.length > 0 && (
            <ul className="iphone-missing">
              {s.missing.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          )}
          <details className="godot-skill">
            <summary>社員に付けるスキル「godot」（AIDC が用意したもの。編集できません）</summary>
            <pre>{s.skill}</pre>
          </details>
          <button type="button" className="btn sm" disabled={busy} onClick={() => void recheck()}>
            再確認
          </button>
        </>
      )}
    </ToolSection>
  );
}
