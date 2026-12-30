// The URL behind the Settings page's "US" switch (bridge method
// `runUSShortcut`). Kept apart from GLWebBridge.m, and Foundation-only, so
// SharedTests can compile it without the app.
#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

@interface GLUSShortcut : NSObject
/// shortcuts://x-callback-url/run-shortcut for "US on" or "US off". The two
/// names are fixed here: the page only ever chooses between them, so no page
/// content can run some other shortcut on the phone.
+ (NSURL *)runURLForOn:(BOOL)on;
@end

NS_ASSUME_NONNULL_END
