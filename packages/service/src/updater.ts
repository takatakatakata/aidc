// アプリの中からの更新（要件定義書 Q011）。利用者が押したときだけ、確かめる・取り込む・入れ替えて開き直す。
// 取り込みと入れ替えはアプリの本体（apps/desktop）が受け持ち、ここでは状態と順番を扱う
import { OperationError } from "@aidc/engine";
import type { UpdateResult, UpdateStatus } from "@aidc/shared";
import { RELEASES_PAGE, type Release, type ReleaseAsset, type UpdateCheck } from "./update.ts";

/** アプリの本体が受け持つ、取り込みと入れ替え */
export interface AppInstaller {
  /** 入れ替えられない理由（置き場所や権限など）。入れ替えられるなら undefined */
  blocked(): string | undefined;
  /** 取り込み、照合値・署名・識別・版を確かめて、入れ替えの用意をする。ratio は 0〜1 */
  prepare(version: string, asset: ReleaseAsset, onProgress: (ratio: number) => void): Promise<void>;
  /** アプリを終了し、入れ替えて開き直す */
  restart(version: string): void;
  /** 使える状態になったことを記す。更新の直後なら、その結果を残す */
  started(): void;
  /** 更新の結果（利用者が閉じるまで残る） */
  result(): UpdateResult | null;
  clearResult(): void;
}

export interface Updater {
  status(): UpdateStatus;
  /** 利用者が押したときの確かめ */
  check(): Promise<UpdateStatus>;
  /** 取り込みを始める（終わりは待たない） */
  download(version: string): UpdateStatus;
  /** 再起動して更新する */
  install(version: string): UpdateStatus;
  /** 前回の更新の結果（利用者が閉じるまで残る） */
  result(): UpdateResult | null;
  dismissResult(): void;
  /** 画面が使える状態になった */
  started(): void;
}

export function createUpdater(opts: {
  appVersion: string;
  check: UpdateCheck;
  installer: AppInstaller;
  /** 動いている AI の作業の数 */
  running(): number;
  onChange(): void;
  /** 応答を返してから終了するまでの間 */
  restartDelayMs?: number;
}): Updater {
  const { check, installer, onChange } = opts;
  let phase: UpdateStatus["phase"] = "idle";
  let progress = 0;
  let error: string | undefined;
  /** 取り込んでいる・取り込み終えた版 */
  let target: string | undefined;

  const releaseFor = (version: string): Release => {
    const r = check.release();
    if (!r || r.version !== version)
      throw new OperationError("新しいバージョンが変わっています。再確認してください", 409, true);
    return r;
  };
  const blockedOf = (r: Release | null) =>
    installer.blocked() ?? (r && !r.asset ? "このリリースには、取り込めるMac版のファイルがありません" : undefined);

  const status = (): UpdateStatus => {
    const r = check.release();
    // 取り込んだあとにもっと新しいバージョンが出たら、取り込み直してもらう
    if (phase === "ready" && r && r.version !== target) {
      phase = "idle";
      target = undefined;
    }
    return {
      current: opts.appVersion,
      latest: r ? { version: r.version, url: r.url, changes: r.changes } : null,
      releasesPage: RELEASES_PAGE,
      checkedAt: check.checkedAt(),
      checkError: check.error(),
      phase,
      progress,
      error,
      blocked: blockedOf(r),
      running: opts.running(),
    };
  };

  return {
    status,
    check: async () => {
      await check.check({ force: true });
      return status();
    },
    download: (version) => {
      if (phase === "downloading" || phase === "installing" || (phase === "ready" && target === version))
        return status();
      const r = releaseFor(version);
      const blocked = blockedOf(r);
      if (blocked || !r.asset) throw new OperationError(blocked ?? "取り込めません", 409);
      phase = "downloading";
      progress = 0;
      error = undefined;
      target = version;
      installer
        .prepare(version, r.asset, (ratio) => {
          // 知らせすぎないよう、2%ごとに伝える
          const p = Math.min(1, Math.floor(ratio * 50) / 50);
          if (p === progress) return;
          progress = p;
          onChange();
        })
        .then(
          () => {
            phase = "ready";
          },
          (e) => {
            phase = "idle";
            target = undefined;
            error = e instanceof Error ? e.message : String(e);
          },
        )
        .finally(onChange);
      onChange();
      return status();
    },
    install: (version) => {
      if (phase === "installing") return status();
      if (phase !== "ready" || target !== version)
        throw new OperationError("先に新しいバージョンをダウンロードしてください", 409, true);
      phase = "installing";
      onChange();
      setTimeout(() => {
        try {
          installer.restart(version);
        } catch (e) {
          phase = "idle";
          target = undefined;
          error = e instanceof Error ? e.message : String(e);
          onChange();
        }
      }, opts.restartDelayMs ?? 300);
      return status();
    },
    result: () => installer.result(),
    dismissResult: () => {
      installer.clearResult();
      onChange();
    },
    started: () => {
      installer.started();
      onChange();
    },
  };
}
