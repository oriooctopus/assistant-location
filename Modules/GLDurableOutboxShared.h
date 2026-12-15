// The app-wide outbox (Application Support/DurableOutbox, real box URL and
// token). Separate from GLDurableOutbox.h because it needs BakedConfig, which
// SharedTests cannot compile.

#import "GLDurableOutbox.h"

NS_ASSUME_NONNULL_BEGIN

@interface GLDurableOutbox (Shared)
/// First call creates the outbox, drains it, and subscribes to app-active so
/// every foreground drains it again.
+ (GLDurableOutbox *)shared;
/// If any item is pending, flushes it under a UIApplication background task (ended on completion or expiry), so a
/// recording queued just before the app was left still reaches the box. Also runs on every app-background
/// notification. `minInterval` > 0 skips the call when the last one started less than that many seconds ago
/// (for the background location callbacks); 0 always runs.
+ (void)flushPendingUnderBackgroundTaskMinInterval:(NSTimeInterval)minInterval;
@end

NS_ASSUME_NONNULL_END
