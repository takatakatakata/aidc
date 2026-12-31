import { createHash } from "node:crypto";

// iOS シミュレーターの閉じ込め方（Q119。技術検証 spikes/m15/ios-probe）。
// シミュレーターの中のアプリは、そのままではホームフォルダを読め、外へも通信できる。そこで端末を起動するときに小さな部品を
// 差し込み、中のすべてのプロセスに、起動のはじめに macOS のサンドボックスを自分でかけさせる。一度かけたサンドボックスは外せず、
// 生まれたプロセスにも引き継がれる。かけられなければ、そのプロセスは動かさずに終わる。
// 部品は配布物に含めず、この Mac の Xcode で AIDC のデータ領域に作る

/** 中のプロセスに差し込む部品。決まりは AIDC_GUARD（COMPILE_C で訳したもの）で渡す */
export const GUARD_C = `#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

extern int __sandbox_ms(const char *policy, int call, void *arg);

__attribute__((constructor)) static void guard(void) {
  // 中のプロセスの親（launchd_sim）は、端末を起動する仕組みとのやりとりがあるため、かけずに通す
  if (strcmp(getprogname(), "launchd_sim") == 0) return;
  const char *path = getenv("AIDC_GUARD");
  const char *canary = getenv("AIDC_GUARD_CANARY");
  if (!path || !canary) _exit(97);
  int fd = open(path, O_RDONLY);
  struct stat st;
  if (fd >= 0 && fstat(fd, &st) == 0) {
    void *buf = malloc((size_t)st.st_size);
    if (buf && read(fd, buf, (size_t)st.st_size) == st.st_size) {
      struct { uint64_t bytecode, length, pad[6]; } a = {(uint64_t)buf, (uint64_t)st.st_size, {0}};
      __sandbox_ms("Sandbox", 0, &a);
    }
    free(buf);
  }
  if (fd >= 0) close(fd);
  // 起動役からサンドボックスを引き継いでいると、二度目はかけられない。読めてはいけないファイルが読めないことで、かかっていることを確かめる
  int c = open(canary, O_RDONLY);
  if (c >= 0 || errno != EPERM) _exit(97);
}
`;

/** サンドボックスの決まり（文）を、Mac の libsandbox で、カーネルに渡す形に訳す：compile <決まり> <出力> */
export const COMPILE_C = `#include <dlfcn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

struct profile { uint32_t type; void *bytecode; size_t length; };

int main(int argc, char **argv) {
  void *h = dlopen("/usr/lib/libsandbox.1.dylib", RTLD_NOW);
  struct profile *(*comp)(const char *, void *, char **) = h ? dlsym(h, "sandbox_compile_string") : NULL;
  if (!comp || argc < 3) return 2;
  FILE *f = fopen(argv[1], "r");
  char *text = calloc(1, 65536);
  if (!f || !text) return 2;
  fread(text, 1, 65535, f);
  fclose(f);
  char *err = NULL;
  struct profile *p = comp(text, NULL, &err);
  if (!p) { fprintf(stderr, "%s\\n", err ? err : "?"); return 1; }
  FILE *o = fopen(argv[2], "w");
  if (!o || fwrite(p->bytecode, 1, p->length, o) != p->length) return 1;
  return fclose(o) == 0 ? 0 : 1;
}
`;

/** プロセスにサンドボックスがかかっているかを Mac の側から調べる：check <読ませない場所> <pid>... */
export const CHECK_C = `#include <stdio.h>
#include <stdlib.h>
extern int sandbox_check(int pid, const char *op, int type, ...);
int main(int argc, char **argv) {
  for (int i = 2; i < argc; i++) {
    int pid = atoi(argv[i]);
    printf("%d %d %d\\n", pid, sandbox_check(pid, NULL, 0), sandbox_check(pid, "file-read-data", 1, argv[1]));
  }
  return 0;
}
`;

/** 部品の目印（中身か Xcode の版が変わったら作り直す） */
export const guardKey = (xcode: string) =>
  createHash("sha256").update([GUARD_C, COMPILE_C, CHECK_C, xcode].join("\0")).digest("hex").slice(0, 16);

const quote = (p: string) => {
  // 決まりの文に入れられない文字がある場所では動かさない（取り違えて緩めないため）
  if (/["\\\n\r]/.test(p)) throw new Error("iOS での確認に使う場所の名前に、使えない文字があります");
  return `"${p}"`;
};

/**
 * 端末の中のすべてのプロセスにかけるサンドボックスの決まり。
 * ホームフォルダ・ほかのディスク・AIDC のデータ領域は読み書きできず、書けるのは端末の置き場と一時フォルダだけ、
 * つながるのは ports のサーバー（Metro と、指定された相手のサーバー）だけ。部品そのもの（<set>/guard）は書き換えさせない
 */
export function guardProfile(o: { set: string; dataDir: string; ports: number[] }): string {
  return `(version 1)
(allow default)
(deny file-read* file-write* (subpath "/Users") (subpath "/Volumes") (subpath ${quote(o.dataDir)}))
(deny file-write*)
(allow file-write* (subpath "/dev") (subpath "/private/tmp") (subpath "/private/var/folders") (subpath "/private/var/tmp"))
(allow file-read* file-write* (subpath ${quote(o.set)}))
(deny file-write* (literal ${quote(o.set)}) (subpath ${quote(`${o.set}/guard`)}))
(deny network-outbound (remote ip "*:*"))
${o.ports.map((p) => `(allow network-outbound (remote ip "localhost:${p}"))\n`).join("")}`;
}
