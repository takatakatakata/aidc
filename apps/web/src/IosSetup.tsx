import type { IosPart, IosStatus } from "@aidc/shared";
import { useState } from "react";
import { call, errorText, useLive } from "./api.ts";
import { Notice } from "./ui.tsx";

// 設定 › アクセス権限で iOS での確認を選ぶと開く（Q119）：要るものがこの Mac にあるかと版、足りないものの入れ方。
// Xcode・シミュレーター・操作の道具は CEO が入れる。Expo Go だけは、ボタンを押したときに AIDC が取る

const megabytes = (n: number) => Math.round(n / 1_000_000);

export function IosSetup({ needs }: { needs: string[] }) {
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
    <section className="cap-detail" aria-label="iOS での確認に要るもの">
      {needs.length > 0 && (
        <p className="muted">{needs.join("と")}も選ぶと使えます（社員のサーバーを立てるために要ります）。</p>
      )}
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
    </section>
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
