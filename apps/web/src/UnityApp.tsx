import type { UnitySetupView } from "@aidc/shared";
import { useState } from "react";
import { call, errorText, useLive } from "./api.ts";
import { Row } from "./IphoneApp.tsx";
import { ToolSection } from "./ToolSection.tsx";
import { Notice, WithMore } from "./ui.tsx";

// 設定 › 外部ツールの「Unity」（要件 Q122 (11)）。CEO が Unity Hub で入れた Unity を AIDC が確かめた結果と、
// 社員に必ず付ける AIDC のスキル「unity」の中身（編集できない）を示す

const UNITY_STEPS = [
  "Mac の空きを50GB ほど作ります（本体と部品で約23GB。ゲームの中間のファイルも大きくなります）。",
  "Unity の公式サイト（unity.com）から、Mac 用の Unity Hub をダウンロードし、「アプリケーション」フォルダへ移します。",
  "Unity Hub を開いてログインし、設定の「Licenses」で、使うライセンス（個人なら Unity Personal）を有効にします。使える条件は Unity の規約で確認してください。",
  "「Installs」の「Install Editor」で、Unity 6 の正式版を入れます。部品は「iOS Build Support」と「Mac Build Support (IL2CPP)」を選びます。",
  "「再確認」を押します。部品を後から足すときは、「Installs」のその版の歯車から「Add modules」を開きます。",
];

export function UnitySettings() {
  const res = useLive<UnitySetupView>("/api/connections/unity", ["settings"]);
  const [fresh, setFresh] = useState<UnitySetupView>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const s = fresh ?? res.data;
  const recheck = async () => {
    setBusy(true);
    setError(undefined);
    try {
      setFresh(await call<UnitySetupView>("GET", "/api/connections/unity?fresh=1"));
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(false);
  };
  const part = (ok: boolean) => (ok ? "あります" : s?.version ? "ありません" : "本体が見つかると確認します");
  return (
    <ToolSection
      id="unity"
      title="Unity"
      ready={s?.usable}
      purpose="3D ゲームを作り、Mac 版と iPhone のアプリに書き出すために使います。"
      more="使えるのは、権限「Bash」を持ち、プロジェクトのサンドボックスが「広い」かサンドボックスなしの社員です。AIDC が自分のサンドボックスの中で、画面を出さずに Unity 6 を動かします。"
      steps={UNITY_STEPS}
    >
      <Notice text={error ?? res.error} />
      {!s && !res.error && <p className="muted">この Mac を確認しています…</p>}
      {s && (
        <>
          <p>
            {s.usable
              ? "条件に合う社員に、Unity を動かす道具と、下のスキルを必ず付けます。"
              : "足りないものがあります。そろうと社員が使えます。"}
          </p>
          <ul className="ios-parts">
            <Row name="Unity Hub" ok={s.hub} text={s.hub ? "あります" : "見つかりません"} />
            <Row
              name="Unity の本体"
              ok={Boolean(s.version)}
              text={
                s.version
                  ? `${s.version}${s.others.length ? `（ほかに ${s.others.join("、")}）` : ""}`
                  : "Unity 6 の正式版が見つかりません"
              }
            />
            <Row name="iOS 用の部品" ok={s.ios} text={part(s.ios)} />
            <Row name="Mac 用の部品" ok={s.mac} text={part(s.mac)} />
            <Row
              name="ライセンス"
              ok={s.license}
              text={s.license ? "あります（中身は読みません）" : "見つかりません"}
            />
          </ul>
          {s.missing.length > 0 && (
            <ul className="iphone-missing">
              {s.missing.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          )}
          <WithMore
            more={
              <>
                <p>アセットストアの素材を許可する手順：</p>
                <ul>
                  <li>
                    Unity の「Package Manager」の「My Assets」で「Download」を押します（ファイルは{" "}
                    <code>~/Library/Unity/Asset Store-5.x</code> に入ります）。
                  </li>
                  <li>資料室の「素材」に出るので、素材棚に追加します。</li>
                  <li>プロジェクトの「使う素材」で選ぶと、社員が取り込みます。</li>
                </ul>
              </>
            }
          >
            <p className="muted">
              社員が作ったプロジェクトをあなたが Unity で開くと、社員の書いた C# がサンドボックスの外で動きます。
            </p>
          </WithMore>
          <details className="godot-skill">
            <summary>社員に付けるスキル「unity」（AIDC が用意したもの。編集できません）</summary>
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
