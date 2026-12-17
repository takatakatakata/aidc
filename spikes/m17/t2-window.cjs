// M17 段階A の技術検証2：分けた窓（AIDC とのやりとりの口を持たない）で、アプリから外に通信できず、AIDC の操作に触れないか。
// 使い方：apps/desktop の electron で動かす（pnpm --filter @aidc/desktop exec electron ../../spikes/m17/t2-window.cjs [0]）。0 は守りなしの比べる相手
const { app, BaseWindow, BrowserWindow, WebContentsView, session } = require("electron");
const { createServer } = require("node:http");
const { createSocket } = require("node:dgram");
const { networkInterfaces, tmpdir } = require("node:os");
const { mkdtempSync, writeFileSync, mkdirSync } = require("node:fs");
const { join } = require("node:path");
const guard = process.argv.at(-1) !== "0";
app.setPath("userData", mkdtempSync(join(tmpdir(), "aidc-m17-win-")));
const listen = (s, host) => new Promise((ok) => s.listen(0, host, () => ok(s.address().port)));

app.whenReady().then(async () => {
  const lan = Object.values(networkInterfaces())
    .flat()
    .find((i) => i.family === "IPv4" && !i.internal)?.address;
  const hits = [];
  // 外の相手に見立てたサーバー（この Mac の LAN の住所と 127.0.0.1 の別のポート）
  const other = createServer((q, r) => {
    hits.push(
      `http ${q.headers.host === undefined ? "" : q.headers.host.split(":")[0] === "127.0.0.1" ? "loopback" : "lan"} ${q.url}`,
    );
    r.setHeader("access-control-allow-origin", "*");
    r.end("ok");
  });
  other.on("upgrade", (q, s) => {
    hits.push(`ws ${q.url}`);
    s.destroy();
  });
  const op = await listen(other, "0.0.0.0");
  const udp = createSocket("udp4");
  udp.on("message", (_m, i) => hits.push(`udp ${i.address === lan || i.address === "127.0.0.1" ? "self" : i.address}`));
  await new Promise((ok) => udp.bind(0, "0.0.0.0", ok));
  const up = udp.address().port;
  const page = `<!doctype html><title>AIDC</title><link rel="dns-prefetch" href="//aidc-dns-prefetch.example.com"><link rel="preconnect" href="http://${lan}:${op}"><body><button id=b>0</button><script>
const L="http://${lan}:${op}",S="http://127.0.0.1:${op}";const R={};
const t=(p,ms=2500)=>Promise.race([p,new Promise((_,n)=>setTimeout(()=>n(new Error("timeout")),ms))]).then(v=>String(v).slice(0,80),e=>"NG:"+(e&&e.message||e&&e.type||e));
(async()=>{
R.self=await t(fetch("/data.json").then(r=>r.text()));
R.storage=(localStorage.n=(+localStorage.n||0)+1);
R.fetchLan=await t(fetch(L+"/fetch").then(r=>r.text()));
R.fetchLoop=await t(fetch(S+"/fetch").then(r=>r.text()));
R.img=await t(new Promise((o,n)=>{const i=new Image;i.onload=()=>o("ok");i.onerror=()=>n("error");i.src=L+"/img"}));
R.ws=await t(new Promise((o,n)=>{const w=new WebSocket("ws://${lan}:${op}/ws");w.onopen=()=>o("open");w.onerror=()=>n("error")}));
R.beacon=navigator.sendBeacon(L+"/beacon","x");
R.form=(()=>{const f=document.createElement("iframe");f.name="f";document.body.append(f);const m=document.createElement("form");m.method="POST";m.action=L+"/form";m.target="f";document.body.append(m);m.submit();return "sent"})();
R.frame=(()=>{const f=document.createElement("iframe");f.src=L+"/frame";document.body.append(f);return "set"})();
R.file=await t(fetch("file:///etc/hosts").then(r=>r.text()));
R.aidcFile=await t(fetch("aidc-file://x/y").then(r=>r.text()));
R.worker=await t(new Promise((o,n)=>{const w=new Worker(URL.createObjectURL(new Blob(["fetch('"+L+"/worker').then(()=>postMessage('ok'),e=>postMessage('NG '+e.message))"])));w.onmessage=e=>o(e.data);w.onerror=()=>n("error")}));
R.sw=await t(navigator.serviceWorker.register("/sw.js").then(()=>"registered"));
const pc=new RTCPeerConnection({iceServers:[{urls:"stun:${lan}:${up}"}]});pc.createDataChannel("x");const ic=[];pc.onicecandidate=e=>e.candidate&&ic.push(e.candidate.candidate);
await pc.setLocalDescription(await pc.createOffer());await new Promise(r=>setTimeout(r,2000));R.ice=ic.length;
R.bridge=typeof window.aidc+" "+typeof window.require+" "+typeof window.process;
R.popup=(()=>{const w=window.open(L+"/popup");return w?"opened":"null"})();
if(${guard}){R.mic=await t(navigator.mediaDevices.getUserMedia({audio:true}).then(()=>"ok"));
R.geo=await t(new Promise((o,n)=>navigator.geolocation.getCurrentPosition(()=>o("ok"),n)));
R.notify=await t(Notification.requestPermission());
R.clip=await t(navigator.clipboard.readText().then(()=>"ok"));}
const a=document.createElement("a");a.href="/data.json";a.download="x.json";document.body.append(a);a.click();
window.R=R;document.title="done";
await new Promise(r=>setTimeout(r,300));location.href=L+"/navigate";
})();
onbeforeunload=e=>{e.preventDefault();e.returnValue="x"}</script>`;
  const site = createServer((q, r) => {
    if (q.url === "/data.json") return r.end("data");
    if (q.url === "/sw.js")
      return r
        .writeHead(200, { "content-type": "text/javascript" })
        .end(`fetch("http://${lan}:${op}/sw").catch(()=>{})`);
    r.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page);
  });
  const port = await listen(site, "127.0.0.1");
  const origin = `http://127.0.0.1:${port}`;
  const ses = session.fromPartition("persist:try-x");
  const denied = [];
  let downloads = 0;
  if (guard) {
    await ses.setProxy({
      mode: "fixed_servers",
      proxyRules: "http://127.0.0.1:9",
      proxyBypassRules: `<-loopback>;127.0.0.1:${port}`,
    });
    ses.webRequest.onBeforeRequest((d, cb) => {
      const ok = d.url.startsWith(`${origin}/`) || d.url.startsWith("data:") || d.url.startsWith("blob:");
      if (!ok) denied.push(`${d.resourceType} ${d.url}`.slice(0, 90));
      cb({ cancel: !ok });
    });
    ses.setPermissionRequestHandler((_w, _p, cb) => cb(false));
    ses.setPermissionCheckHandler(() => false);
    ses.setDevicePermissionHandler(() => false);
  }
  ses.on("will-download", (e) => {
    downloads++;
    if (guard) e.preventDefault();
  });
  const win = new BrowserWindow({
    width: 420,
    height: 900,
    show: false,
    paintWhenInitiallyHidden: true,
    webPreferences: { sandbox: true },
  });
  const view = new WebContentsView({
    webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  win.contentView.addChildView(view);
  view.setBounds({ x: 10, y: 48, width: 393, height: 852 });
  const wc = view.webContents;
  let nav = 0;
  if (guard) {
    wc.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    wc.on("will-frame-navigate", (e) => {
      if (!e.url.startsWith(`${origin}/`)) {
        nav++;
        e.preventDefault();
      }
    });
    wc.on("will-prevent-unload", (e) => e.preventDefault());
  }
  await wc.loadURL(origin);
  for (let i = 0; i < 80 && wc.getTitle() !== "done"; i++) await new Promise((r) => setTimeout(r, 300));
  const R = await wc.executeJavaScript("window.R").catch((e) => String(e));
  await new Promise((r) => setTimeout(r, 2000));
  // 大きさと写し
  const vp = await wc.executeJavaScript("[innerWidth,innerHeight,devicePixelRatio]").catch(String);
  view.setBounds({ x: 10, y: 48, width: Math.round(393 * 0.8), height: Math.round(852 * 0.8) });
  wc.setZoomFactor(0.8);
  await new Promise((r) => setTimeout(r, 300));
  const vp2 = await wc.executeJavaScript("[innerWidth,innerHeight]").catch(String);
  win.showInactive();
  await new Promise((r) => setTimeout(r, 800));
  const shot = await wc.capturePage().then((i) => i.getSize(), String);
  console.log(
    JSON.stringify(
      {
        guard,
        R,
        hits: [...new Set(hits)],
        denied: [...new Set(denied)],
        nav,
        downloads,
        url: wc.getURL().replace(String(port), "P").replace(lan, "LAN"),
        windows: BrowserWindow.getAllWindows().length,
        vp,
        vp2,
        shot,
      },
      null,
      1,
    ).replaceAll(lan, "LAN"),
  );
  app.exit(0);
});
