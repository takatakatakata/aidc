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
  e.waitUntil(self.registration.showNotification(m.title, { body: m.body, tag: m.tag || "aidc", data: { url: "/" } }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((cs) => (cs[0] ? cs[0].focus() : self.clients.openWindow("/"))),
  );
});
