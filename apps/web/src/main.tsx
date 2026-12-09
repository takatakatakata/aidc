import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { PhoneApp } from "./PhoneApp.tsx";
import { webBridge } from "./web-bridge.ts";
import "./styles.css";

// PCでは Electron の preload が window.aidc を用意する。ないときはスマホのブラウザから開いている（要件「スマホからの操作」）
const phone = !window.aidc;
if (phone) {
  window.aidc = webBridge();
  document.documentElement.classList.add("phone");
  // ホーム画面に追加したWebアプリにし、通知を受けられるようにする
  void navigator.serviceWorker?.register("sw.js", { scope: "./" }).catch(() => {});
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(<StrictMode>{phone ? <PhoneApp /> : <App />}</StrictMode>);
}
