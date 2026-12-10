// リリースの説明を作る：node .github/release-notes.mjs <版>
// .github/release-notes.md に、版と CHANGELOG.md のその版の変更点を入れる。変更点がなければ止まる
import { readFileSync } from "node:fs";
import { join } from "node:path";

const version = process.argv[2];
const root = join(import.meta.dirname, "..");
const section = readFileSync(join(root, "CHANGELOG.md"), "utf8")
  .split(/^## /m)
  .find((s) => s.split("\n", 1)[0].trim() === version);
const changes = section
  ?.split("\n")
  .filter((l) => l.startsWith("- "))
  .join("\n");
if (!changes) {
  console.error(`CHANGELOG.md に ${version} の変更点がありません`);
  process.exit(1);
}
process.stdout.write(
  readFileSync(join(root, ".github", "release-notes.md"), "utf8")
    .replaceAll("{{VERSION}}", () => version)
    .replaceAll("{{CHANGES}}", () => changes),
);
