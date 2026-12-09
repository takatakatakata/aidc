import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ReplayConnector } from "@aidc/agent";
import { Engine } from "@aidc/engine";
import type { SetupResponse, UpdateInfo } from "@aidc/shared";
import { openStore } from "@aidc/store";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../src/index.ts";

// 初回の案内（M10⑤・要件定義書 Q011）：新しい会社では開き、閉じたら終えたことにする。部署がある会社には出さない

const fixtures = fileURLToPath(new URL("../../agent/fixtures", import.meta.url));

function setup(seed: "empty" | "sample") {
  const dir = mkdtempSync(join(tmpdir(), "aidc-setup-"));
  const store = openStore(":memory:");
  const agent = new ReplayConnector(fixtures);
  const engine = new Engine({ seed, store, agent, dataDir: dir, manual: true });
  const update: UpdateInfo = { current: "0.1.0", latest: "0.2.0", url: "https://example.invalid", checkedAt: "" };
  const app = createApp({
    store,
    agent,
    engine,
    appVersion: "x",
    token: "secret",
    allowedHosts: () => ["127.0.0.1:1"],
    update: { current: () => update },
  });
  const pc = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(`http://127.0.0.1:1${path}`, {
      method,
      headers: { host: "127.0.0.1:1", authorization: "Bearer secret", "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return (await res.json()) as SetupResponse;
  };
  return { pc, dir, done: () => rmSync(dir, { recursive: true, force: true }) };
}

describe("初回の案内", () => {
  const empty = setup("empty");
  const sample = setup("sample");
  afterAll(() => {
    empty.done();
    sample.done();
  });

  it("新しい会社では開き、Claude Code の状態とデータ領域を返す。閉じたら次からは開かない", async () => {
    const first = await empty.pc("GET", "/api/setup");
    expect(first.done).toBe(false);
    expect(first.agent.mode).toBe("replay");
    expect(first.dataDir).toBe(empty.dir);
    await empty.pc("POST", "/api/setup/done");
    expect((await empty.pc("GET", "/api/setup")).done).toBe(true);
  });

  it("部署がすでにある会社（更新した利用者）には開かない", async () => {
    expect((await sample.pc("GET", "/api/setup")).done).toBe(true);
  });

  it("新しい版のお知らせは、閉じた版を次の新しい版が出るまで示さない", async () => {
    const get = async () =>
      ((await sample.pc("GET", "/api/update")) as unknown as { update: UpdateInfo | null }).update;
    expect((await get())?.latest).toBe("0.2.0");
    await sample.pc("POST", "/api/update/dismiss", { version: "0.2.0" });
    expect(await get()).toBeNull();
  });
});
