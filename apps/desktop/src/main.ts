import { writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { ClaudeCodeConnector, fakeToolInstaller, ReplayConnector } from "@aidc/agent";
import {
  fakeExpoTool,
  fakeGodot,
  fakeIos,
  fakeIphoneTool,
  fakeUnity,
  GodotChecks,
  settingValue,
  tryPartitions,
  UnityChecks,
} from "@aidc/engine";
import {
  fakeTailscale,
  fixedLatest,
  githubLatest,
  localLatest,
  type RunningService,
  startService,
} from "@aidc/service";
import type { ApiResult, AppCommand, TryWindowAction } from "@aidc/shared";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  powerSaveBlocker,
  protocol,
  shell,
  Tray,
} from "electron";
import { isAllowedApiPath, resolveAgentMode, resolveDataDir } from "./paths.ts";
import { shouldBlockSleep, statusLine, trayBitmap } from "./resident.ts";
import { runInTerminal } from "./restore-cli.ts";
import { cleanPartitions, TryWindow } from "./try-window.ts";
import { fakeInstaller, macInstaller } from "./updater.ts";
import { keychainVault } from "./vault.ts";

const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
let service: RunningService | undefined;
let quitting = false;
let tray: Tray | undefined;
let sleepBlocker: number | undefined;
/** AIDC の画面のウィンドウ（プレビューのウィンドウと区別する） */
let mainWindow: BrowserWindow | undefined;
/** プレビューのウィンドウ（Q122） */
const tryWindow = new TryWindow({
  preload: join(__dirname, "preload.cjs"),
  load: (win, projectId) => loadRenderer(win, { try: projectId }),
  touch: () => service?.engine.ctx.tryouts?.touch(),
  // サーバーが止まったあとに閉じたときは、理由と出力を AIDC の画面に残す
  closed: (projectId) => {
    const t = service?.engine.ctx.tryouts;
    if (t?.session()?.state !== "failed") void t?.end(projectId);
  },
});
/** プレビューの、もう1人の画面のウィンドウ（サーバーが要るアプリだけ。Q122 (13)） */
const secondWindow = new TryWindow({
  preload: join(__dirname, "preload.cjs"),
  load: (win, projectId) => loadRenderer(win, { try: projectId, second: "1" }),
  touch: () => service?.engine.ctx.tryouts?.touch(),
  closed: () => {},
  first: () => tryWindow.window(),
});
/** メニューで選ばれ、画面がまだ受け取っていない操作 */
let pendingCommand: AppCommand | undefined;

// 資料のファイル（PDF・動画・画像）を画面に表示する入口。合言葉は画面に渡さず、メインが実行サービスに中継する
protocol.registerSchemesAsPrivileged([
  {
    scheme: "aidc-file",
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
  },
]);

const pathInputs = () => ({
  isPackaged: app.isPackaged,
  appPath: app.getAppPath(),
  userData: app.getPath("userData"),
  env: process.env,
});

// 試験（AIDC_DATA_DIR を指定した開発用の起動）では Electron の保存先も分け、使っている AIDC の二重起動の防止とぶつからないようにする
if (!app.isPackaged && process.env.AIDC_DATA_DIR) app.setPath("userData", join(process.env.AIDC_DATA_DIR, "electron"));

const restoreAt = process.argv.indexOf("--restore");
if (restoreAt >= 0) {
  // 画面に頼らない復元処理（AIDC --restore）。画面も実行サービスも起動せず、ターミナルで答えて復元する
  app.dock?.hide();
  if (!app.requestSingleInstanceLock()) {
    console.log("AIDC が動いています。メニューバーの「AIDCを終了」で終了してから、もう一度実行してください。");
    app.exit(1);
  } else {
    runInTerminal(process.argv.slice(restoreAt + 1), resolveDataDir(pathInputs()), app.getVersion()).then(
      (code) => app.exit(code),
      (e) => {
        console.error(e);
        app.exit(1);
      },
    );
  }
} else if (!app.requestSingleInstanceLock()) {
  // ターミナルから起動したときは、何も言わずに終わらず、理由とやり方を示す
  if (!app.isPackaged)
    console.log(
      "AIDC がすでに動いているため、起動しませんでした。メニューバーの「AIDCを終了」で終了してから、もう一度実行してください。\n動かしたまま別に開くときは、データの保存先を分けます：AIDC_DATA_DIR=/tmp/aidc-try pnpm start",
    );
  app.quit();
} else {
  app.on("second-instance", () => showWindow());
  app.whenReady().then(boot, (e) => fail(e));
}

async function boot() {
  const inputs = pathInputs();
  const mode = resolveAgentMode(inputs);
  const agent =
    mode === "replay"
      ? new ReplayConnector(
          join(app.getAppPath(), "..", "..", "packages", "agent", "fixtures"),
          // 画面の試験で、再生を途中で待たせる（作業中の状態を見せる）
          process.env.AIDC_REPLAY_HOLD_DIR,
        )
      : new ClaudeCodeConnector();
  const dataDir = resolveDataDir(inputs);
  const fakeLatest = process.env.AIDC_UPDATE_LATEST;
  try {
    service = await startService({
      dataDir,
      agent,
      appVersion: app.getVersion(),
      // 再生では一連の流れの記録（fixtures/<名前>/）を使う。実際のAIの出力を記録するときは AIDC_RECORD_DIR を指定する
      replayScenario: mode === "replay" ? (process.env.AIDC_REPLAY_SCENARIO ?? "m2-flow") : undefined,
      recordDir: mode === "claude-code" ? process.env.AIDC_RECORD_DIR : undefined,
      // 試験と開発では AIDC_SEED=sample で初期データの企画部を作る（ふだんはCEOと相談役だけで始める）
      seed: process.env.AIDC_SEED === "sample" ? "sample" : "empty",
      // 接続の認証情報（GitHub のトークンなど）は、キーチェーンで暗号化して保存する（Q112）
      vault: keychainVault(dataDir),
      // 画面の試験では、iOS シミュレーターを使わずに流れだけをたどる（Q119）
      ...(process.env.AIDC_IOS === "fake" ? { ios: fakeIos() } : {}),
      // 画面の試験では、Expo に送らずに流れだけをたどる（Q122 (8)）
      ...(process.env.AIDC_EXPO === "fake" ? { expo: fakeExpoTool() } : {}),
      // スキル・プラグイン・MCP を入れる・外す代わり（試験のホームフォルダ AIDC_CLAUDE_HOME の中だけに置く。Q139）
      ...(process.env.AIDC_TOOLS === "fake" && process.env.AIDC_CLAUDE_HOME
        ? { toolInstaller: fakeToolInstaller(process.env.AIDC_CLAUDE_HOME) }
        : {}),
      // 画面の試験では、iPhone に入れずに流れだけをたどる（Q122 (9)）
      ...(process.env.AIDC_IPHONE === "fake" ? { iphone: fakeIphoneTool({ needsPrepare: true }) } : {}),
      // この Mac の「アプリケーション」フォルダの Godot を確かめる。画面の試験では、見ずに使える状態の偽物を使う（Q122 (10)）
      godot: process.env.AIDC_GODOT === "fake" ? fakeGodot() : new GodotChecks(),
      // 同じく Unity（Q122 (11)）
      unity: process.env.AIDC_UNITY === "fake" ? fakeUnity() : new UnityChecks(),
      // スマホに配る画面（ウィンドウと同じビルド）。e2e では Tailscale を使わない
      webDir: join(__dirname, "renderer"),
      ...(process.env.AIDC_TAILSCALE === "off" ? { tailscale: false as const } : {}),
      // e2e のスマホ幅の試験では、このPCの aidc-phone.localhost をスマホからの接続先に見立てる
      ...(process.env.AIDC_TAILSCALE === "fake" ? { tailscale: fakeTailscale() } : {}),
      // 新しい版の確かめと更新：インストール版だけが GitHub に確かめ、自分を入れ替えられる。
      // e2e では AIDC_UPDATE_LATEST の版を最新に見立て、入れ替えずに流れだけをたどる。
      // インストール版の更新の試験では、AIDC_UPDATE_FEED（127.0.0.1 だけ）を GitHub の代わりに読む
      latestRelease: fakeLatest
        ? fixedLatest(fakeLatest)
        : process.env.AIDC_UPDATE_FEED
          ? localLatest(process.env.AIDC_UPDATE_FEED)
          : app.isPackaged
            ? githubLatest
            : undefined,
      installer: fakeLatest
        ? fakeInstaller(dataDir, app.getVersion())
        : app.isPackaged && process.platform === "darwin"
          ? macInstaller({
              execPath: process.execPath,
              dataDir,
              appVersion: app.getVersion(),
              osVersion: process.getSystemVersion(),
              args: process.argv.slice(1),
              quit: () => app.quit(),
            })
          : undefined,
    });
  } catch (e) {
    fail(e);
    return;
  }

  // aidc-file://doc/<資料のid>/<版> を、実行サービスの資料のファイルに中継する（動画の範囲指定も渡す）
  protocol.handle("aidc-file", async (req) => {
    const u = new URL(req.url);
    const [, id, version] = u.pathname.split("/");
    if (!service || u.host !== "doc" || !/^[\w-]+$/.test(id ?? "") || !/^\d+$/.test(version ?? ""))
      return new Response(null, { status: 404 });
    const range = req.headers.get("range");
    const res = await fetch(`${service.connection.baseUrl}/api/documents/${id}/versions/${version}/file`, {
      headers: { authorization: `Bearer ${service.connection.token}`, ...(range ? { range } : {}) },
    });
    // PDFの表示（pdf.js）は fetch で読むため、画面のページから読めるようにする
    const headers = new Headers(res.headers);
    headers.set("access-control-allow-origin", "*");
    headers.set("access-control-expose-headers", "content-range, content-length, accept-ranges");
    return new Response(res.body, { status: res.status, headers });
  });

  // 資料室に追加するファイルを選ぶ（PCだけ）
  ipcMain.handle("aidc:pickFile", async (event) => {
    if (!isTrustedSender(event.senderFrame?.url)) return undefined;
    const win = BrowserWindow.fromWebContents(event.sender);
    const r = win
      ? await dialog.showOpenDialog(win, { properties: ["openFile"] })
      : await dialog.showOpenDialog({ properties: ["openFile"] });
    return r.canceled ? undefined : r.filePaths[0];
  });

  // 専用フォルダと、選べる場所を選ぶ。試験では AIDC_PICK_DIR を、選ばずに返す
  ipcMain.handle("aidc:pickFolder", async (event) => {
    if (!isTrustedSender(event.senderFrame?.url)) return undefined;
    if (process.env.AIDC_PICK_DIR) return process.env.AIDC_PICK_DIR;
    const win = BrowserWindow.fromWebContents(event.sender);
    const opts: Electron.OpenDialogOptions = { properties: ["openDirectory", "createDirectory"] };
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    return r.canceled ? undefined : r.filePaths[0];
  });

  // 業務履歴の出力・診断ログを、保存先を選んで保存する。試験では AIDC_SAVE_DIR に、選ばずに保存する
  ipcMain.handle("aidc:saveText", async (event, req: { fileName?: unknown; text?: unknown }) => {
    if (!isTrustedSender(event.senderFrame?.url)) return undefined;
    if (typeof req.fileName !== "string" || typeof req.text !== "string") return undefined;
    const name = basename(req.fileName).replace(/[/\\:]/g, "_");
    let path: string | undefined;
    if (process.env.AIDC_SAVE_DIR) path = join(process.env.AIDC_SAVE_DIR, name);
    else {
      const win = BrowserWindow.fromWebContents(event.sender);
      const opts: Electron.SaveDialogOptions = { defaultPath: join(app.getPath("downloads"), name) };
      const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
      path = r.canceled ? undefined : r.filePath;
    }
    if (!path) return undefined;
    await writeFile(path, req.text, "utf8");
    return path;
  });

  // プレビューのウィンドウ（Q122）。開くのは実行サービスが準備したものだけで、住所は画面から受け取らない
  cleanPartitions(app.getPath("userData"), tryPartitions(service.store.db));
  ipcMain.handle("aidc:tryWindow", async (event, a: TryWindowAction) => {
    if (!isTrustedSender(event.senderFrame?.url) || !a || typeof a !== "object") return undefined;
    if (a.action === "open") {
      const s = service?.engine.ctx.tryouts?.session();
      if (s?.state === "ready" && s.projectId === a.projectId) await tryWindow.open(s);
      return undefined;
    }
    if (secondWindow.owns(event.sender.id)) return secondWindow.act(a);
    if (!tryWindow.owns(event.sender.id)) return undefined;
    if (a.action === "second") {
      const s = service?.engine.ctx.tryouts?.session();
      if (s?.state === "ready" && s.launch.server) await secondWindow.open(s);
      return undefined;
    }
    return tryWindow.act(a);
  });

  // メニューで選ばれた操作を、画面が受け取る（1回だけ）
  ipcMain.handle("aidc:takeCommand", (event) => {
    if (!isTrustedSender(event.senderFrame?.url)) return undefined;
    const c = pendingCommand;
    pendingCommand = undefined;
    return c;
  });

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
  // 常駐の表示とスリープの抑止を、実行管理の動きと設定に合わせる
  let pending = false;
  service.engine.bus.subscribe((e) => {
    if (e.topic === "tryout") for (const w of [tryWindow, secondWindow]) w.sync(service?.engine.ctx.tryouts?.session());
    if (pending) return;
    pending = true;
    setTimeout(() => {
      pending = false;
      updateResidency();
    }, 200);
  });
  setInterval(updateResidency, 30_000).unref();
  updateResidency();
  buildMenu();
  // 画面まで開けたら「動き出した」とみなす（更新の直後なら、元の版に戻さずに済む）
  showWindow().webContents.once("did-finish-load", () => service?.updater?.started());
  app.on("activate", () => showWindow());
}

const isOn = (key: "app.resident" | "power.preventSleep") =>
  service ? settingValue(service.store.db, key) === "1" : false;

const trayIcon = (busy: boolean) => {
  const { buffer, size } = trayBitmap(busy);
  const image = nativeImage.createFromBitmap(buffer, { width: size, height: size, scaleFactor: 2 });
  image.setTemplateImage(true);
  return image;
};

/**
 * メニューバー（Windowsはタスクトレイ）に常駐し、作業中はスリープを抑止する（要件「常駐表示・スリープの抑止」）。
 * どちらも設定で切り替えられる
 */
function updateResidency() {
  if (!service || quitting) return;
  // 終了の途中で Electron がトレイを先に破棄することがある。破棄済みのトレイは使わない
  if (tray?.isDestroyed()) tray = undefined;
  const a = service.engine.activity();
  try {
    if (isOn("app.resident")) {
      tray ??= new Tray(trayIcon(false));
      const line = statusLine(a);
      tray.setImage(trayIcon(a.running > 0));
      tray.setToolTip(`AIDC：${line}`);
      tray.setContextMenu(
        Menu.buildFromTemplate([
          { label: "AIDCを開く", click: () => showWindow() },
          { type: "separator" },
          { label: line, enabled: false },
          { type: "separator" },
          { label: "アップデートを確認…", click: () => command("update") },
          { label: "AIDCを終了（作業を止めます）", click: () => app.quit() },
        ]),
      );
    } else if (tray) {
      tray.destroy();
      tray = undefined;
    }
  } catch {
    // 終了の途中では、作ったばかりのトレイも Electron が先に破棄し、isDestroyed() をすり抜けて
    // 「Tray is destroyed」になることがある（e2e の終了で起きた）。トレイは手放し、次の更新で作り直す
    tray = undefined;
  }
  const block = shouldBlockSleep(a, isOn("power.preventSleep"));
  if (block && sleepBlocker === undefined) sleepBlocker = powerSaveBlocker.start("prevent-app-suspension");
  if (!block && sleepBlocker !== undefined) {
    powerSaveBlocker.stop(sleepBlocker);
    sleepBlocker = undefined;
  }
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

/** メニューで選ばれた操作を、画面に頼む（ウィンドウを閉じていれば開く） */
function command(c: AppCommand) {
  pendingCommand = c;
  showWindow().webContents.send("aidc:command");
}

/** 画面上部のメニュー。「アップデートを確認…」と「ヘルプ › AIDC の使い方」を足し、ほかは Electron の標準の項目を日本語で並べる */
function buildMenu() {
  const check: Electron.MenuItemConstructorOptions = { label: "アップデートを確認…", click: () => command("update") };
  const mac = process.platform === "darwin";
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: "AIDC",
        submenu: [
          { role: "about", label: "AIDC について" },
          check,
          { type: "separator" },
          ...(mac
            ? ([
                { role: "services", label: "サービス" },
                { type: "separator" },
                { role: "hide", label: "AIDC を隠す" },
                { role: "hideOthers", label: "ほかを隠す" },
                { role: "unhide", label: "すべてを表示" },
                { type: "separator" },
              ] satisfies Electron.MenuItemConstructorOptions[])
            : []),
          { role: "quit", label: "AIDC を終了" },
        ],
      },
      {
        label: "編集",
        submenu: [
          { role: "undo", label: "取り消す" },
          { role: "redo", label: "やり直す" },
          { type: "separator" },
          { role: "cut", label: "カット" },
          { role: "copy", label: "コピー" },
          { role: "paste", label: "ペースト" },
          { role: "selectAll", label: "すべてを選択" },
        ],
      },
      {
        label: "表示",
        submenu: [
          { role: "reload", label: "再読み込み" },
          { role: "toggleDevTools", label: "開発者ツール" },
          { type: "separator" },
          { role: "resetZoom", label: "実際のサイズ" },
          { role: "zoomIn", label: "拡大" },
          { role: "zoomOut", label: "縮小" },
          { type: "separator" },
          { role: "togglefullscreen", label: "フルスクリーン" },
        ],
      },
      {
        label: "ウィンドウ",
        role: "windowMenu",
        submenu: [
          { role: "minimize", label: "しまう" },
          { role: "zoom", label: "拡大／縮小" },
          { role: "close", label: "閉じる" },
        ],
      },
      {
        label: "ヘルプ",
        role: "help",
        submenu: [{ label: "AIDC の使い方", click: () => command("guide") }],
      },
    ]),
  );
}

function showWindow(): BrowserWindow {
  // 常駐中にウィンドウを閉じたときは Dock から隠しているので、開くときに戻す
  void app.dock?.show();
  const existing = mainWindow;
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.focus();
    return existing;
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
  mainWindow = win;
  win.on("closed", () => {
    if (mainWindow === win) mainWindow = undefined;
  });
  win.once("ready-to-show", () => win.show());
  // 画面の中で別のページへ移らない。外部リンクは既定のブラウザで開く
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });
  void loadRenderer(win);
  return win;
}

/** AIDC の画面を読み込む。query で、プレビューのウィンドウの操作の帯などを選ぶ */
function loadRenderer(win: BrowserWindow, query: Record<string, string> = {}): Promise<void> {
  const dev = process.env.VITE_DEV_URL;
  if (!dev) return win.loadFile(join(__dirname, "renderer", "index.html"), { query });
  const url = new URL(dev);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  return win.loadURL(url.href);
}

function fail(e: unknown) {
  dialog.showErrorBox("AIDCを起動できません", e instanceof Error ? e.message : String(e));
  app.exit(1);
}

// 常駐する設定なら、ウィンドウを閉じても実行サービスは作業を続ける（メニューバーから開き直す）。
// 常駐しない設定なら終了する。作業は次の起動で続きから進む
app.on("window-all-closed", () => {
  if (service && isOn("app.resident")) {
    updateResidency();
    app.dock?.hide();
    return;
  }
  app.quit();
});

// before-quit を経ない終了（app.exit や終了のシグナル）でも、残ったタイマーがトレイを触らないようにする
app.on("will-quit", () => {
  quitting = true;
});

app.on("before-quit", (e) => {
  if (quitting || !service) return;
  e.preventDefault();
  quitting = true;
  secondWindow.dispose();
  tryWindow.dispose();
  if (sleepBlocker !== undefined) powerSaveBlocker.stop(sleepBlocker);
  tray?.destroy();
  const s = service;
  service = undefined;
  void s.close().finally(() => app.quit());
});
