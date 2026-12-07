import { join } from "node:path";
import { ClaudeCodeConnector, ReplayConnector } from "@aidc/agent";
import { type RunningService, startService } from "@aidc/service";
import type { ApiResult } from "@aidc/shared";
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import { isAllowedApiPath, resolveAgentMode, resolveDataDir } from "./paths.ts";

const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
let service: RunningService | undefined;
let quitting = false;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => showWindow());
  app.whenReady().then(boot, (e) => fail(e));
}

async function boot() {
  const inputs = {
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
    userData: app.getPath("userData"),
    env: process.env,
  };
  const mode = resolveAgentMode(inputs);
  const agent =
    mode === "replay"
      ? new ReplayConnector(join(app.getAppPath(), "..", "..", "packages", "agent", "fixtures"))
      : new ClaudeCodeConnector();
  try {
    service = await startService({
      dataDir: resolveDataDir(inputs),
      agent,
      appVersion: app.getVersion(),
      // 再生では一連の流れの記録（fixtures/<名前>/）を使う。実際のAIの出力を記録するときは AIDC_RECORD_DIR を指定する
      replayScenario: mode === "replay" ? (process.env.AIDC_REPLAY_SCENARIO ?? "m2-flow") : undefined,
      recordDir: mode === "claude-code" ? process.env.AIDC_RECORD_DIR : undefined,
    });
  } catch (e) {
    fail(e);
    return;
  }

  // 画面からの操作を実行サービスへ中継する。合言葉（トークン）は画面に渡さない
  ipcMain.handle(
    "aidc:request",
    async (event, req: { method?: unknown; path?: unknown; body?: unknown }): Promise<ApiResult> => {
      if (!isTrustedSender(event.senderFrame?.url)) return { status: 403, body: { error: "許可されていない画面です" } };
      if (!service) return { status: 503, body: { error: "実行サービスが起動していません" } };
      const method = typeof req.method === "string" && METHODS.has(req.method) ? req.method : undefined;
      if (!method || !isAllowedApiPath(req.path)) return { status: 400, body: { error: "不正な要求です" } };
      const res = await fetch(service.connection.baseUrl + req.path, {
        method,
        headers: {
          authorization: `Bearer ${service.connection.token}`,
          ...(req.body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: req.body === undefined ? undefined : JSON.stringify(req.body),
      });
      const text = await res.text();
      let body: unknown = text;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        // JSON でなければ文字列のまま返す
      }
      return { status: res.status, body };
    },
  );

  void relayChanges();
  showWindow();
  app.on("activate", () => showWindow());
}

/** 状態の変化（SSE）を受け、画面に知らせる。合言葉は画面に渡さない。切れたらつなぎ直す */
async function relayChanges() {
  while (service && !quitting) {
    const s = service;
    try {
      const res = await fetch(`${s.connection.baseUrl}/api/events`, {
        headers: { authorization: `Bearer ${s.connection.token}`, accept: "text/event-stream" },
      });
      if (!res.body) throw new Error("知らせを受け取れません");
      const decoder = new TextDecoder();
      let buf = "";
      for await (const chunk of res.body) {
        buf += decoder.decode(chunk as Uint8Array, { stream: true });
        let i = buf.indexOf("\n\n");
        while (i >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          i = buf.indexOf("\n\n");
          const event = /^event: (.*)$/m.exec(block)?.[1];
          const data = /^data: (.*)$/m.exec(block)?.[1];
          if (event !== "change" || !data) continue;
          for (const w of BrowserWindow.getAllWindows()) w.webContents.send("aidc:change", JSON.parse(data));
        }
      }
    } catch {
      // 実行サービスの終了時など。少し待ってつなぎ直す
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

function isTrustedSender(url: string | undefined): boolean {
  if (!url) return false;
  const dev = process.env.VITE_DEV_URL;
  if (dev && url.startsWith(dev)) return true;
  return url.startsWith("file://") && url.includes(`${join("dist", "renderer")}`);
}

function showWindow() {
  const existing = BrowserWindow.getAllWindows()[0];
  if (existing) {
    if (existing.isMinimized()) existing.restore();
    existing.focus();
    return;
  }
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    title: "AIDC",
    backgroundColor: "#f6f5f2",
    show: false,
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  win.once("ready-to-show", () => win.show());
  // 画面の中で別のページへ移らない。外部リンクは既定のブラウザで開く
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });
  const dev = process.env.VITE_DEV_URL;
  if (dev) void win.loadURL(dev);
  else void win.loadFile(join(__dirname, "renderer", "index.html"));
}

function fail(e: unknown) {
  dialog.showErrorBox("AIDCを起動できません", e instanceof Error ? e.message : String(e));
  app.exit(1);
}

// Mac ではウィンドウを閉じてもアプリ（実行サービス）は動き続ける。常駐の作り込みは M3
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", (e) => {
  if (quitting || !service) return;
  e.preventDefault();
  quitting = true;
  const s = service;
  service = undefined;
  void s.close().finally(() => app.quit());
});
