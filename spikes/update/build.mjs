// 試験用アプリを 0.0.1（元）・0.0.2（新しい版）・0.0.3（動かない版）で作る。出力は out/<版>/
import { execFileSync } from "node:child_process";
import { cpSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const desktop = join(root, "apps", "desktop");
const out = join(import.meta.dirname, "out");
rmSync(out, { recursive: true, force: true });
for (const version of ["0.0.1", "0.0.2", "0.0.3"]) {
  const dir = join(out, `src-${version}`);
  cpSync(join(import.meta.dirname, "app"), dir, { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name: "aidcupdatetest",
      productName: "AIDCUpdateTest",
      version,
      main: "main.cjs",
      author: "x",
      description: "x",
    }),
  );
  writeFileSync(
    join(dir, "electron-builder.json"),
    JSON.stringify({
      appId: "io.github.takatakatakata.aidc-update-test",
      productName: "AIDCUpdateTest",
      electronVersion: "45.6.1",
      electronDist: join(desktop, "node_modules", "electron", "dist"),
      npmRebuild: false,
      asar: false,
      directories: { output: join(out, version) },
      files: ["main.cjs", "swap.sh", "package.json"],
      mac: {
        target: [{ target: "dmg", arch: ["arm64"] }],
        identity: "-",
        hardenedRuntime: false,
        artifactName: "test.${ext}",
      },
      dmg: { writeUpdateInfo: false },
    }),
  );
  execFileSync(
    join(desktop, "node_modules", ".bin", "electron-builder"),
    ["--mac", "--projectDir", dir, "--config", "electron-builder.json", "--publish", "never"],
    { stdio: "inherit", env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: "false" } },
  );
}
