#import <UIKit/UIKit.h>

/// Full-screen WKWebView hosting the bundled Tasks web UI (web/index.html). The page owns all UI, data
/// and its own offline queue; this controller only gives it the server URL + token, tells it it is
/// running in the phone shell, and relays the widget snapshot and background outbox to TasksCloneStateStore.
@interface TasksCloneViewController : UIViewController

/// tasksclone://task/<id> or tasksclone://list/<id>: `kind` is "task" or "list". Queued until the page
/// has loaded on a cold launch.
- (void)openTarget:(NSString *)kind identifier:(NSString *)identifier;
/// The app came back to the foreground: edits made from the widget are sent, then the page re-syncs.
- (void)appDidForeground;

@end
