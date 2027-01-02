// 接続の認証情報の保存庫（要件定義書 Q112）。トークンは保存データに置かず、ここ（Mac のキーチェーンで暗号化したもの）に置く。

/** 認証情報の保存庫。AIDC のメインが Electron の safeStorage（キーチェーン）で用意する。試験では memoryVault */
export interface SecretVault {
  /** 使えるか（使えなければ登録させない） */
  available(): boolean;
  get(key: string): string | undefined;
  set(key: string, value: string): void;
  delete(key: string): void;
}

/** 試験用の保存庫（プロセスの中だけ） */
export function memoryVault(): SecretVault {
  const m = new Map<string, string>();
  return {
    available: () => true,
    get: (k) => m.get(k),
    set: (k, v) => void m.set(k, v),
    delete: (k) => void m.delete(k),
  };
}
