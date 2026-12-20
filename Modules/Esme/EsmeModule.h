// Esme micro app. See MODULES.md at the repo root.
//
// A private relationship check-in journal (Oliver's own use, tracking
// how he feels day to day). Thin web wrapper like Finances -- see
// EsmeViewController.m -- plus the overland://esme/... deep link (this file) that a Due reminder uses
// to open the web app's check-in flow.

#import <Foundation/Foundation.h>
#import <UserNotifications/UserNotifications.h>
#import "GLModule.h"

NS_ASSUME_NONNULL_BEGIN

extern NSString *const EsmeCategorySessionChat;
extern NSString *const EsmeActionStopNotify;

@interface EsmeModule : NSObject <GLModule>
/// The SESSION_CHAT category (one "Stop notifying" background action) the notify-session push carries.
+ (UNNotificationCategory *)sessionChatCategory;
/// Queues POST /sessions/<id>/notify {on:false} in the durable outbox and flushes it.
+ (void)stopNotifyingSession:(NSString *)sessionId;

/// True from an overland://esme/... URL until the page has run esmeOpenCheckin
/// (the cold-launch handoff; see EsmeViewController).
+ (BOOL)pendingCheckin;
+ (void)clearPendingCheckin;

/// Called (via GLWebBridge `esmeFeelingSchedule`, params already validated)
/// to schedule the discreet follow-up for `feelingId` at `fireAt`. Replaces an
/// earlier one for the same id; schedules nothing when `fireAt` is past.
+ (void)scheduleFeelingFollowUp:(NSString *)feelingId fireAt:(NSDate *)fireAt;

/// Called (via GLWebBridge `esmeFeelingCancel`) to drop the pending and
/// delivered follow-up for `feelingId`.
+ (void)cancelFeelingFollowUp:(NSString *)feelingId;

/// A tapped feeling follow-up whose id has not yet been delivered to the page.
/// On a cold launch the notification delegate fires before EsmeViewController
/// exists (tab bar not installed yet), so the id waits here; the view
/// controller reads it, delivers it once the page defines esmeOpenFeeling, and
/// clears it. One slot, latest tap wins.
+ (nullable NSString *)pendingFeelingId;
+ (void)clearPendingFeelingId:(NSString *)feelingId;

/// Called by the notification delegate when a feeling follow-up is tapped.
+ (void)noteFeelingTapped:(NSString *)feelingId;
@end

NS_ASSUME_NONNULL_END
