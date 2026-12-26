//
//  AppDelegate.m
//  App
//
//  Created by Aaron Parecki on 9/17/15.
//  Copyright © 2015 Esri. All rights reserved.
//

#import "AppDelegate.h"
#import "GLCrashReporter.h"
#import "GLDropBackground.h"
#import "GLDurableOutboxShared.h"
#import "GLLegacyQuotesPurge.h"
#import "GLManager.h"
#import "GLModuleRegistry.h"
#import "GLTheme.h"
#import "GLTodoOutbox.h"
#import "GLVoiceRecordings.h"
#import "Overland-Swift.h" // GLWorkOn (JournalControl/SubwayShared.swift)

@interface AppDelegate ()

@end

@implementation AppDelegate

#pragma mark - UISceneSession lifecycle

- (UISceneConfiguration *)application:(UIApplication *)application configurationForConnectingSceneSession:(UISceneSession *)connectingSceneSession options:(UISceneConnectionOptions *)options {
    // Called when a new scene session is being created.
    // Use this method to select a configuration to create the new scene with.
    return [[UISceneConfiguration alloc] initWithName:@"Default Configuration" sessionRole:connectingSceneSession.role];
}

- (void)application:(UIApplication *)application didDiscardSceneSessions:(NSSet<UISceneSession *> *)sceneSessions {
    // Called when the user discards a scene session.
    // If any sessions were discarded while the application was not running, this will be called shortly after application:didFinishLaunchingWithOptions.
    // Use this method to release any resources that were specific to the discarded scenes, as they will not return.
}

#pragma mark -

- (BOOL)application:(UIApplication *)application willFinishLaunchingWithOptions:(NSDictionary *)launchOptions {
    return YES;
}

- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions {

    NSLog(@"Application launched with options: %@", launchOptions);

    // Absolute first thing this method does, before GLTheme or any module
    // gets a chance to run: a crash during module setup (exactly the shape
    // of bug this exists to catch, see GLCrashReporter.h) must still be
    // caught, which means the handler has to be installed before any of
    // that setup code below can run and possibly throw.
    [GLCrashReporter installHandler];

    // Shared platform layer, applied before any module runs: the appearance
    // override needs to be on the window before a module's first view loads,
    // and the lifecycle fan-out needs to be observing before background/
    // foreground/resign events can happen. Neither depends on a feature
    // module — GLTheme and GLModuleRegistry are shared infrastructure.
    [GLTheme applyCurrentMode];
    // Hydrates the native colour palette (design-tokens' native-theme.json,
    // fetched from the events server) synchronously from last session's
    // NSUserDefaults cache, THEN kicks off an async re-fetch — see
    // GLTheme.h's +loadPalette doc comment. Must run before
    // +applyChromeAppearance immediately below: that call reads
    // +backgroundColor/+accentColor/etc RIGHT NOW to build the tab/nav bar
    // appearance objects, so the palette has to already be in memory by
    // this line, not just "eventually" once the network fetch returns —
    // that's exactly the cold-launch flash-of-wrong-colour this ordering
    // avoids.
    [GLTheme loadPalette];
    // Chrome (tab bar / nav bars) appearance proxies must be set before
    // SceneDelegate builds the tab bar controller's bars — this runs before
    // any scene connects (didFinishLaunchingWithOptions always precedes
    // willConnectToSession on cold launch), so it's guaranteed to land before
    // a single UITabBar or UINavigationBar is created.
    [GLTheme applyChromeAppearance];
    [GLModuleRegistry startObservingAppLifecycle];
    // Creating the shared outbox drains whatever a previous run left on disk
    // (journal notes/photos, voice prompts) and subscribes
    // it to app-active, so every foreground drains it again.
    GLDurableOutbox *outbox = [GLDurableOutbox shared];
    // The Work On card's Done and Snooze. Here, not in SceneDelegate: a lock-screen tap can launch the app with no scene.
    GLWorkOn.save = ^NSString *(NSString *path, NSData *body) {
        NSError *error = nil;
        NSString *itemID = [outbox enqueueKind:@"workon" path:path headers:@{@"Content-Type": @"application/json"}
                                          body:body meta:nil keepResult:NO acceptedStatuses:nil retryTransient:YES error:&error];
        if (!itemID) NSLog(@"workon: outbox write failed: %@", error);
        return itemID;
    };
    GLWorkOn.discard = ^(NSString *itemID) { [outbox removeItemID:itemID]; };
    GLWorkOn.flush = ^{ [GLDurableOutbox flushPendingUnderBackgroundTaskMinInterval:0]; };

    // A recording the previous process left behind (killed mid-recording, or between stop and the outbox write) goes into
    // the outbox as a recovered session-voice item, which voicePending then surfaces. tmp is swept too: earlier builds
    // recorded there. No recording can be in progress this early, so every such file is an orphan.
    NSUInteger recovered = [GLVoiceRecordings recoverRecordingsInDirectory:[GLVoiceRecordings defaultDirectory] outbox:outbox]
        + [GLVoiceRecordings recoverRecordingsInDirectory:[NSURL fileURLWithPath:NSTemporaryDirectory() isDirectory:YES] outbox:outbox];
    if (recovered > 0) [outbox flushWithCompletion:nil];

    // Needs no alert permission of its own; banners display under the
    // authorization the Esme module already requests.
    [application registerForRemoteNotifications];

    // Leftover daily quotes queued before Quotes became its own app.
    [GLLegacyQuotesPurge purgeFromCenter:[UNUserNotificationCenter currentNotificationCenter]];

    // Fan out to every module's own one-time launch setup (baked config,
    // first-launch auto-enable, migrations, etc). launchOptions is passed
    // through unmodified — this shell attaches no meaning to any key in it,
    // including whatever reason UIKit relaunched the app for. See GLModule.h.
    [GLModuleRegistry notifyModulesDidFinishLaunchingWithOptions:launchOptions];

    return YES;
}

- (void)applicationWillResignActive:(UIApplication *)application {
    // Sent when the application is about to move from active to inactive state. This can occur for certain types of temporary interruptions (such as an incoming phone call or SMS message) or when the user quits the application and it begins the transition to the background state.
    // Use this method to pause ongoing tasks, disable timers, and throttle down OpenGL ES frame rates. Games should use this method to pause the game.

}

- (void)applicationDidEnterBackground:(UIApplication *)application {
    // Use this method to release shared resources, save user data, invalidate timers, and store enough application state information to restore your application to its current state in case it is terminated later.
    // If your application supports background execution, this method is called instead of applicationWillTerminate: when the user quits.
    [[NSUserDefaults standardUserDefaults] synchronize];
}

- (void)applicationWillEnterForeground:(UIApplication *)application {
}

- (void)applicationDidBecomeActive:(UIApplication *)application {
    // Restart any tasks that were paused (or not yet started) while the application was inactive. If the application was previously in the background, optionally refresh the user interface.
}

- (void)applicationWillTerminate:(UIApplication *)application {
    // Called when the application is about to terminate. Save data if appropriate. See also applicationDidEnterBackground:.
    // UIKit also posts UIApplicationWillTerminateNotification around this
    // same call, which is what any module that needs to react (e.g. flush
    // location state) observes for itself — see GLModule.h's fan-out design.
    NSLog(@"Application is terminating");
    [[NSUserDefaults standardUserDefaults] synchronize];
}

// Fired after -[UIApplication registerForRemoteNotifications] (called from
// GLManager's -requestNotificationPermission once the user has granted
// alert/sound permission) succeeds. Handed straight to GLManager, which owns
// the location-server HTTP client (and its Bearer token) this needs to POST
// through -- see Location/GLManager.m -registerAPNsDeviceToken:.
- (void)application:(UIApplication *)application didRegisterForRemoteNotificationsWithDeviceToken:(NSData *)deviceToken {
    [[GLManager sharedManager] registerAPNsDeviceToken:deviceToken];
}

// Real NSError logged per this repo's CLAUDE.md (failure messages name the
// cause) -- common causes are no aps-environment entitlement in the build,
// a provisioning profile that predates the PUSH_NOTIFICATIONS capability
// being enabled on the bundle id, or (in the simulator) no APNs support at
// all.
- (void)application:(UIApplication *)application didFailToRegisterForRemoteNotificationsWithError:(NSError *)error {
    [[GLManager sharedManager] apnsRegistrationFailedWithError:error];
}

- (BOOL)application:(UIApplication *)application continueUserActivity:(NSUserActivity *)userActivity restorationHandler:(void (^)(NSArray<id<UIUserActivityRestoring>> * _Nullable))restorationHandler
{
    // The activity is passed through unmodified — this shell has no opinion
    // on what any given activity type means; whichever module owns a
    // Siri/Handoff continuation inspects userActivity.activityType itself.
    // See GLModule.h's +moduleHandleUserActivity:.
    return [GLModuleRegistry routeUserActivity:userActivity];
}

// iOS calls this to relaunch (or wake) the app when a background
// NSURLSession it owns has events waiting -- the Todos tab's offline write
// queue (Shared/GLTodoOutbox.h) drains through exactly this session so a
// swipe can finish sending hours later with the app not merely backgrounded
// but fully killed and relaunched. The completion handler is not called
// here: it MUST be held until GLTodoOutbox's session delegate has actually
// received every queued callback for this event, which is signalled by
// -URLSessionDidFinishEventsForBackgroundURLSession: on the outbox itself
// (see GLTodoOutbox.m) -- calling it early would let iOS suspend the app
// mid-delivery and drop callbacks silently.
- (void)application:(UIApplication *)application handleEventsForBackgroundURLSession:(NSString *)identifier completionHandler:(void (^)(void))completionHandler {
    if ([GLDropBackground ownsSessionIdentifier:identifier]) {
        // A share-extension /drop upload finished (or failed) after the
        // extension was gone. Reconnecting delivers its pending delegate
        // callbacks here, where a failure posts the "Upload failed" local
        // notification; the handler is called once they are all delivered.
        GLDropBackground.logHandler = ^(NSString *line) { NSLog(@"app: %@", line); };
        [GLDropBackground reconnectSessionWithIdentifier:identifier completionHandler:completionHandler];
        return;
    }
    if (![identifier isEqualToString:[GLTodoOutbox backgroundSessionIdentifier]]) {
        // Not a session this app owns any handling for -- nothing to hold
        // the completion handler open for.
        completionHandler();
        return;
    }
    // Touches +sharedOutbox now (cold relaunch case: nothing else has
    // touched it yet this process) so its background session -- same
    // identifier as `identifier` above -- exists and reconnects to the
    // pending events immediately, rather than lazily whenever some other
    // code path happens to open the Todos tab first.
    GLTodoOutbox *outbox = [GLTodoOutbox sharedOutbox];
    outbox.backgroundEventsCompletionHandler = completionHandler;
}

@end
