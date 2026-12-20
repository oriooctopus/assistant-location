#import "EsmeModule.h"

#import "EsmeViewController.h"
#import "GLDurableOutboxShared.h"
#import "GLEsmeReminderScheduling.h"
#import "GLModuleRegistry.h"
#import "SessionsModule.h"
#import "TodosModule.h"
#import <UserNotifications/UserNotifications.h>

// Broadcast when overland://esme/... arrives (the Due-clone reminder's link). See
// EsmeViewController's -init, which observes this the same way
// AutoJournalViewController observes GLJournalStartCapture/
// GLJournalStartTextEntry (AutoJournalModule.m's +moduleHandleURL: doc
// comment on why a plain NSNotification, not a stored reference, is the
// right handoff: this delegate has no reference to any view controller
// instance, only AutoJournalViewController's own -init registration does).
static NSString *const kEsmeStartCheckinNotification = @"GLEsmeStartCheckin";

// Same handoff for a tap on a per-feeling follow-up. The id itself is held in
// sPendingFeelingId (see +pendingFeelingId), not in the notification.
// Observed by EsmeViewController.
static NSString *const kEsmeOpenFeelingNotification = @"GLEsmeOpenFeeling";

static NSString *sPendingFeelingId;

// Set by +moduleHandleURL:, cleared once the page has run esmeOpenCheckin. On a
// cold launch the URL arrives before EsmeViewController/its web view exist, so
// the NSNotification alone would be lost.
static BOOL sPendingCheckin;

// UNUserNotificationCenter has exactly one delegate for the whole process,
// and this object is it. GLManager used to also assign itself at launch
// (after this module's hook, since the Tracker module launches later), which
// silently replaced this delegate and made reminder taps do nothing. Anything
// else that needs notification callbacks must coordinate through here, never
// by assigning .delegate itself.
@interface EsmeNotificationDelegate : NSObject <UNUserNotificationCenterDelegate>
@end

@implementation EsmeNotificationDelegate

// Fires when the user TAPS the notification -- foreground, background, or a
// cold launch from a terminated state all route through this one method, so
// "tap to open the check-in" needs no separate cold-launch handling. Posts a
// plain NSNotificationCenter notification rather than reaching into a view
// controller directly, since this delegate (owned by EsmeModule, see
// +moduleDidFinishLaunchingWithOptions: below) has no reference to one.
- (void)userNotificationCenter:(UNUserNotificationCenter *)center
 didReceiveNotificationResponse:(UNNotificationResponse *)response
          withCompletionHandler:(void (^)(void))completionHandler {
    NSString *requestIdentifier = response.notification.request.identifier;
    NSString *feelingId = [GLEsmeReminderScheduling feelingIdForIdentifier:requestIdentifier];
    if (feelingId) {
        [EsmeModule noteFeelingTapped:feelingId];
    }
    // APNs custom key from the todo-sorter Portuguese-practice job. Handled here
    // because this is the process's single notification delegate (see above).
    id practiceEntry = response.notification.request.content.userInfo[@"todoPractice"];
    if ([practiceEntry isKindOfClass:[NSString class]]) {
        [TodosModule openPracticeEntry:practiceEntry];
    }
    // Notify-session push (location-server/bin/session-reply-push.mjs): open that session's chat.
    id sessionChat = response.notification.request.content.userInfo[@"sessionChat"];
    if ([sessionChat isKindOfClass:[NSString class]]) {
        if ([response.actionIdentifier isEqualToString:EsmeActionStopNotify]) {
            // "Stop notifying" long-press action: bell off on the box, chat stays closed.
            [EsmeModule stopNotifyingSession:sessionChat];
        } else {
            [SessionsModule openSessionChat:sessionChat];
        }
    }
    completionHandler();
}

// Show every notification (Esme reminders, GLManager's local alerts, APNs
// pushes) as a banner while the app is in the foreground -- the behavior
// GLManager's delegate provided when it held this slot.
- (void)userNotificationCenter:(UNUserNotificationCenter *)center
       willPresentNotification:(UNNotification *)notification
         withCompletionHandler:(void (^)(UNNotificationPresentationOptions options))completionHandler {
    completionHandler(UNNotificationPresentationOptionList | UNNotificationPresentationOptionBanner);
}

@end

@implementation EsmeModule

// Registers this module with GLModuleRegistry as the runtime loads this
// class, before main() runs. See GLModuleRegistry.m and MODULES.md — every
// GLModule conformer needs this exact +load or it silently never gets a tab.
+ (void)load {
    [GLModuleRegistry registerModule:self];
}

+ (NSString *)moduleTitle { return @"Esme"; }

+ (UIImage *)moduleIcon { return [UIImage systemImageNamed:@"heart.text.square"]; }

// 650: Esme gave its visible-tab slot (50) to Growth and took Growth's old
// place in the More grid (see MODULES.md's order list and more.html's
// DEFAULT_ORDER). Visible tab bar is New Session | Events | Todos | Football.
+ (NSInteger)moduleOrder { return 650; }

+ (UIViewController *)makeViewController {
    return [[EsmeViewController alloc] init];
}

// UNUserNotificationCenter.delegate is a WEAK reference -- without a strong
// reference held somewhere for the life of the process, this object would be
// deallocated the instant +moduleDidFinishLaunchingWithOptions: returns,
// silently breaking notification-tap delivery (the delegate method would
// just never fire, with no error anywhere).
static EsmeNotificationDelegate *sNotificationDelegate;

// Category the notify-session push carries (aps.category, location-server/bin/session-reply-push.mjs).
NSString *const EsmeCategorySessionChat = @"SESSION_CHAT";
NSString *const EsmeActionStopNotify = @"STOP_NOTIFY";

+ (UNNotificationCategory *)sessionChatCategory {
    // No UNNotificationActionOptionForeground: the action runs in the background and the app does not open.
    UNNotificationAction *stop = [UNNotificationAction actionWithIdentifier:EsmeActionStopNotify
                                                                      title:@"Stop notifying"
                                                                    options:UNNotificationActionOptionNone];
    return [UNNotificationCategory categoryWithIdentifier:EsmeCategorySessionChat actions:@[stop]
                                        intentIdentifiers:@[] options:UNNotificationCategoryOptionNone];
}

// Durable: queued on disk before the request is sent, retried until the box answers 2xx.
+ (void)stopNotifyingSession:(NSString *)sessionId {
    NSString *encoded = [sessionId stringByAddingPercentEncodingWithAllowedCharacters:NSCharacterSet.URLPathAllowedCharacterSet];
    NSError *error = nil;
    NSString *itemID = [[GLDurableOutbox shared] enqueueKind:@"session-notify-off"
                                                        path:[NSString stringWithFormat:@"/sessions/%@/notify", encoded]
                                                     headers:@{@"Content-Type": @"application/json"}
                                                        body:[NSJSONSerialization dataWithJSONObject:@{@"on": @NO} options:0 error:nil]
                                                        meta:nil
                                                  keepResult:NO
                                            acceptedStatuses:nil
                                              retryTransient:YES
                                                       error:&error];
    NSAssert(itemID, @"stop-notify enqueue failed: %@", error);
    [GLDurableOutbox flushPendingUnderBackgroundTaskMinInterval:0];
}

// See GLModule.h / MODULES.md's "Optional hooks" section -- called once from
// application:didFinishLaunchingWithOptions:, before any tab is installed.
+ (void)moduleDidFinishLaunchingWithOptions:(nullable NSDictionary *)launchOptions {
    sNotificationDelegate = [EsmeNotificationDelegate new];
    [UNUserNotificationCenter currentNotificationCenter].delegate = sNotificationDelegate;
    // Nothing else in the Superapp registers categories; this call replaces the whole set, so merge here if one is ever added.
    [[UNUserNotificationCenter currentNotificationCenter] setNotificationCategories:[NSSet setWithObject:[self sessionChatCategory]]];

    // The daily check-in is now a Due reminder (overland://esme/checkin); drop
    // the local ones earlier builds scheduled.
    [self removeLegacyDailyReminders];
}

// One-time cleanup on every launch (cheap): removes all pending and delivered
// "EsmeDailyCheckin-*" requests plus the old fixed-time identifier.
+ (void)removeLegacyDailyReminders {
    UNUserNotificationCenter *center = [UNUserNotificationCenter currentNotificationCenter];
    BOOL (^isLegacy)(NSString *) = ^BOOL(NSString *identifier) {
        return [identifier hasPrefix:GLEsmeReminderIdentifierPrefix] ||
               [identifier isEqualToString:@"EsmeDailyCheckinReminder"];
    };
    [center getPendingNotificationRequestsWithCompletionHandler:^(NSArray<UNNotificationRequest *> *requests) {
        NSMutableArray<NSString *> *ids = [NSMutableArray array];
        for (UNNotificationRequest *r in requests) if (isLegacy(r.identifier)) [ids addObject:r.identifier];
        if (ids.count) [center removePendingNotificationRequestsWithIdentifiers:ids];
    }];
    [center getDeliveredNotificationsWithCompletionHandler:^(NSArray<UNNotification *> *notifications) {
        NSMutableArray<NSString *> *ids = [NSMutableArray array];
        for (UNNotification *n in notifications) if (isLegacy(n.request.identifier)) [ids addObject:n.request.identifier];
        if (ids.count) [center removeDeliveredNotificationsWithIdentifiers:ids];
    }];
}

// overland://esme/<anything>, the link on the Due-clone check-in reminder.
// Warm: the notification reaches EsmeViewController's observer. Cold: the view
// controller may not exist yet, so the pending flag lets it pick the request up
// (see +moduleDidInstallTabBarItemForViewController: and the VC's retry).
+ (BOOL)moduleHandleURL:(NSURL *)url {
    if (![url.scheme isEqualToString:@"overland"] || ![url.host isEqualToString:@"esme"]) return NO;
    sPendingCheckin = YES;
    [[NSNotificationCenter defaultCenter] postNotificationName:kEsmeStartCheckinNotification object:nil];
    return YES;
}

+ (BOOL)pendingCheckin { return sPendingCheckin; }

+ (void)clearPendingCheckin { sPendingCheckin = NO; }

+ (NSString *)pendingFeelingId { return sPendingFeelingId; }

+ (void)clearPendingFeelingId:(NSString *)feelingId {
    if ([sPendingFeelingId isEqualToString:feelingId]) sPendingFeelingId = nil;
}

+ (void)noteFeelingTapped:(NSString *)feelingId {
    sPendingFeelingId = [feelingId copy];
    [[NSNotificationCenter defaultCenter] postNotificationName:kEsmeOpenFeelingNotification object:nil];
}

// A cold-launch tap arrives before the tab bar (and so EsmeViewController and
// its observer) exists; replay it now that both do.
+ (void)moduleDidInstallTabBarItemForViewController:(UIViewController *)viewController
                                  inTabBarController:(UITabBarController *)tabs {
    if (sPendingFeelingId) {
        [[NSNotificationCenter defaultCenter] postNotificationName:kEsmeOpenFeelingNotification object:nil];
    }
    if (sPendingCheckin) {
        [[NSNotificationCenter defaultCenter] postNotificationName:kEsmeStartCheckinNotification object:nil];
    }
}

// One non-repeating notification per feeling, discreet by design: no body and
// nothing from the feeling text. Each pending feeling counts toward the 64
// pending cap.
+ (void)scheduleFeelingFollowUp:(NSString *)feelingId fireAt:(NSDate *)fireAt {
    NSDate *now = [NSDate date];
    if (![GLEsmeReminderScheduling feelingFireDateIfFuture:fireAt now:now]) return;

    UNMutableNotificationContent *content = [UNMutableNotificationContent new];
    content.title = @"Follow-up";
    content.sound = [UNNotificationSound defaultSound];
    content.userInfo = @{@"feelingId": feelingId};

    UNTimeIntervalNotificationTrigger *trigger =
        [UNTimeIntervalNotificationTrigger triggerWithTimeInterval:[fireAt timeIntervalSinceDate:now] repeats:NO];
    UNNotificationRequest *request =
        [UNNotificationRequest requestWithIdentifier:[GLEsmeReminderScheduling feelingIdentifierForFeelingId:feelingId]
                                              content:content
                                              trigger:trigger];
    [[UNUserNotificationCenter currentNotificationCenter] addNotificationRequest:request withCompletionHandler:nil];
}

+ (void)cancelFeelingFollowUp:(NSString *)feelingId {
    UNUserNotificationCenter *center = [UNUserNotificationCenter currentNotificationCenter];
    NSArray<NSString *> *ids = @[[GLEsmeReminderScheduling feelingIdentifierForFeelingId:feelingId]];
    [center removePendingNotificationRequestsWithIdentifiers:ids];
    [center removeDeliveredNotificationsWithIdentifiers:ids];
}

@end
