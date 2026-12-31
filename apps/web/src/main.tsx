import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { chooseLayout } from "./phone.ts";
import { RemoteApp } from "./Remote.tsx";
import { TryWindow } from "./TryApp.tsx";
import { webBridge } from "./web-bridge.ts";
import "./styles.css";

// PCでは Electron の preload が window.aidc を用意する。ないときはスマホ・タブレットのブラウザから開いている
// （要件「スマホ・タブレットからの操作」）。画面の構成（PCと同じか、スマホか）は、開いたときの幅で決める
const remote = !window.aidc;
if (remote) {
  window.aidc = webBridge();
  // ホーム画面に追加したWebアプリにし、通知を受けられるようにする
  void navigator.serviceWorker?.register("sw.js", { scope: "./" }).catch(() => {});
}
chooseLayout();

// プレビューのウィンドウ（Q122）の操作の帯。Electron のメインが ?try=<プロジェクト> を付けて開く
const query = new URLSearchParams(location.search);
const tried = remote ? null : query.get("try");

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      {remote ? <RemoteApp /> : tried ? <TryWindow projectId={tried} second={query.has("second")} /> : <App />}
    </StrictMode>,
  );
}
