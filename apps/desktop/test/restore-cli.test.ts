import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ReplayConnector } from "@aidc/agent";
import { startService } from "@aidc/service";
import { DB_FILE, listBackups, openStore } from "@aidc/store";
import { afterEach, describe, expect, it } from "vitest";
import { restoreCli } from "../src/restore-cli.ts";

const fixtures = fileURLToPath(new URL("../../../packages/agent/fixtures", import.meta.url));
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** プロジェクト「前」を作ってバックアップし、そのあと「後」を作ったデータ領域 */
async function prepare() {
  const dir = mkdtempSync(join(tmpdir(), "aidc-restore-cli-"));
  dirs.push(dir);
  const svc = await startService({
    dataDir: dir,
    agent: new ReplayConnector(fixtures),
    appVersion: "1.0.0",
    seed: "sample",
    backupCheckMs: 0,
  });
  const call = (body: unknown) =>
    fetch(`${svc.connection.baseUrl}/api/projects`, {
      method: "POST",
      headers: { authorization: `Bearer ${svc.connection.token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  await call({ title: "前", body: "内容", goal: "目標" });
  await svc.data.backup("manual");
  await call({ title: "後", body: "内容", goal: "目標" });
  await svc.close();
  return dir;
}

const titles = (dir: string) => {
  const s = openStore(join(dir, DB_FILE));
  try {
    return (s.db.prepare("SELECT title FROM projects ORDER BY title").all() as { title: string }[]).map((r) => r.title);
  } finally {
    s.close();
  }
};

const scripted = (answers: string[]) => {
  const out: string[] = [];
  return {
    out,
    io: {
      print: (l: string) => {
        out.push(l);
      },
      ask: async (q: string) => {
        out.push(q);
        return answers.shift() ?? "";
      },
    },
  };
};

describe("画面に頼らない復元処理", () => {
  it("一覧から選び、確認してから置き換え、結果とつなぎ直しが要るものを示す", async () => {
    const dir = await prepare();
    const { io, out } = scripted(["1", "はい"]);
    expect(await restoreCli([], io, { dataDir: dir, appVersion: "1.0.0", serviceRunning: () => false })).toBe(0);
    expect(titles(dir)).toEqual(["前"]);
    const text = out.join("\n");
    expect(text).toMatch(/1\. .*手動/);
    expect(text).toMatch(/から復元しました/);
    expect(text).toMatch(/つなぎ直しが要るもの/);
    // 置き換える前の状態は「復元の直前」として残る
    expect(
      listBackups(dir)
        .map((b) => b.reason)
        .sort(),
    ).toEqual(["manual", "restore"]);
  });

  it("確認で「はい」と答えなければ置き換えない", async () => {
    const dir = await prepare();
    const { io, out } = scripted(["1", "いいえ"]);
    expect(await restoreCli([], io, { dataDir: dir, appVersion: "1.0.0", serviceRunning: () => false })).toBe(1);
    expect(titles(dir)).toEqual(["前", "後"]);
    expect(out.at(-1)).toBe("復元を中止しました。");
  });

  it("AIDC が動いている間は置き換えない", async () => {
    const dir = await prepare();
    const { io, out } = scripted(["1", "はい"]);
    expect(await restoreCli([], io, { dataDir: dir, appVersion: "1.0.0", serviceRunning: () => true })).toBe(1);
    expect(out.at(-1)).toMatch(/AIDC が動いています/);
    expect(titles(dir)).toEqual(["前", "後"]);
  });

  it("--id と --yes で、確認なしに決めたものを復元できる", async () => {
    const dir = await prepare();
    const [b] = listBackups(dir);
    const { io } = scripted([]);
    expect(
      await restoreCli(["--id", b?.id ?? "", "--yes"], io, {
        dataDir: dir,
        appVersion: "1.0.0",
        serviceRunning: () => false,
      }),
    ).toBe(0);
    expect(titles(dir)).toEqual(["前"]);
  });
});
