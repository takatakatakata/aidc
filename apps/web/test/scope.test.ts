import type { GithubConnectionView, SettingsValues } from "@aidc/shared";
import { describe, expect, it } from "vitest";
import { scopeState } from "../src/scope.ts";

const values = (caps: string, external: string, fence = "wide") =>
  ({ "access.capabilities": caps, "access.external": external, "access.fence": fence }) as SettingsValues;
const gh = { registered: true } as GithubConnectionView;

describe("使い方 › AIDC が動ける範囲のいまの状態", () => {
  it("アプリ全体で選んだ操作だけを使えるとする", () => {
    expect(scopeState(values("web,command", "all"), gh)).toMatchObject({
      web: true,
      command: true,
      browser: false,
      github: false,
    });
  });

  it("手元のサーバーと iOS での確認は、Bash と合わせて使い、サーバーはサンドボックス「広い」の既定でだけ使える（v0.108）", () => {
    expect(scopeState(values("command,ios", "all"), gh)).toMatchObject({ servers: true, ios: true, open: true });
    expect(scopeState(values("ios", "all"), gh)).toMatchObject({ servers: false, ios: false });
    expect(scopeState(values("command,ios", "all", "standard"), gh)).toMatchObject({
      servers: false,
      ios: true,
      open: false,
    });
    // 外部への送信を止めても、iOS での確認と手元のサーバーは使える。コマンドの外への通信は止める
    expect(scopeState(values("command,ios", "none"), gh)).toMatchObject({ servers: true, ios: true, net: false });
    expect(scopeState(values("command", "read"), gh)).toMatchObject({ net: true, open: false });
  });

  it("GitHub は登録していて、アプリ全体で選んでいるときだけ使える", () => {
    expect(scopeState(values("github", "all")).github).toBe(false);
    expect(scopeState(values("github", "all"), gh).github).toBe(true);
    expect(scopeState(values("github", "read"), gh).github).toBe(true);
  });

  it("外部への送信を止めると、Web・GitHub を止め、コマンドとブラウザでの確認は残す", () => {
    expect(scopeState(values("web,command,browser,github", "none"), gh)).toMatchObject({
      web: false,
      github: false,
      command: true,
      browser: true,
    });
  });
});
