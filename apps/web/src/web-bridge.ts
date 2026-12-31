import type { AidcBridge, ApiResult, ChangeEvent } from "@aidc/shared";
import { connection, markOffline, markOnline, onConnection } from "./connection.ts";
import { fetchWithin, REPLY_WAIT_MS } from "./fetch-within.ts";
import { checkScreen } from "./new-screen.ts";

// スマホ・タブレットの画面の橋渡し（要件「スマホ・タブレットからの操作」）。PCでは Electron のメインが合言葉を付けて中継するが、
// スマホ・タブレットでは同じ実行サービスに、登録した端末の合言葉（クッキー。画面のスクリプトからは読めない）を付けて直接つなぐ。

/** つなぎ直したときに、すべての画面を読み直させる知らせ */
const ALL: ChangeEvent[] = (
  [
    "org",
    "projects",
    "messages",
    "inbox",
    "runs",
    "usage",
    "settings",
    "advisor",
    "library",
    "data",
    "drafts",
    "devices",
  ] as const
).map((topic) => ({ topic }));

/** PCに届かなかった（PCが止まっている・Tailscale が切れている） */
export class OfflineError extends Error {
  constructor() {
    super("PCに接続できません。PCが起動していて、Tailscale につながっているか確認してください");
  }
}

/**
 * 本人確認（パスキー）。影響の大きい操作を実行サービスが「本人確認が要る」と断ったら、画面に確認を出し、
 * 確認の結果を付けて同じ操作を送り直す。null はやめた（または確認できなかった）とき
 */
export type Verifier = (mode: "register" | "assert", reason: string) => Promise<string | null>;
let verifier: Verifier | undefined;
export const setVerifier = (v: Verifier | undefined) => {
  verifier = v;
};
export const VERIFY_HEADER = "x-aidc-verify";
let probe = () => {};

export function webBridge(): AidcBridge {
  const listeners = new Set<(events: ChangeEvent[]) => void>();
  // 届かなくなったら、5秒ごとに確かめ直す。つながったら画面をすべて読み直させる
  let probing: ReturnType<typeof setInterval> | undefined;
  probe = () => {
    if (probing) return;
    probing = setInterval(async () => {
      try {
        const res = await fetchWithin("/api/health", { credentials: "same-origin" });
        if (res.status === 502 || res.status === 504) return;
        markOnline();
      } catch {
        // まだ届かない
      }
    }, 5000);
  };
  onConnection(() => {
    if (!connection().online || !probing) return;
    clearInterval(probing);
    probing = undefined;
    for (const l of listeners) l(ALL);
  });
  let source: EventSource | undefined;
  let lost = false;
  const open = () => {
    if (source || listeners.size === 0) return;
    source = new EventSource("/api/events");
    source.addEventListener("change", (e) => {
      const events = JSON.parse((e as MessageEvent<string>).data) as ChangeEvent[];
      for (const l of listeners) l(events);
    });
    source.addEventListener("ready", () => {
      markOnline();
      // 切れていた間の変化は分からないので、すべて読み直させる
      if (lost) for (const l of listeners) l(ALL);
      // PCの AIDC を新しくすると一度切れるので、つながったときに画面が古くなっていないかも確かめる
      if (lost) void checkScreen();
      lost = false;
    });
    source.addEventListener("error", () => {
      lost = true;
      // 届くかを確かめる（EventSource は自分でつなぎ直すが、つながらない間を画面に示す）
      void fetchWithin("/api/health", { credentials: "same-origin" })
        .then((res) => {
          if (res.status === 502 || res.status === 504) throw new Error("PCに接続できません");
          markOnline();
        })
        .catch(() => {
          markOffline();
          probe();
        });
    });
  };
  // アプリを裏に回すと切れることがある。戻ったら確かめ直す
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    if (source && source.readyState === EventSource.CLOSED) {
      source = undefined;
      lost = true;
      open();
    }
    void checkScreen();
    for (const l of listeners) l(ALL);
  });
  return {
    kind: "phone",
    async request<T>(method: string, path: string, body?: unknown): Promise<ApiResult<T>> {
      // PCに届かない間は、操作（読み出し以外）を送らずに断る（届いたときに古い操作が反映されないように）
      if (method !== "GET" && !connection().online) {
        probe();
        throw new OfflineError();
      }
      const send = async (verified?: string): Promise<ApiResult<T>> => {
        const headers: Record<string, string> = body === undefined ? {} : { "content-type": "application/json" };
        if (verified) headers[VERIFY_HEADER] = verified;
        let res: Response;
        try {
          res = await fetchWithin(
            path,
            {
              method,
              credentials: "same-origin",
              headers,
              body: body === undefined ? undefined : JSON.stringify(body),
            },
            method === "GET" ? REPLY_WAIT_MS : 0,
          );
        } catch {
          markOffline();
          probe();
          throw new OfflineError();
        }
        const text = await res.text();
        // Tailscale の中継は届いたが、AIDC が動いていない（PCは起きている）
        if ((res.status === 502 || res.status === 504) && !text.startsWith("{")) {
          markOffline();
          probe();
          throw new OfflineError();
        }
        markOnline();
        let parsed: unknown;
        try {
          parsed = text ? JSON.parse(text) : undefined;
        } catch {
          parsed = { error: `PCに接続できません（${res.status}）` };
        }
        return { status: res.status, body: parsed as T };
      };
      const first = await send();
      const need = first.body as { verify?: "register" | "assert"; error?: string } | undefined;
      if (first.status !== 401 || !need?.verify || !verifier) return first;
      const verified = await verifier(need.verify, need.error ?? "");
      if (!verified) return { status: 401, body: { error: "本人確認をキャンセルしました。操作は行っていません" } as T };
      return send(verified);
    },
    onChange(listener) {
      listeners.add(listener);
      open();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          source?.close();
          source = undefined;
        }
      };
    },
  };
}
