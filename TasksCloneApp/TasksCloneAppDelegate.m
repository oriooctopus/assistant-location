#import "TasksCloneAppDelegate.h"

#import "TasksCloneViewController.h"

@interface TasksCloneAppDelegate ()
@property (nonatomic, strong) TasksCloneViewController *viewController;
@end

@implementation TasksCloneAppDelegate

- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions {
    self.viewController = [[TasksCloneViewController alloc] init];
    self.window = [[UIWindow alloc] initWithFrame:UIScreen.mainScreen.bounds];
    self.window.rootViewController = self.viewController;
    [self.window makeKeyAndVisible];
    return YES;
}

- (void)applicationWillEnterForeground:(UIApplication *)application {
    [self.viewController appDidForeground];
}

// tasksclone://task/<id> is the widget's tap target for a task row; tasksclone://list/<id> opens a
// list. On a cold launch iOS calls this right after didFinishLaunching, before the page has loaded;
// the view controller queues it.
- (BOOL)application:(UIApplication *)app openURL:(NSURL *)url options:(NSDictionary<UIApplicationOpenURLOptionsKey, id> *)options {
    if ([url.scheme isEqualToString:@"tasksclone"] && ([url.host isEqualToString:@"task"] || [url.host isEqualToString:@"list"])) {
        NSString *identifier = [url.path hasPrefix:@"/"] ? [url.path substringFromIndex:1] : url.path;
        if (identifier.length) {
            [self.viewController openTarget:url.host identifier:identifier];
            return YES;
        }
    }
    NSLog(@"[TasksClone] ignoring unrecognised URL %@", url);
    return NO;
}

@end
