import type { IosPart, IosStatus } from "@aidc/shared";
import { useState } from "react";
import { call, errorText, useLive } from "./api.ts";
import { ToolSection } from "./ToolSection.tsx";
import { Notice } from "./ui.tsx";

// 設定 › ツールの「iOS シミュレーター」（Q119、v0.117 でアクセス権限から移した）：要るものがこの Mac にあるかと版、
// 足りないものの入れ方。Xcode・シミュレーター・操作の道具は CEO が入れる。Expo Go だけは、ボタンを押したときに AIDC が取る

const megabytes = (n: number) => Math.round(n / 1_000_000);

const IOS_STEPS = [
  "App Store から Xcode をインストールし、一度開いて、案内に沿って追加のコンポーネントをインストールします。",
  "Xcode の「設定」（Settings）の「Components」で、iOS のシミュレーター（iOS … Simulator）をインストールします。",
  "ターミナルで「brew install cameroncooke/axe/axe」を実行し、操作用のツール（AXe）をインストールします（Homebrew が必要です）。",
  "下の「Expo Go をダウンロード」を押します。AIDC が、改ざんがないことを確認して保存します。",
  "「再確認」を押し、すべて「インストール済み」になれば使えます。",
];

export function IosSetup() {
  const ios = useLive<IosStatus>("/api/ios", ["settings"]);
  const [checked, setChecked] = useState<IosStatus>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // 確かめ直した結果は、次の知らせで読み直すまで使う
  const s = checked ?? ios.data;
  const act = async (f: () => Promise<IosStatus>) => {
    setBusy(true);
    setError(undefined);
    try {
      setChecked(await f());
      await ios.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setChecked(undefined);
      setBusy(false);
    }
  };
  const loading = s?.downloading !== undefined;
  return (
    <ToolSection
      id="ios"
      title="iOS での確認"
      ready={s?.ready}
      purpose="社員が Expo で作成したアプリの動作確認に使います。"
      more="権限「iOS での確認」で、iOS シミュレーターの Expo Go を使います。シミュレーターは毎回新しく作成し、専用のサンドボックスで動かします。"
      steps={IOS_STEPS}
    >
      <Notice text={error ?? ios.error} />
      {!s && !ios.error && <p className="muted">この Mac を確認しています…</p>}
      {s && (
        <>
          <p>
            {s.ready ? "必要なものはすべてそろっています。" : "不足しているものがあります。すべてそろうと使えます。"}
          </p>
          <ul className="ios-parts">
            <Part name="Xcode" part={s.xcode} />
            <Part name="iOS のシミュレーター" part={s.simulator} prefix="iOS " />
            <Part name="AXe" part={s.axe} />
            <Part name="Expo Go" part={s.expoGo}>
              {!s.expoGo.ok && (
                <>
                  <div className="cap-what">
                    作成したアプリを表示するアプリです（{s.expoGoVersion}・{megabytes(s.expoGoBytes)}MB）。
                  </div>
                  {loading ? (
                    <output className="cap-what">ダウンロード中… {Math.round((s.downloading ?? 0) * 100)}%</output>
                  ) : (
                    <button
                      type="button"
                      className="btn sm"
                      disabled={busy}
                      onClick={() => void act(() => call<IosStatus>("POST", "/api/ios/expo-go"))}
                    >
                      Expo Go をダウンロード
                    </button>
                  )}
                  <Notice text={s.downloadError} />
                </>
              )}
            </Part>
          </ul>
          {!s.ready && (
            <button
              type="button"
              className="btn sm"
              disabled={busy}
              onClick={() => void act(() => call<IosStatus>("GET", "/api/ios?fresh=1"))}
            >
              再確認
            </button>
          )}
          <p className="muted">Expo の SDK は {s.sdk} です。確認中は、空き容量とメモリを約1.6GB使います。</p>
        </>
      )}
    </ToolSection>
  );
}

function Part({
  name,
  part,
  prefix = "",
  children,
}: {
  name: string;
  part: IosPart;
  prefix?: string;
  children?: React.ReactNode;
}) {
  return (
    <li>
      <div className="ios-part">
        <span className="cap-name">{name}</span>
        <span className={part.ok ? "muted" : "ios-missing"}>
          {part.ok ? `インストール済み（${prefix}${part.version ?? ""}）` : "未インストール"}
        </span>
      </div>
      {!part.ok && part.problem && !children && <div className="cap-what">{part.problem}</div>}
      {children}
    </li>
  );
}
