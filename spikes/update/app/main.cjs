// 自分で入れ替える更新の試作。試験用アプリ（AIDCUpdateTest）だけで動かす。
// userData/plan.json（{url, sha256, version}）があれば、.dmg を取り込み、照合値・署名・版を確かめ、
// 終了してから自分を入れ替えて開き直す（swap.sh）。新しい版が動き出さなければ元の版に戻す
const { app } = require("electron");
const { createHash } = require("node:crypto");
const { execFileSync, spawn } = require("node:child_process");
const fs = require("node:fs");
const { join, resolve } = require("node:path");

const data = app.getPath("userData");
fs.mkdirSync(data, { recursive: true });
const log = (kind, detail) =>
  fs.appendFileSync(
    join(data, "log.jsonl"),
    `${JSON.stringify({ at: new Date().toISOString(), v: app.getVersion(), pid: process.pid, kind, detail })}\n`,
  );
const run = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const bundle = resolve(process.execPath, "..", "..", "..");

async function update(plan) {
  const work = join(data, "update");
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  const body = Buffer.from(await (await fetch(plan.url)).arrayBuffer());
  const sha = createHash("sha256").update(body).digest("hex");
  if (sha !== plan.sha256) throw new Error(`照合値が違う ${sha}`);
  const dmg = join(work, "new.dmg");
  fs.writeFileSync(dmg, body);
  const mnt = join(work, "mnt");
  fs.mkdirSync(mnt);
  run("/usr/bin/hdiutil", ["attach", "-nobrowse", "-readonly", "-mountpoint", mnt, dmg]);
  const staged = join(work, "new.app");
  try {
    run("/usr/bin/ditto", [join(mnt, "AIDCUpdateTest.app"), staged]);
  } finally {
    run("/usr/bin/hdiutil", ["detach", mnt, "-quiet"]);
  }
  run("/usr/bin/codesign", ["--verify", "--deep", "--strict", staged]);
  const info = (k) => run("/usr/bin/plutil", ["-extract", k, "raw", join(staged, "Contents", "Info.plist")]).trim();
  if (info("CFBundleIdentifier") !== "io.github.takatakatakata.aidc-update-test") throw new Error("別のアプリ");
  if (info("CFBundleShortVersionString") !== plan.version) throw new Error("版が違う");
  fs.rmSync(join(data, "started"), { force: true });
  const helper = join(work, "swap.sh");
  fs.copyFileSync(join(__dirname, "swap.sh"), helper);
  log("staged", { xattr: run("/usr/bin/xattr", [staged]).trim() });
  spawn("/bin/sh", [helper, String(process.pid), bundle, staged, data, plan.version], {
    detached: true,
    stdio: "ignore",
  }).unref();
  app.quit();
}

app.whenReady().then(async () => {
  app.dock?.hide();
  log("start", { bundle });
  if (app.getVersion() === "0.0.3") return app.exit(1); // 動き出さない版に見立てる
  fs.writeFileSync(join(data, "started"), app.getVersion());
  const p = join(data, "plan.json");
  if (!fs.existsSync(p)) return;
  const plan = JSON.parse(fs.readFileSync(p, "utf8"));
  fs.rmSync(p);
  try {
    await update(plan);
  } catch (e) {
    log("error", String(e));
  }
});
app.on("window-all-closed", () => {});
