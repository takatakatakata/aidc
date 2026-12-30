import type { UnitySetupView } from "@aidc/shared";
import { useState } from "react";
import { call, errorText, useLive } from "./api.ts";
import { Row } from "./IphoneApp.tsx";
import { ToolSection } from "./ToolSection.tsx";
import { Notice, WithMore } from "./ui.tsx";

// 設定 › ツールの「Unity」（要件 Q122 (11)）。CEO が Unity Hub で入れた Unity を AIDC が確かめた結果と、
// 社員に必ず付ける AIDC のスキル「unity」の中身（編集できない）を示す

const UNITY_STEPS = [
  "Mac の空き容量を50GB ほど用意します（本体とモジュールで約23GB。制作中の一時ファイルにも容量が必要です）。",
  "Unity の公式サイト（unity.com）から、Mac 用の Unity Hub をダウンロードし、「アプリケーション」フォルダへ移します。",
  "Unity Hub を開いてログインし、設定の「Licenses」で、使うライセンス（個人なら Unity Personal）を有効にします。利用条件は Unity の規約で確認してください。",
  "「Installs」の「Install Editor」で、Unity 6 の正式版をインストールします。モジュールは「iOS Build Support」と「Mac Build Support (IL2CPP)」を選びます。",
  "「再確認」を押します。モジュールを後から追加するときは、「Installs」の該当バージョンの歯車から「Add modules」を開きます。",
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
  const part = (ok: boolean) =>
    ok ? "インストール済み" : s?.version ? "未インストール" : "本体のインストール後に確認";
  return (
    <ToolSection
      id="unity"
      title="Unity"
      ready={s?.usable}
      purpose="3D ゲームを制作し、書き出します。使えるのは、Bash の権限を持つ社員です。"
      more="Mac 版と iPhone アプリに書き出せます。プロジェクトのサンドボックスが「標準」かサンドボックスなしのときに使えます。AIDC が、専用のサンドボックスの中で Unity 6 をバックグラウンドで動かします。"
      steps={UNITY_STEPS}
    >
      <Notice text={error ?? res.error} />
      {!s && !res.error && <p className="muted">この Mac を確認しています…</p>}
      {s && (
        <>
          <p>
            {s.usable
              ? "条件に合う社員に、Unity を操作するツールと、下のスキルを自動で付与します。"
              : "不足しているものがあります。すべてそろうと、社員が使えます。"}
          </p>
          <ul className="ios-parts">
            <Row name="Unity Hub" ok={s.hub} text={s.hub ? "インストール済み" : "見つかりません"} />
            <Row
              name="Unity の本体"
              ok={Boolean(s.version)}
              text={
                s.version
                  ? `${s.version}${s.others.length ? `（ほかに ${s.others.join("、")}）` : ""}`
                  : "Unity 6 の正式版が見つかりません"
              }
            />
            <Row name="iOS 用のモジュール" ok={s.ios} text={part(s.ios)} />
            <Row name="Mac 用のモジュール" ok={s.mac} text={part(s.mac)} />
            <Row
              name="ライセンス"
              ok={s.license}
              text={s.license ? "有効（内容は読み取りません）" : "見つかりません"}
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
            <p className="muted">あなたが Unity で開くと、社員の書いた C# がサンドボックスの外で動きます。</p>
          </WithMore>
          <details className="godot-skill">
            <summary>社員に付与するスキル「unity」（AIDC が用意したもの。編集できません）</summary>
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
