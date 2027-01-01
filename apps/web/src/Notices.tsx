import type { CeoNotice } from "@aidc/shared";
import { useState } from "react";
import { call, errorText, useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { isPhone } from "./phone.ts";
import { Notice } from "./ui.tsx";

/** CEOへの1回だけのお知らせ（受信箱の上）。閉じたら出さない。返事は要らないので、対応待ちの件数には数えない */
export function CeoNotices() {
  const { nav } = useApp();
  const list = useLive<CeoNotice[]>("/api/notices", ["inbox"]);
  const [error, setError] = useState<string>();
  const close = async (id: string) => {
    setError(undefined);
    try {
      await call("POST", `/api/notices/${id}/close`);
      await list.reload();
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <>
      <Notice text={error} />
      {list.data?.map((n) => (
        <section key={n.id} className="ceo-notice" aria-label="お知らせ">
          <p>{n.body}</p>
          <div className="acts">
            {!isPhone() && (
              <button
                type="button"
                className="btn sm"
                onClick={() =>
                  nav.open({ kind: "settings", tab: "tools", ...(n.kind === "mcp-new" && { tool: "mcp" as const }) })
                }
              >
                ツールの設定を開く
              </button>
            )}
            <button type="button" className="btn sm" aria-label="お知らせを閉じる" onClick={() => void close(n.id)}>
              閉じる
            </button>
          </div>
        </section>
      ))}
    </>
  );
}
