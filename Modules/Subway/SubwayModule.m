#import "SubwayModule.h"

#import "GLManager.h"
#import "GLModuleRegistry.h"
#import "Overland-Swift.h" // GLSubwayScreen (JournalControl/SubwayScreenView.swift)

@implementation SubwayModule

// Registers this module with GLModuleRegistry as the runtime loads this class, before main() runs. See
// GLModuleRegistry.m and MODULES.md — every GLModule conformer needs this exact +load or it silently never gets a tab.
+ (void)load {
    [GLModuleRegistry registerModule:self];
}

+ (NSString *)moduleTitle { return @"Subway"; }

+ (UIImage *)moduleIcon { return [UIImage systemImageNamed:@"tram.fill"]; }

// After Debate (707); the More grid's DEFAULT_ORDER in WebPages/more.html lists it last to match.
+ (NSInteger)moduleOrder { return 730; }

+ (UIViewController *)makeViewController {
    return [GLSubwayScreen makeViewController];
}

#pragma mark - GLModule optional hooks

// Keeps the Subway screen's data current before it is opened: on every app activation, and on each point the
// location tracker records (it runs in the background), throttled inside +prefetch: to one fetch per 2 min. Sitting
// still yields no tracker points, so an iOS background app refresh covers those stretches when iOS grants one.
+ (void)moduleDidFinishLaunchingWithOptions:(NSDictionary *)launchOptions {
    [GLSubwayScreen registerBackgroundRefresh];
    NSNotificationCenter *nc = [NSNotificationCenter defaultCenter];
    [nc addObserverForName:UIApplicationDidBecomeActiveNotification object:nil queue:NSOperationQueue.mainQueue
                usingBlock:^(NSNotification *note) { [GLSubwayScreen prefetch:nil]; }];
    [nc addObserverForName:GLNewDataNotification object:nil queue:NSOperationQueue.mainQueue
                usingBlock:^(NSNotification *note) { [GLSubwayScreen prefetch:[GLManager sharedManager].lastLocation]; }];
    [nc addObserverForName:UIApplicationDidEnterBackgroundNotification object:nil queue:NSOperationQueue.mainQueue
                usingBlock:^(NSNotification *note) { [GLSubwayScreen scheduleBackgroundRefresh]; }];
}

// The home-screen widget and the Live Activity both open overland://subway (widgetURL in JournalControl/SubwayWidget.swift).
+ (BOOL)moduleHandleURL:(NSURL *)url {
    if (![url.scheme isEqualToString:@"overland"] || ![url.host isEqualToString:@"subway"]) return NO;
    return [GLModuleRegistry showModuleWithIdentifier:@"GLModule.SubwayModule"];
}

@end
