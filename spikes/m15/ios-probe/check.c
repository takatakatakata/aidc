// プロセスに柵がかかっているかを Mac の側から調べる。 check <読ませない場所> <pid>...
#include <stdio.h>
#include <stdlib.h>
extern int sandbox_check(int pid, const char *op, int type, ...);
int main(int argc, char **argv) {
  for (int i = 2; i < argc; i++) {
    int pid = atoi(argv[i]);
    printf("%d %d %d\n", pid, sandbox_check(pid, NULL, 0), sandbox_check(pid, "file-read-data", 1, argv[1]));
  }
  return 0;
}
