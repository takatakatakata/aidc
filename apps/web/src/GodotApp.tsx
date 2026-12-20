import type { GodotSetupView } from "@aidc/shared";
import { useState } from "react";
import { call, errorText, useLive } from "./api.ts";
import { Row } from "./IphoneApp.tsx";
import { Notice } from "./ui.tsx";

// 設定 › アクセス権限の「Godot」（要件 Q122 (10)）。CEO が入れた Godot を AIDC が確かめた結果と、
// 社員に必ず付ける AIDC のスキル「godot」の中身（編集できない）を示す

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
    <section className="section" aria-labelledby="godot-setup-h">
      <h3 id="godot-setup-h">Godot</h3>
      <p className="muted">
        社員が Godot 4 でゲームを作り、Web 版と iPhone のアプリに書き出せるようにします。Godot.app は CEO
        が「アプリケーション」フォルダに入れ、書き出しのひな形は Godot
        の「エクスポートテンプレートの管理」で入れます。使えるのは、権限「Bash」を持ち、プロジェクトのサンドボックスが「広い」かサンドボックスなしの社員です。
      </p>
      <Notice text={error ?? res.error} />
      {!s && !res.error && <p className="muted">この Mac を確かめています…</p>}
      {s && (
        <>
          <p>
            {s.usable
              ? "使えます。条件に合う社員に Godot の場所と版を伝え、下のスキルを必ず付けます。"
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
              text={s.templates.web ? "あります" : s.templates.dir ? "ありません" : "本体の版が分かると確かめます"}
            />
            <Row
              name="iOS 用のひな形"
              ok={s.templates.ios}
              text={s.templates.ios ? "あります" : s.templates.dir ? "ありません" : "本体の版が分かると確かめます"}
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
            確かめ直す
          </button>
        </>
      )}
    </section>
  );
}
