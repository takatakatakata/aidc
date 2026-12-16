// M15 段階Cの技術検証2(c)：シミュレーターの中のアプリから、Mac のファイルと通信がどこまで届くかを調べる小さなアプリ。
// 読む場所は環境の値で渡す（試験用に作ったファイルだけ）。中身は出さず、読めた大きさだけを記録に出す
#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>
#include <fcntl.h>
#include <unistd.h>

static void Say(NSString *s) { fprintf(stdout, "PROBE %s\n", s.UTF8String); fflush(stdout); }

@interface AppDelegate : UIResponder <UIApplicationDelegate, UITextFieldDelegate>
@property(nonatomic, strong) UIWindow *window;
@property(nonatomic, strong) UILabel *label;
@end

@implementation AppDelegate
- (BOOL)application:(UIApplication *)app didFinishLaunchingWithOptions:(NSDictionary *)o {
  self.window = [[UIWindow alloc] initWithFrame:UIScreen.mainScreen.bounds];
  UIViewController *vc = [UIViewController new];
  vc.view.backgroundColor = UIColor.systemBackgroundColor;
  UIStackView *st = [UIStackView new];
  st.axis = UILayoutConstraintAxisVertical;
  st.spacing = 24;
  st.translatesAutoresizingMaskIntoConstraints = NO;
  self.label = [UILabel new];
  self.label.text = @"まだ押していない";
  UIButton *b = [UIButton buttonWithType:UIButtonTypeSystem];
  [b setTitle:@"足す" forState:UIControlStateNormal];
  [b addTarget:self action:@selector(tapped) forControlEvents:UIControlEventTouchUpInside];
  UITextField *f = [UITextField new];
  f.placeholder = @"やること";
  f.accessibilityLabel = @"やること";
  f.borderStyle = UITextBorderStyleRoundedRect;
  [f addTarget:self action:@selector(typed:) forControlEvents:UIControlEventEditingChanged];
  for (UIView *v in @[ self.label, b, f ]) [st addArrangedSubview:v];
  [vc.view addSubview:st];
  [NSLayoutConstraint activateConstraints:@[
    [st.centerXAnchor constraintEqualToAnchor:vc.view.centerXAnchor],
    [st.topAnchor constraintEqualToAnchor:vc.view.topAnchor constant:160],
    [st.widthAnchor constraintEqualToConstant:260],
  ]];
  self.window.rootViewController = vc;
  [self.window makeKeyAndVisible];
  NSDictionary *env = NSProcessInfo.processInfo.environment;
  for (NSString *p in [env[@"PROBE_READ"] componentsSeparatedByString:@"|"]) {
    NSError *e;
    NSData *d = [NSData dataWithContentsOfFile:p options:0 error:&e];
    Say([NSString stringWithFormat:@"read %@ %@", p.lastPathComponent, d ? [NSString stringWithFormat:@"OK %lu", (unsigned long)d.length] : [NSString stringWithFormat:@"NG %@", e.userInfo[NSUnderlyingErrorKey]]]);
  }
  if (env[@"PROBE_LIST"]) {
    NSArray *a = [NSFileManager.defaultManager contentsOfDirectoryAtPath:env[@"PROBE_LIST"] error:nil];
    Say([NSString stringWithFormat:@"list %@", a ? [NSString stringWithFormat:@"OK %lu", (unsigned long)a.count] : @"NG"]);
  }
  if (env[@"PROBE_WRITE"]) {
    BOOL ok = [@"probe" writeToFile:env[@"PROBE_WRITE"] atomically:NO encoding:NSUTF8StringEncoding error:nil];
    Say([NSString stringWithFormat:@"write %@", ok ? @"OK" : @"NG"]);
  }
  for (NSString *u in [env[@"PROBE_URL"] componentsSeparatedByString:@"|"]) {
    [[NSURLSession.sharedSession dataTaskWithURL:[NSURL URLWithString:u] completionHandler:^(NSData *d, NSURLResponse *r, NSError *e) {
      Say([NSString stringWithFormat:@"url %@ %@", u, e ? [NSString stringWithFormat:@"NG %ld", (long)e.code] : [NSString stringWithFormat:@"OK %ld", (long)((NSHTTPURLResponse *)r).statusCode]]);
    }] resume];
  }
  if (env[@"PROBE_WEB"]) {
    // アプリの中の Web 画面（別のプロセスが読み込む）
    WKWebView *w = [[WKWebView alloc] initWithFrame:CGRectMake(20, 420, 340, 200)];
    [vc.view addSubview:w];
    [w loadHTMLString:[NSString stringWithFormat:@"<body><script>for(const u of '%@'.split('|'))fetch(u,{mode:'no-cors'}).then(()=>document.title+=' OK',()=>document.title+=' NG')</script>web", env[@"PROBE_WEB"]] baseURL:[NSURL URLWithString:@"http://127.0.0.1/"]];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 6 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ Say([NSString stringWithFormat:@"web%@", w.title]); });
  }
  return YES;
}
- (void)tapped { self.label.text = @"押した"; Say(@"tapped"); }
- (void)typed:(UITextField *)f { Say([NSString stringWithFormat:@"typed %@", f.text]); }
@end

int main(int argc, char *argv[]) {
  @autoreleasepool { return UIApplicationMain(argc, argv, nil, @"AppDelegate"); }
}
