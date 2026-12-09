import type { AidcBridge, ApiResult, ChangeEvent } from "@aidc/shared";

// スマホの画面の橋渡し（要件「スマホからの操作」）。PCでは Electron のメインが合言葉を付けて中継するが、
// スマホでは同じ実行サービスに、登録した端末の合言葉（クッキー。画面のスクリプトからは読めない）を付けて直接つなぐ。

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
    super("PCに接続できません。PCが起動していて、Tailscale につながっているか確かめてください");
  }
}

export function webBridge(): AidcBridge {
  const listeners = new Set<(events: ChangeEvent[]) => void>();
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
      // 切れていた間の変化は分からないので、すべて読み直させる
      if (lost) for (const l of listeners) l(ALL);
      lost = false;
    });
    source.addEventListener("error", () => {
      lost = true;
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
    for (const l of listeners) l(ALL);
  });
  return {
    kind: "phone",
    async request<T>(method: string, path: string, body?: unknown): Promise<ApiResult<T>> {
      let res: Response;
      try {
        res = await fetch(path, {
          method,
          credentials: "same-origin",
          headers: body === undefined ? {} : { "content-type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      } catch {
        throw new OfflineError();
      }
      const text = await res.text();
      let parsed: unknown;
      try {
        parsed = text ? JSON.parse(text) : undefined;
      } catch {
        parsed = { error: `PCに接続できません（${res.status}）` };
      }
      return { status: res.status, body: parsed as T };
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
