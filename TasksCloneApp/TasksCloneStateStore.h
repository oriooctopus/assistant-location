#import <Foundation/Foundation.h>

/// The native side of the Tasks app's offline machinery. The page (web/) owns the task data, in its own
/// IndexedDB; this class holds only what has to outlive or leave the page:
///   - the widget's data: three shared keychain items the widget extension reads (a shared keychain
///     group, as Lists and Quotes do, needs no portal step): "snapshot" (open tasks), "config" (server
///     URL + token, so the widget can send its own edits) and "widgetops" (edits made from the widget);
///   - a GLDurableOutbox of POST /api/sync requests, drained by native whenever the app runs, so ops
///     reach the server even when the page is suspended. The server remembers every opId, so an op sent
///     both by the page and from here is applied once.
@interface TasksCloneStateStore : NSObject

/// Writes the widget snapshot from the page's {lists, tasks}, minus tasks the widget completed that the
/// page has not caught up with yet; drops widget edits the page has caught up with; writes the widget
/// config; reloads widget timelines. NO with *error on the first failure; never raises.
- (BOOL)saveSnapshot:(NSDictionary *)snapshot error:(NSError **)error;

/// Queues the page's ops (each {opId, ts, type, ...}) in the durable outbox, skipping any already
/// queued, and flushes. `done` (main queue) runs when the flush pass is over. NO with *error when an op
/// could not be written to disk.
- (BOOL)handoffOps:(NSArray<NSDictionary *> *)ops error:(NSError **)error done:(void (^)(void))done;

/// Moves edits made from the widget into the durable outbox and flushes. `done` (main queue) runs
/// when the flush pass is over, whether or not anything was queued.
- (BOOL)drainWidgetOpsError:(NSError **)error done:(void (^)(void))done;

/// The widget's view of `snapshot` after removing completed-by-widget task ids. Exposed for tests.
+ (NSDictionary *)widgetSnapshotFromPageSnapshot:(NSDictionary *)snapshot hiddenTaskIds:(NSSet<NSString *> *)hidden error:(NSError **)error;

@end
