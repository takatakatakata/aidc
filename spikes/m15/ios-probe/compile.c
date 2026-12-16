// 柵の決まり（文）を、Mac の libsandbox で、カーネルに渡す形に訳してファイルに書く（シミュレーターの中には訳す部品が無いため）
//   compile <決まりのファイル> <出力>
#include <dlfcn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

struct profile { uint32_t type; void *bytecode; size_t length; };

int main(int argc, char **argv) {
  void *h = dlopen("/usr/lib/libsandbox.1.dylib", RTLD_NOW);
  struct profile *(*comp)(const char *, void *, char **) = dlsym(h, "sandbox_compile_string");
  if (!comp || argc < 3) return 2;
  FILE *f = fopen(argv[1], "r");
  char *text = calloc(1, 65536);
  fread(text, 1, 65535, f);
  fclose(f);
  char *err = NULL;
  struct profile *p = comp(text, NULL, &err);
  if (!p) { fprintf(stderr, "%s\n", err ? err : "?"); return 1; }
  FILE *o = fopen(argv[2], "w");
  fwrite(p->bytecode, 1, p->length, o);
  fclose(o);
  printf("type=%u length=%zu\n", p->type, p->length);
  return 0;
}
