import type { GithubConnectionView, SettingsValues } from "@aidc/shared";
import { describe, expect, it } from "vitest";
import { scopeState } from "../src/scope.ts";

const values = (caps: string, external: string, packages = "js,python") =>
  ({ "access.capabilities": caps, "access.external": external, "access.packages": packages }) as SettingsValues;
const gh = { registered: true } as GithubConnectionView;

describe("使い方 › AIDC が動ける範囲のいまの状態", () => {
  it("アプリ全体で選んだ操作だけを使えるとする", () => {
    expect(scopeState(values("web,command", "all"), gh)).toMatchObject({
      web: true,
      command: true,
      browser: false,
      github: false,
      services: true,
    });
  });

  it("ライブラリの取得はコマンド実行と合わせて選び、外部への送信を止めると使わない。選んだ言語を示す", () => {
    expect(scopeState(values("command,packages", "all"), gh)).toMatchObject({
      packages: true,
      languages: ["JavaScript", "Python"],
    });
    expect(scopeState(values("packages", "all"), gh).packages).toBe(false);
    expect(scopeState(values("command,packages", "read"), gh).packages).toBe(true);
    expect(scopeState(values("command,packages", "none"), gh).packages).toBe(false);
    expect(scopeState(values("command,packages", "all", "go,rust"), gh).languages).toEqual(["Go", "Rust"]);
  });

  it("GitHub は登録していて、アプリ全体で選んでいるときだけ使える", () => {
    expect(scopeState(values("github", "all")).github).toBe(false);
    expect(scopeState(values("github", "all"), gh).github).toBe(true);
    expect(scopeState(values("github", "read"), gh).github).toBe(true);
  });

  it("外部への送信を止めると、Web・外部サービス・GitHub を止め、コマンドとブラウザでの確認は残す", () => {
    expect(scopeState(values("web,command,browser,github", "none"), gh)).toMatchObject({
      web: false,
      services: false,
      github: false,
      command: true,
      browser: true,
    });
  });
});
