import { randomUUID } from "node:crypto";
import { cpSync, lstatSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { claudeHome } from "./claude-tools.ts";
import { ToolInstallError } from "./tool-installer.ts";

// 社員が作ったスキルの置き場（要件 Q139、技術検証 M28 t6）。CEO が自分で入れたスキルと同じ ~/.claude/skills に置くので、
// 普段の Claude Code でも同じ名前で使え、AIDC がなくなっても残る。スキルには標準の導入コマンドがないため、フォルダを写す

const root = (home: string) => join(home, ".claude", "skills");
export const skillPlace = (name: string, home = claudeHome()) => join(root(home), name);

/** フォルダか、外を指すリンクがあるか（切れたリンクも、あるものとして数える） */
const taken = (p: string) => {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
};

/**
 * from の中身を ~/.claude/skills/<name> に置く。隣に写し終えてから名前を変えるので、途中の状態は読まれない。
 * 同じ名前のものがあれば、replace のときだけ入れ替える
 */
export function placeSkill(name: string, from: string, o: { replace?: boolean; home?: string } = {}) {
  const to = skillPlace(name, o.home);
  if (taken(to) && !o.replace)
    throw new ToolInstallError(`同じ名前のスキル「${name}」が、あなたの Claude Code にもうあります`);
  const dir = root(o.home ?? claudeHome());
  const fresh = join(dir, `.aidc-${randomUUID()}`);
  const old = `${fresh}-old`;
  try {
    mkdirSync(dir, { recursive: true });
    cpSync(from, fresh, { recursive: true });
    if (taken(to)) renameSync(to, old);
    try {
      renameSync(fresh, to);
    } catch (e) {
      if (taken(old)) renameSync(old, to);
      throw e;
    }
  } catch (e) {
    rmSync(fresh, { recursive: true, force: true });
    throw new ToolInstallError(
      `スキル「${name}」を ~/.claude/skills に置けませんでした：${e instanceof Error ? e.message : String(e)}`,
    );
  }
  // 前の中身が消しきれなくても、入れ替えは済んでいる（名前が . で始まるので、スキルとしては読まれない）
  try {
    rmSync(old, { recursive: true, force: true });
  } catch {}
}

export function removeSkill(name: string, home = claudeHome()) {
  try {
    rmSync(skillPlace(name, home), { recursive: true, force: true });
  } catch (e) {
    throw new ToolInstallError(
      `スキル「${name}」を削除できませんでした：${e instanceof Error ? e.message : String(e)}`,
    );
  }
}
