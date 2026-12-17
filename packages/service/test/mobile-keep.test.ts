import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ReplayConnector } from "@aidc/agent";
import type { MobileStatus } from "@aidc/shared";
import { afterEach, describe, expect, it } from "vitest";
import { startService, type Tailscale } from "../src/index.ts";

// Tailscale のアプリが再起動して中継の設定が消えたとき、起動中の AIDC が設定し直すこと
const fixtures = fileURLToPath(new URL("../../agent/fixtures", import.meta.url));
const agent = new ReplayConnector(fixtures);
const HOST = "pc.tail1234.ts.net";

const dirs: string[] = [];
const svcs: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const s of svcs.splice(0)) await s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** 中継先（443 の「/」）だけを持つ Tailscale の代わり */
function fakeTs(initial?: string) {
  const state = { proxy: initial, serves: 0 };
  const status = async (port: number): Promise<MobileStatus> => {
    const served = state.proxy === `http://127.0.0.1:${port}`;
    return {
      tailscale: "running",
      host: HOST,
      https: true,
      served,
      url: `https://${HOST}/`,
      ...(state.proxy && !served ? { otherProxy: state.proxy } : {}),
    };
  };
  const ts: Tailscale = {
    status,
    async serve(port, ownedBefore) {
      const s = await status(port);
      if (s.served) return s;
      if (s.otherProxy && !ownedBefore) return { ...s, problem: "ほかの用途" };
      state.serves++;
      state.proxy = `http://127.0.0.1:${port}`;
      return status(port);
    },
    async unserve(port) {
      state.proxy = undefined;
      return status(port);
    },
    tryRelay: { open: () => Promise.reject(new Error("使わない")) },
    tryOrigins: () => [],
  };
  return { ts, state };
}

async function start(ts: Tailscale, registered: boolean) {
  const dir = mkdtempSync(join(tmpdir(), "aidc-svc-mobile-"));
  dirs.push(dir);
  if (registered) writeFileSync(join(dir, "mobile-serve.json"), JSON.stringify({ port: 1, host: HOST }));
  const svc = await startService({
    dataDir: dir,
    agent,
    appVersion: "9.9.9",
    seed: "sample",
    backupCheckMs: 0,
    tailscale: ts,
    mobileCheckMs: 20,
  });
  svcs.push(svc);
  return svc;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 100 && !ok(); i++) await wait(10);
};

describe("Tailscale の中継の保ち直し", () => {
  it("スマホを登録していれば、消えた中継を設定し直す", async () => {
    const { ts, state } = fakeTs();
    const svc = await start(ts, true);
    await until(() => state.serves === 1);
    expect(state.proxy).toBe(svc.connection.baseUrl);
    // Tailscale の再起動で設定が消える
    state.proxy = undefined;
    await until(() => state.serves === 2);
    expect(state.proxy).toBe(svc.connection.baseUrl);
  });

  it("スマホを登録していなければ、中継を設定しない", async () => {
    const { ts, state } = fakeTs();
    await start(ts, false);
    await wait(100);
    expect(state.serves).toBe(0);
    expect(state.proxy).toBeUndefined();
  });

  it("起動した後にほかの用途が 443 を使っていれば、上書きしない", async () => {
    const { ts, state } = fakeTs();
    await start(ts, true);
    await until(() => state.serves === 1);
    state.proxy = "http://127.0.0.1:9";
    await wait(100);
    expect(state.serves).toBe(1);
    expect(state.proxy).toBe("http://127.0.0.1:9");
  });
});
