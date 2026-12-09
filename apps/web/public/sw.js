// AIDC のスマホの画面の Service Worker（要件「スマホからの操作」）。
// ホーム画面に追加したWebアプリにするために置く。通知（プッシュ）を受けて出す。
// 画面の入れ物（HTML・スクリプト・アイコン）だけを覚え、PCに接続できないときに開けるようにする
// （画面が「PCに接続できません」と最後に接続した時刻を出す）。業務の内容（/api）は覚えない。
const CACHE = "aidc-shell-v1";
// 入れたときに、画面の入れ物（入口のHTMLと、そこから読むスクリプト・スタイル・アイコン）を覚える
self.addEventListener("install", (e) => {
  self.skipWaiting();
  e.waitUntil(
    (async () => {
      const res = await fetch("/", { cache: "no-store" });
      if (!res.ok) return;
      const html = await res.clone().text();
      const cache = await caches.open(CACHE);
      await cache.put("/", res);
      const files = [...html.matchAll(/(?:src|href)="([^"]+)"/g)]
        .map((m) => new URL(m[1], `${self.location.origin}/`))
        .filter((u) => u.origin === self.location.origin && shell(u))
        .map((u) => u.pathname);
      await Promise.all(files.map((u) => cache.add(u).catch(() => {})));
    })().catch(() => {}),
  );
});
self.addEventListener("activate", (e) =>
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  ),
);

const shell = (url) =>
  url.origin === self.location.origin &&
  !/^\/(api|mcp)(\/|$)/.test(url.pathname) &&
  (url.pathname === "/" ||
    /^\/(assets\/|icon-|manifest\.webmanifest$)/.test(url.pathname) ||
    !/\.[a-z0-9]+$/i.test(url.pathname));

// まずPCから取り、届かなければ覚えている入れ物を出す
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (!shell(url)) return;
  const nav = req.mode === "navigate";
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          void caches.open(CACHE).then((c) => c.put(nav ? "/" : req, copy));
        }
        if (nav && (res.status === 502 || res.status === 504)) throw new Error("PCに接続できません");
        return res;
      })
      .catch(async () => (await caches.match(nav ? "/" : req)) ?? Response.error()),
  );
});

// 通知の文面は部署名と依頼の種類だけ（実行サービスが決める）
self.addEventListener("push", (e) => {
  let m = { title: "AIDC", body: "対応待ちの依頼があります" };
  try {
    if (e.data) m = { ...m, ...e.data.json() };
  } catch {
    // 読めない通知は決まった文面で出す
  }
  const url = typeof m.url === "string" && m.url.startsWith("/") ? m.url : "/";
  e.waitUntil(self.registration.showNotification(m.title, { body: m.body, tag: m.tag || "aidc", data: { url } }));
});

// 押したら、開いている画面に該当の依頼・部屋を開かせる（なければ開く）
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = e.notification.data?.url || "/";
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((cs) => {
      const c = cs[0];
      if (!c) return self.clients.openWindow(url);
      c.postMessage({ type: "aidc-open", url });
      return c.focus();
    }),
  );
});
