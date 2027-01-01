import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

// 試験用に時間を短くする指定があっても、公開用の組み立てには効かないことを確かめる
test("公開用の組み立てでは、時間は本来の値で、記録は切ってある", () => {
  execFileSync("npm", ["run", "build"], {
    env: {
      ...process.env, NODE_ENV: "production", ROOM_IDLE_MS: "1", HEARTBEAT_MS: "1", SILENCE_TIMEOUT_MS: "1",
      CREATE_WINDOW_MS: "1",
    },
    stdio: "pipe",
  });
  const text = readFileSync(".cloudflare/output/v1/workers/default/worker.config.json", "utf8");
  const config = JSON.parse(text);
  const values = Object.fromEntries(
    ["ROOM_IDLE_MS", "HEARTBEAT_MS", "SILENCE_TIMEOUT_MS", "CREATE_WINDOW_MS"].map((name) => [name, config.env[name].value]),
  );
  expect(values).toEqual({
    ROOM_IDLE_MS: "600000", HEARTBEAT_MS: "10000", SILENCE_TIMEOUT_MS: "25000", CREATE_WINDOW_MS: "600000",
  });
  expect(config.observability.enabled).toBe(false);
  expect(config.observability.logs.invocationLogs).toBe(false);
  expect(config.logpush).toBe(false);
}, 60_000);
