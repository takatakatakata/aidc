import { short } from "./ios-sim.ts";

// iOS での確認（Q119）の、社員の Metro（Expo の開発用サーバー）とのやりとり。この Mac の中だけでつなぐ。
// 返ってくるものは社員のサーバーが作るため、形も行き先も信じない

/** 道具の使い方の誤りや、始められない理由（AIに直してもらう・部長に伝えてもらうためのもの） */
export class IosInputError extends Error {}

const MAX_LOGS = 60;
const MAX_BUNDLE_BYTES = 200 * 1024 ** 2;

const metroFetch = (port: number, path: string, signal: AbortSignal, headers: Record<string, string> = {}) =>
  // 社員のサーバーが返した行き先にはついて行かない（AIDC はサンドボックスの外で動いているため）
  fetch(`http://127.0.0.1:${port}${path}`, { headers, redirect: "error", signal });

/** その社員のサーバーの中から、Expo の開発用サーバー（Metro）を見つける */
export async function metroPort(wanted: number | undefined, ports: number[], signal: AbortSignal): Promise<number> {
  if (wanted !== undefined && !ports.includes(wanted))
    throw new IosInputError(
      `ポート ${wanted} は、あなたの作業で動いているサーバーではありません（いま動いているもの：${ports.join("、") || "なし"}）`,
    );
  for (const port of wanted !== undefined ? [wanted] : ports) {
    const ok = await metroFetch(port, "/status", AbortSignal.any([signal, AbortSignal.timeout(5_000)]))
      .then(async (r) => r.ok && (await r.text()).includes("packager-status:running"))
      .catch(() => false);
    if (ok) return port;
  }
  throw new IosInputError(
    "あなたの作業で動いている Expo の開発用サーバー（Metro）が見つかりません。裏で「CI=1 npx expo start --localhost --port $PORT」を動かし、動いたことを確かめてから呼んでください",
  );
}

/** Metro が止まっているか（つなごうとして断られたときだけ。忙しくて返事が遅いのは止まったとみなさない） */
export const metroGone = (port: number, signal: AbortSignal): Promise<boolean> =>
  metroFetch(port, "/status", AbortSignal.any([signal, AbortSignal.timeout(5_000)])).then(
    () => false,
    (e) => (e as { cause?: { code?: string } }).cause?.code === "ECONNREFUSED",
  );

/** アプリのコードをまとめさせておく（初めは5〜10秒かかる）。問題があれば、端末を起動する前に返す */
export async function prepareBundle(port: number, sdk: number, signal: AbortSignal): Promise<string | undefined> {
  const limited = AbortSignal.any([signal, AbortSignal.timeout(100_000)]);
  const reason = async (r: Response) => {
    const t = short(await r.text(), 4000);
    try {
      const j = JSON.parse(t) as { message?: string; error?: string };
      return j.message ?? j.error ?? t;
    } catch {
      return t;
    }
  };
  try {
    const m = await metroFetch(port, "/", limited, {
      "expo-platform": "ios",
      accept: "application/expo+json,application/json",
    });
    if (!m.ok) return `Metro がアプリの案内を返しませんでした（${m.status}）：${short(await reason(m))}`;
    const manifest = (await m.json()) as {
      launchAsset?: { url?: string };
      extra?: { expoClient?: { sdkVersion?: string } };
    };
    const used = manifest.extra?.expoClient?.sdkVersion ?? "";
    if (used && Number(used.split(".")[0]) !== sdk)
      return `このアプリの Expo の SDK は ${used} ですが、確かめに使う Expo Go は SDK ${sdk} 用です。SDK ${sdk} に合わせてください`;
    const url = new URL(manifest.launchAsset?.url ?? "", `http://127.0.0.1:${port}`);
    if (Number(url.port) !== port || !["127.0.0.1", "localhost"].includes(url.hostname))
      return "アプリのコードの置き場所が、あなたの Metro ではありません。--localhost を付けて立て直してください";
    const b = await metroFetch(port, `${url.pathname}${url.search}`, limited);
    if (!b.ok) return `アプリのコードをまとめられませんでした：${short(await reason(b))}`;
    let size = 0;
    for await (const chunk of b.body ?? []) {
      size += chunk.length;
      if (size > MAX_BUNDLE_BYTES) return "アプリのコードが大きすぎます";
    }
    return undefined;
  } catch (e) {
    if (signal.aborted) return undefined;
    return `Metro からアプリのコードを取れませんでした：${short((e as Error).message, 300)}`;
  }
}

/** 記録の値を文字にする（オブジェクトは、添えられた中身の要約を使う） */
function valueText(a: Record<string, unknown>): string {
  const p = a.preview as { properties?: { name: string; value?: string }[] } | undefined;
  if (p?.properties?.length) return `{${p.properties.map((x) => `${x.name}: ${x.value ?? "…"}`).join(", ")}}`;
  return String(a.value ?? a.description ?? a.unserializableValue ?? a.type);
}

/** アプリの記録（console とエラー）を、Metro の調べる口から受け取る */
export class MetroLogs {
  private readonly out = { console: [] as string[], errors: [] as string[] };
  private constructor(private readonly ws: WebSocket) {
    ws.addEventListener("message", (m) => this.take(String(m.data)));
    const send = () => ws.send(JSON.stringify({ id: 1, method: "Runtime.enable", params: {} }));
    if (ws.readyState === WebSocket.OPEN) send();
    else ws.addEventListener("open", send);
  }

  /** アプリの JavaScript が動き始めていれば、つなぐ（まだなら undefined） */
  static async connect(port: number): Promise<MetroLogs | undefined> {
    try {
      const r = await metroFetch(port, "/json/list", AbortSignal.timeout(3_000));
      const list = (await r.json()) as { webSocketDebuggerUrl?: string }[];
      const raw = Array.isArray(list) ? list.at(-1)?.webSocketDebuggerUrl : undefined;
      if (!raw) return undefined;
      const u = new URL(raw);
      return new MetroLogs(
        // Metro は、自分の住所から来たもの（Origin）だけを受け付ける。headers は Node.js の WebSocket の指定
        new WebSocket(`ws://127.0.0.1:${port}${u.pathname}${u.search}`, {
          headers: { Origin: `http://127.0.0.1:${port}` },
        } as unknown as string[]),
      );
    } catch {
      return undefined;
    }
  }

  private push(list: string[], s: string) {
    // 行の長い住所は、ファイルの名前と位置だけにする
    const text = short(s.replace(/https?:\/\/127\.0\.0\.1:\d+\/([\w./-]*?\.bundle)[^\s:)]*/g, "$1"), 800);
    // 同じものが続くときは、1つにまとめて数を付ける（再描画のたびに出る警告など）
    const last = list.at(-1)?.replace(/（×\d+）$/, "");
    if (last === text) {
      const n = Number(/（×(\d+)）$/.exec(list.at(-1) ?? "")?.[1] ?? 1);
      list[list.length - 1] = `${last}（×${n + 1}）`;
      return;
    }
    if (list.length < MAX_LOGS) list.push(text);
    else if (list.length === MAX_LOGS) list.push("（これより後は省略）");
  }

  private take(raw: string) {
    try {
      const { method, params } = JSON.parse(raw) as { method?: string; params?: Record<string, unknown> };
      if (method === "Runtime.consoleAPICalled" && params) {
        const args = (params.args as Record<string, unknown>[]).map(valueText);
        // 「%s」の入った文は、続く値を当てはめて1つの文にする
        const text = /%[sdo]/.test(args[0] ?? "")
          ? [args.shift()?.replace(/%[sdo]/g, () => args.shift() ?? ""), ...args].join(" ")
          : args.join(" ");
        // Expo と React Native が自分で出すもの（調べる口への案内、起動の値）は、アプリの記録ではない
        if (/unsupported debugging client|^Running "main" with/.test(text)) return;
        const bad = params.type === "error" || params.type === "assert";
        this.push(bad ? this.out.errors : this.out.console, `console.${params.type}: ${text}`);
      } else if (method === "Runtime.exceptionThrown" && params) {
        const d = params.exceptionDetails as { text?: string; exception?: { description?: string } };
        this.push(this.out.errors, `例外：${d.exception?.description ?? d.text ?? ""}`);
      }
    } catch {
      // 読めない知らせは捨てる（社員のサーバーが返す値のため、形を信じない）
    }
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // 閉じていてもよい
    }
    return this.out;
  }
}
