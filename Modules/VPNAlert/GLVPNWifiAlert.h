#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/// Notifies once when the phone is on WiFi with a VPN other than Tailscale (Windscribe).
/// Checks on every location wake, on foreground, on network changes while the app is running,
/// and from the "Check VPN on WiFi" Shortcuts action.
@interface GLVPNWifiAlert : NSObject

/// Checks now, retrying for ~10 s because a VPN can still be connecting when the automation fires.
/// `completion` gets a one-line result on the main queue.
+ (void)checkWithRetryCompletion:(void (^)(NSString *result))completion NS_SWIFT_NAME(check(completion:));

@end

NS_ASSUME_NONNULL_END
