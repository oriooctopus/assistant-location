#import "TasksCloneViewController.h"

#import <WebKit/WebKit.h>
#import <objc/runtime.h>

#import "BakedConfig.h"
#import "TasksCloneStateStore.h"

// The tasks server is tailnet-only HTTPS on this port of the box GL_BAKED_HOST names (same host and
// scheme as the Lists app; the port must equal the one in TasksCloneStateStore.m).
static NSInteger const kTasksServerPort = 9348;

// The page (web/index.html) is bundled, so it loads with no network and talks to the server itself
// (fetch + its own IndexedDB queue). Page <-> native is one-way messages on the `tasksShell` handler,
// posted by tasks-shell.js: {method: "snapshot" | "handoff", params}. There is no reply.
// Native -> page calls (the web app must define them):
//   window.__tasksOpen({kind: "task"|"list", id}) shows that task's details / that list;
// plus the public store API window.TasksStore.sync().
@interface TasksCloneViewController () <WKNavigationDelegate, WKScriptMessageHandler>
@property (nonatomic, strong) TasksCloneStateStore *store;
@property (nonatomic, strong) WKWebView *webView;
@property (nonatomic, assign) BOOL pageLoaded;
@property (nonatomic, strong) UIView *errorView;   // load-failure overlay (error text + Retry), built on first failure
@property (nonatomic, strong) UILabel *errorLabel;
@property (nonatomic, copy) NSDictionary *pendingOpen; // widget tap received before the page loaded
@end

@implementation TasksCloneViewController

- (instancetype)init {
    if ((self = [super init])) {
        _store = [[TasksCloneStateStore alloc] init];
    }
    return self;
}

// Runs before the page's own scripts: the page's boot code (web/tasks-app.js) reads these globals.
// TASKS_SHELL picks the phone layout; TASKS_NO_SW skips the service worker (WKWebView only runs one
// for app-bound domains, and the bundled page is local anyway).
+ (NSString *)bootScript {
    NSDictionary *config = @{@"token": GL_BAKED_TOKEN,
                             @"baseUrl": [NSString stringWithFormat:@"https://%@:%ld", GL_BAKED_HOST, (long)kTasksServerPort]};
    NSData *json = [NSJSONSerialization dataWithJSONObject:config options:0 error:NULL];
    return [NSString stringWithFormat:@"window.TASKS_SHELL = true; window.TASKS_NO_SW = true; window.TASKS_CONFIG = %@;",
            [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding]];
}

// Removes the ^ v check bar WKWebView shows above the keyboard for form fields. Only this app's
// web view: its WKContentView instance is re-classed to a runtime subclass whose inputAccessoryView is nil.
// Copied from ListsViewController.
- (void)hideInputAccessoryBar {
    UIView *content = nil;
    for (UIView *v in self.webView.scrollView.subviews) {
        if ([NSStringFromClass(v.class) hasPrefix:@"WKContent"]) { content = v; break; }
    }
    NSAssert(content, @"WKContentView not found; cannot hide the input accessory bar");
    Class base = content.class;
    NSString *name = [NSStringFromClass(base) stringByAppendingString:@"_TasksCloneNoAccessory"];
    Class sub = NSClassFromString(name);
    if (!sub) {
        sub = objc_allocateClassPair(base, name.UTF8String, 0);
        IMP nilAccessory = imp_implementationWithBlock(^UIView *(id _self) { return nil; });
        class_addMethod(sub, @selector(inputAccessoryView), nilAccessory, "@@:");
        objc_registerClassPair(sub);
    }
    object_setClass(content, sub);
}

- (void)viewDidLoad {
    [super viewDidLoad];
    WKWebViewConfiguration *config = [[WKWebViewConfiguration alloc] init];
    WKUserContentController *ucc = [[WKUserContentController alloc] init];
    [ucc addUserScript:[[WKUserScript alloc] initWithSource:[TasksCloneViewController bootScript]
                                              injectionTime:WKUserScriptInjectionTimeAtDocumentStart
                                           forMainFrameOnly:YES]];
    NSURL *shellScript = [NSBundle.mainBundle URLForResource:@"tasks-shell" withExtension:@"js"];
    NSAssert(shellScript, @"tasks-shell.js missing from the app bundle");
    NSError *readError = nil;
    NSString *shellSource = [NSString stringWithContentsOfURL:shellScript encoding:NSUTF8StringEncoding error:&readError];
    NSAssert(shellSource, @"tasks-shell.js unreadable: %@", readError);
    // At document end: tasks-app.js (the last script in index.html) has run by then, so window.TasksStore exists.
    [ucc addUserScript:[[WKUserScript alloc] initWithSource:shellSource injectionTime:WKUserScriptInjectionTimeAtDocumentEnd forMainFrameOnly:YES]];
    [ucc addScriptMessageHandler:self name:@"tasksShell"];
    config.userContentController = ucc;
    // Match the page's own background (--bg in web/tasks.css) so any area the page does not cover
    // (overscroll, a not-yet-laid-out strip) is the same colour, never black.
    UIColor *bg = [UIColor colorWithDynamicProvider:^UIColor *(UITraitCollection *t) {
        return t.userInterfaceStyle == UIUserInterfaceStyleDark ? [UIColor colorWithRed:0x13/255.0 green:0x13/255.0 blue:0x14/255.0 alpha:1] : UIColor.whiteColor;
    }];
    self.view.backgroundColor = bg;
    self.webView = [[WKWebView alloc] initWithFrame:self.view.bounds configuration:config];
    // Pinned to the view's edges (not the safe area): the page handles safe areas itself through
    // viewport-fit=cover and env(safe-area-inset-*), so the web view must reach the screen edges.
    self.webView.translatesAutoresizingMaskIntoConstraints = NO;
    self.webView.scrollView.contentInsetAdjustmentBehavior = UIScrollViewContentInsetAdjustmentNever;
    self.webView.navigationDelegate = self;
    self.webView.opaque = NO;
    self.webView.backgroundColor = bg;
    self.webView.scrollView.backgroundColor = bg;
    [self.view addSubview:self.webView];
    // Page content scrolls edge to edge, so it would pass visibly under the clock / Dynamic Island.
    // An opaque strip in the page background colour covers exactly the top safe area, above the web view.
    UIView *statusStrip = [[UIView alloc] init];
    statusStrip.translatesAutoresizingMaskIntoConstraints = NO;
    statusStrip.backgroundColor = bg;
    statusStrip.userInteractionEnabled = NO;
    [self.view addSubview:statusStrip];
    [NSLayoutConstraint activateConstraints:@[
        [statusStrip.topAnchor constraintEqualToAnchor:self.view.topAnchor],
        [statusStrip.leadingAnchor constraintEqualToAnchor:self.view.leadingAnchor],
        [statusStrip.trailingAnchor constraintEqualToAnchor:self.view.trailingAnchor],
        [statusStrip.bottomAnchor constraintEqualToAnchor:self.view.safeAreaLayoutGuide.topAnchor],
    ]];
    [self hideInputAccessoryBar];
    [NSLayoutConstraint activateConstraints:@[
        [self.webView.topAnchor constraintEqualToAnchor:self.view.topAnchor],
        [self.webView.bottomAnchor constraintEqualToAnchor:self.view.bottomAnchor],
        [self.webView.leadingAnchor constraintEqualToAnchor:self.view.leadingAnchor],
        [self.webView.trailingAnchor constraintEqualToAnchor:self.view.trailingAnchor],
    ]];

    [self loadPage];
    [self drainWidgetOps]; // edits made from the widget while the app was closed
}

// ---- JS -> native ----
// One-way: tasks-shell.js does not wait for an answer. A failure is logged, and the page keeps its own
// copy of everything it posted (its IndexedDB outbox), so nothing is lost by a failed native hand-off.
- (void)userContentController:(WKUserContentController *)ucc didReceiveScriptMessage:(WKScriptMessage *)message {
    NSDictionary *body = message.body;
    NSString *method = body[@"method"];
    NSDictionary *params = [body[@"params"] isKindOfClass:NSDictionary.class] ? body[@"params"] : @{};
    NSError *error = nil;
    if ([method isEqualToString:@"snapshot"]) {
        if (![self.store saveSnapshot:params error:&error]) NSLog(@"[TasksClone] saveSnapshot failed: %@", error);
    } else if ([method isEqualToString:@"handoff"]) {
        // The page is going to the background; keep the process alive until the send pass is over.
        __block UIBackgroundTaskIdentifier task = [UIApplication.sharedApplication beginBackgroundTaskWithName:@"tasks-handoff" expirationHandler:^{
            [UIApplication.sharedApplication endBackgroundTask:task];
        }];
        BOOL queued = [self.store handoffOps:params[@"ops"] error:&error done:^{
            [UIApplication.sharedApplication endBackgroundTask:task];
        }];
        if (!queued) {
            NSLog(@"[TasksClone] handoff failed: %@", error);
            [UIApplication.sharedApplication endBackgroundTask:task];
        }
    } else {
        NSLog(@"[TasksClone] unsupported bridge method %@", method);
    }
}

// ---- native -> page ----
// `arg` is any JSON object, or nil for a call with no argument.
- (void)callPage:(NSString *)expression argument:(NSDictionary *)arg {
    NSString *literal = @"";
    if (arg) literal = [[NSString alloc] initWithData:[NSJSONSerialization dataWithJSONObject:arg options:0 error:NULL] encoding:NSUTF8StringEncoding];
    NSString *js = [NSString stringWithFormat:@"%@(%@)", expression, literal];
    [self.webView evaluateJavaScript:js completionHandler:^(id r, NSError *e) {
        if (e) NSLog(@"[TasksClone] calling %@ failed: %@", expression, e);
    }];
}

- (void)openTarget:(NSString *)kind identifier:(NSString *)identifier {
    NSDictionary *target = @{@"kind": kind, @"id": identifier};
    if (self.pageLoaded) [self callPage:@"window.__tasksOpen" argument:target];
    else self.pendingOpen = target; // cold launch via the widget: delivered once the page has loaded
}

// Sends the widget's edits through the outbox, then has the page pull the result.
- (void)drainWidgetOps {
    NSError *error = nil;
    BOOL started = [self.store drainWidgetOpsError:&error done:^{
        if (self.pageLoaded) [self callPage:@"window.TasksStore.sync" argument:nil];
    }];
    if (!started) NSLog(@"[TasksClone] draining widget edits failed: %@", error);
}

- (void)appDidForeground {
    [self drainWidgetOps];
}

- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
    self.pageLoaded = YES;
    if (self.pendingOpen) {
        NSDictionary *target = self.pendingOpen;
        self.pendingOpen = nil;
        [self callPage:@"window.__tasksOpen" argument:target];
    }
}

// A failed load must never leave a blank screen: the error text and a Retry button cover the web view.
- (void)webView:(WKWebView *)webView didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    [self showLoadError:error];
}

- (void)webView:(WKWebView *)webView didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    [self showLoadError:error];
}

- (void)showLoadError:(NSError *)error {
    NSLog(@"[TasksClone] page load failed: %@", error);
    self.pageLoaded = NO;
    if (!self.errorView) {
        UILabel *label = [[UILabel alloc] init];
        label.numberOfLines = 0;
        label.textAlignment = NSTextAlignmentCenter;
        label.textColor = UIColor.labelColor;
        label.font = [UIFont systemFontOfSize:14];
        UIButton *retry = [UIButton buttonWithType:UIButtonTypeSystem];
        [retry setTitle:@"Retry" forState:UIControlStateNormal];
        retry.titleLabel.font = [UIFont boldSystemFontOfSize:17];
        [retry addTarget:self action:@selector(retryLoad) forControlEvents:UIControlEventTouchUpInside];
        UIStackView *stack = [[UIStackView alloc] initWithArrangedSubviews:@[label, retry]];
        stack.axis = UILayoutConstraintAxisVertical;
        stack.spacing = 16;
        stack.translatesAutoresizingMaskIntoConstraints = NO;
        UIView *overlay = [[UIView alloc] initWithFrame:self.view.bounds];
        overlay.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
        overlay.backgroundColor = self.view.backgroundColor;
        [overlay addSubview:stack];
        [NSLayoutConstraint activateConstraints:@[
            [stack.centerYAnchor constraintEqualToAnchor:overlay.centerYAnchor],
            [stack.leadingAnchor constraintEqualToAnchor:overlay.leadingAnchor constant:24],
            [stack.trailingAnchor constraintEqualToAnchor:overlay.trailingAnchor constant:-24],
        ]];
        self.errorLabel = label;
        self.errorView = overlay;
    }
    self.errorLabel.text = [NSString stringWithFormat:@"Could not load the page\n%@", error];
    [self.view addSubview:self.errorView];
}

- (void)retryLoad {
    [self.errorView removeFromSuperview];
    [self loadPage];
}

// web/ is bundled as a folder (a folder reference in the Xcode project), so every file the web
// agent adds there ships without a project edit. Read access covers that whole folder.
- (void)loadPage {
    NSURL *page = [NSBundle.mainBundle URLForResource:@"index" withExtension:@"html" subdirectory:@"web"];
    NSAssert(page, @"web/index.html missing from the app bundle");
    [self.webView loadFileURL:page allowingReadAccessToURL:page.URLByDeletingLastPathComponent];
}

@end
