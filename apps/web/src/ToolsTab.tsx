import type { ChromeSetupView } from "@aidc/shared";
import { useState } from "react";
import { call, errorText, useLive } from "./api.ts";
import { ExpoSettings } from "./ExpoGo.tsx";
import { GithubSettings } from "./GithubSettings.tsx";
import { GodotSettings } from "./GodotApp.tsx";
import { IosSetup } from "./IosSetup.tsx";
import { IphoneSettings, Row } from "./IphoneApp.tsx";
import { ToolSection } from "./ToolSection.tsx";
import { UnitySettings } from "./UnityApp.tsx";
import { Notice, WithMore } from "./ui.tsx";

// 設定 › 外部ツール（要件「設定 › 外部ツール」、v0.117）：AIDC が使う外部のツールとサービスの、準備の状態と接続。
// どの欄も同じ形（準備の状態、何に使うか、接続の手順、確かめ直す、接続の設定）にする。
// 社員に使わせるかは設定 › アクセス権限で選ぶため、ここでは選ばない

export function ToolsTab() {
  return (
    <>
      <div className="tools-intro">
        <WithMore more="準備は CEO が行います。パスワード・トークン・Apple ID などの値は、ここにも記録にも出しません。">
          <p className="muted">AIDC が使う外部のツールの準備です。社員への許可は、設定 › アクセス権限で選びます。</p>
        </WithMore>
      </div>
      <ChromeTool />
      <IosSetup />
      <IphoneSettings />
      <GodotSettings />
      <UnitySettings />
      <GithubSettings />
      <ExpoSettings />
    </>
  );
}

const CHROME_STEPS = [
  "Google のサイト（google.com/chrome）から、Mac 用の Google Chrome をダウンロードします。",
  "ダウンロードしたファイルを開き、Google Chrome を「アプリケーション」フォルダへドラッグします。",
  "ここで「再確認」を押します。AIDC は毎回使い捨てのプロフィールで開くため、Chrome へのログインや設定は要りません。",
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
      title="Chrome"
      ready={s?.found}
      purpose="社員が作ったページやゲームを、開いて確かめるために使います。"
      more="権限「ブラウザでの確認」で使います。AIDC が画面を出さずに開き、この Mac の中だけにつなぎます。CEO が使っている Chrome の履歴やログインには触れません。"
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
