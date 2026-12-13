import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { memoryVault, type SecretVault } from "@aidc/engine";
import { safeStorage } from "electron";

// 接続の認証情報の保存庫（要件定義書 Q112）。Electron の safeStorage で暗号化し（鍵は Mac のキーチェーンに置かれる）、
// データ領域の vault/ に置く。保存データ（SQLite）とバックアップ（資料室・作業フォルダ）には含めない。
// e2e では AIDC_VAULT=memory でプロセスの中だけの保存庫にする（キーチェーンの確認を出さない）

const safeName = (key: string) => key.replace(/[^A-Za-z0-9._-]/g, "_");

export function keychainVault(dataDir: string): SecretVault {
  if (process.env.AIDC_VAULT === "memory") return memoryVault();
  const dir = join(dataDir, "vault");
  const file = (key: string) => join(dir, `${safeName(key)}.bin`);
  return {
    available: () => safeStorage.isEncryptionAvailable(),
    get(key) {
      const f = file(key);
      if (!existsSync(f)) return undefined;
      try {
        return safeStorage.decryptString(readFileSync(f));
      } catch {
        return undefined;
      }
    },
    set(key, value) {
      if (!safeStorage.isEncryptionAvailable()) throw new Error("このPCでは認証情報を暗号化して保存できません");
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(file(key), safeStorage.encryptString(value), { mode: 0o600 });
    },
    delete(key) {
      rmSync(file(key), { force: true });
    },
  };
}
