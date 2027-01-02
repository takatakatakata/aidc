import type { SettingsValues } from "@aidc/shared";
import { describe, expect, it } from "vitest";
import { scopeState } from "../src/scope.ts";

const values = (caps: string, external: string, fence = "wide") =>
  ({ "access.capabilities": caps, "access.external": external, "access.fence": fence }) as SettingsValues;

describe("使い方 › AIDC が動ける範囲のいまの状態", () => {
  it("アプリ全体で選んだ操作だけを使えるとする", () => {
    expect(scopeState(values("web,command", "all"))).toMatchObject({
      web: true,
      command: true,
      browser: false,
    });
  });

  it("手元のサーバーは、Bash と合わせて、サンドボックス「標準」の既定でだけ使える（v0.108）", () => {
    expect(scopeState(values("command", "all"))).toMatchObject({ servers: true, open: true });
    expect(scopeState(values("browser", "all"))).toMatchObject({ servers: false });
    expect(scopeState(values("command", "all", "standard"))).toMatchObject({ servers: false, open: false });
    // 外部への送信を止めても、手元のサーバーは使える。コマンドの外への通信は止める
    expect(scopeState(values("command", "none"))).toMatchObject({ servers: true, net: false });
    expect(scopeState(values("command", "read"))).toMatchObject({ net: true, open: false });
  });

  it("サンドボックスの外で動かすコマンドは、Bash があり、外部送信の制限が「権限に従う」のときだけ使える（Q136）", () => {
    expect(scopeState(values("command", "all")).outside).toBe(true);
    expect(scopeState(values("web", "all")).outside).toBe(false);
    expect(scopeState(values("command", "read")).outside).toBe(false);
  });

  it("外部への送信を止めると、Web と外で動かすコマンドを止め、コマンドとブラウザでの確認は残す", () => {
    expect(scopeState(values("web,command,browser", "none"))).toMatchObject({
      web: false,
      outside: false,
      command: true,
      browser: true,
    });
  });
});
