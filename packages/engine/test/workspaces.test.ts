import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { commitMemberChanges, snapshotMain } from "../src/workspaces.ts";

// 専用フォルダで作業するメンバーの変更だけを commit する（CEOの決定。判断記録「作業場所を分けるときの commit」）

const TEST_ID = {
  GIT_AUTHOR_NAME: "試験",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "試験",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...TEST_ID } }).trim();
const REN = { name: "佐藤 蓮", email: "ren@aidc.invalid" };
const STEP = { seq: 2, title: "保存" };

function repo() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aidc-ws-")));
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "app.js"), "export const app = 1;\n");
  writeFileSync(join(dir, "old.js"), "old\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "最初");
  return dir;
}

describe("専用フォルダで作業したメンバーの commit", () => {
  it("実行の前後で変わったファイルだけを社員の名前で commit し、利用者の変更は残す", () => {
    const dir = repo();
    // 利用者の作業途中の変更（新しいファイルと、git add した変更）
    writeFileSync(join(dir, "memo.md"), "メモ\n");
    writeFileSync(join(dir, "app.js"), "export const app = 2;\n");
    git(dir, "add", "app.js");
    snapshotMain(dir, "task1");
    // 再起動で同じ依頼をやり直しても、最初に控えたものを使う
    writeFileSync(join(dir, "store.js"), "export const store = {};\n");
    snapshotMain(dir, "task1");
    rmSync(join(dir, "old.js"));
    const r = commitMemberChanges(dir, "task1", STEP, REN);
    expect(r).toEqual({ committed: ["old.js", "store.js"].sort(), skipped: [] });
    expect(git(dir, "log", "-1", "--format=%an <%ae> %s")).toBe("佐藤 蓮 <ren@aidc.invalid> ステップ2「保存」の変更");
    expect(git(dir, "show", "--name-status", "--format=", "HEAD").split("\n").sort()).toEqual([
      "A\tstore.js",
      "D\told.js",
    ]);
    // 利用者の変更（git add したものも）はそのまま残り、.aidc/ は変更の一覧に出ない
    expect(git(dir, "status", "--porcelain").split("\n").sort()).toEqual(["?? memo.md", "M  app.js"]);
  });

  it("利用者が変えていたファイルを社員も変えたら、分けられないため commit せずに知らせる", () => {
    const dir = repo();
    writeFileSync(join(dir, "app.js"), "export const app = 2;\n");
    snapshotMain(dir, "task1");
    writeFileSync(join(dir, "app.js"), "export const app = 3;\n");
    writeFileSync(join(dir, "store.js"), "export const store = {};\n");
    const r = commitMemberChanges(dir, "task1", STEP, REN);
    expect(r).toEqual({ committed: ["store.js"], skipped: ["app.js"] });
    expect(git(dir, "status", "--porcelain")).toBe("M app.js");
  });

  it("git のリポジトリでなければ何もしない", () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "aidc-ws-")));
    snapshotMain(dir, "task1");
    writeFileSync(join(dir, "a.md"), "a\n");
    expect(commitMemberChanges(dir, "task1", STEP, REN)).toEqual({ committed: [], skipped: [] });
  });
});
