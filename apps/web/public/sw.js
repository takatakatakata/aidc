// AIDC のスマホの画面の Service Worker（要件「スマホからの操作」）。
// ホーム画面に追加したWebアプリにするために置く。通知（プッシュ）を受けて出す。
// 画面や業務の内容は覚えない（PCに接続できないときは、画面がその旨を出す）。
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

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
