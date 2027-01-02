// KitArgs.cs が使う。アプリが受け取った起動の引数を渡す。置き場所：Assets/Kit/Plugins/iOS/
#import <Foundation/Foundation.h>
#include <string.h>

extern "C" {
int KitArgCount() { return (int)[[[NSProcessInfo processInfo] arguments] count]; }

// 返した文字は Unity が free する
const char* KitArg(int index) {
    NSArray<NSString*>* a = [[NSProcessInfo processInfo] arguments];
    return strdup(index >= 0 && index < (int)a.count ? [a[index] UTF8String] : "");
}
}
