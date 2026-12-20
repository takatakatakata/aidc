import type { IosPart, IosStatus } from "@aidc/shared";
import { useState } from "react";
import { call, errorText, useLive } from "./api.ts";
import { ToolSection } from "./ToolSection.tsx";
import { Notice } from "./ui.tsx";

// 設定 › 外部ツールの「iOS シミュレーター」（Q119、v0.117 でアクセス権限から移した）：要るものがこの Mac にあるかと版、
// 足りないものの入れ方。Xcode・シミュレーター・操作の道具は CEO が入れる。Expo Go だけは、ボタンを押したときに AIDC が取る

const megabytes = (n: number) => Math.round(n / 1_000_000);

const IOS_STEPS = [
  "App Store から Xcode を入れ、一度開いて、求められた追加の部品を入れます。",
  "Xcode の「設定」（Settings）の「Components」で、iOS のシミュレーター（iOS … Simulator）を入れます。",
  "ターミナルで「brew install cameroncooke/axe/axe」を実行して、操作の道具（AXe）を入れます（Homebrew が要ります）。",
  "下の「Expo Go を取る」を押します。AIDC が取って、照合値を確かめて置きます。",
  "「確かめ直す」を押し、すべて「あります」になれば使えます。",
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
      title="iOS シミュレーター"
      ready={s?.ready}
      purpose="iOS での確認で、社員が Expo で作った iPhone・iPad のアプリを、この Mac の iOS シミュレーターの Expo Go で開いて確かめるために使います。端末は毎回使い捨てで、別のサンドボックスで閉じ込めます。"
      steps={IOS_STEPS}
    >
      <Notice text={error ?? ios.error} />
      {!s && !ios.error && <p className="muted">この Mac を確かめています…</p>}
      {s && (
        <>
          <p>{s.ready ? "必要なものはすべてそろっています。" : "足りないものがあります。そろうと使えます。"}</p>
          <ul className="ios-parts">
            <Part name="Xcode" part={s.xcode} />
            <Part name="iOS のシミュレーター" part={s.simulator} prefix="iOS " />
            <Part name="操作の道具（AXe）" part={s.axe} />
            <Part name="Expo Go" part={s.expoGo}>
              {!s.expoGo.ok && (
                <>
                  <div className="cap-what">
                    作ったアプリを開くためのアプリです。{s.expoGoSource} から {s.expoGoVersion}（
                    {megabytes(s.expoGoBytes)}
                    MB）を取り、照合値を確かめて AIDC のデータ領域に置きます。
                  </div>
                  {loading ? (
                    <output className="cap-what">取っています… {Math.round((s.downloading ?? 0) * 100)}%</output>
                  ) : (
                    <button
                      type="button"
                      className="btn sm"
                      disabled={busy}
                      onClick={() => void act(() => call<IosStatus>("POST", "/api/ios/expo-go"))}
                    >
                      Expo Go を取る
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
              確かめ直す
            </button>
          )}
          <p className="muted">
            使える Expo の SDK は {s.sdk} です。確かめている間は、約1.6GBの空き容量とメモリを使います（同時に1台まで）。
          </p>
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
          {part.ok ? `あります（${prefix}${part.version ?? ""}）` : "ありません"}
        </span>
      </div>
      {!part.ok && part.problem && !children && <div className="cap-what">{part.problem}</div>}
      {children}
    </li>
  );
}
