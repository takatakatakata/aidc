// シミュレーターの中のプロセスに、起動のはじめに macOS の柵（sandbox）を自分でかけさせる部品。
// 一度かけた柵は、そのプロセスからは外せず、生まれたプロセスにも引き継がれる。
// 決まりは、compile.c で訳したファイルの場所を AIDC_GUARD で渡す。かけられなければ、動かさずに終わる
#include <fcntl.h>
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

extern int __sandbox_ms(const char *policy, int call, void *arg);

__attribute__((constructor)) static void guard(void) {
  // 中のプロセスの親（launchd_sim）は、端末を起動する仕組みとのやりとりがあるため、かけずに通す
  if (strcmp(getprogname(), "launchd_sim") == 0) return;
  const char *path = getenv("AIDC_GUARD");
  int rc = -99, err = 0;
  int fd = path ? open(path, O_RDONLY) : -1;
  struct stat st;
  if (fd >= 0 && fstat(fd, &st) == 0) {
    void *buf = malloc((size_t)st.st_size);
    if (read(fd, buf, (size_t)st.st_size) == st.st_size) {
      struct { uint64_t bytecode, length, pad[6]; } a = {(uint64_t)buf, (uint64_t)st.st_size, {0}};
      rc = __sandbox_ms("Sandbox", 0, &a);
      err = errno;
    }
    close(fd);
  }
  // 起動役から柵を引き継いでいると、二度目はかけられない。読めてはいけないファイルが読めないことを確かめて、かかっているとみなす
  const char *canary = getenv("AIDC_GUARD_CANARY");
  if (canary) {
    int c = open(canary, O_RDONLY);
    int denied = c < 0 && errno == EPERM;
    if (c >= 0) close(c);
    rc = denied ? 0 : -98;
    err = denied ? 0 : EACCES;
  }
  const char *log = getenv("AIDC_GUARD_LOG");
  int lf = log ? open(log, O_WRONLY | O_APPEND) : -1;
  if (lf >= 0) {
    dprintf(lf, "%s pid=%d rc=%d %s\n", getprogname(), getpid(), rc, rc ? strerror(err) : "");
    close(lf);
  }
  fprintf(stdout, "GUARD %s pid=%d rc=%d %s\n", getprogname(), getpid(), rc, rc ? strerror(err) : "");
  fflush(stdout);
  if (rc != 0) _exit(97);
}
