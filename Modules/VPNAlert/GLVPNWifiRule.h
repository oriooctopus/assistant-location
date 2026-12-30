#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/// The decision half of the "VPN on while on WiFi" alert: plain values in, answer out.
@interface GLVPNWifiRule : NSObject

/// YES when WiFi is up and internet traffic leaves through a VPN tunnel that isn't Tailscale's.
/// `addresses` maps interface name -> its IP address strings; `route` is the interface that
/// traffic to a public address leaves by (nil when there is no route).
+ (BOOL)isOnVPNAndWifiWithRoute:(nullable NSString *)route
                      addresses:(NSDictionary<NSString *, NSArray<NSString *> *> *)addresses;

/// Records this observation and returns YES when it should alert: once per stretch of being on
/// both, re-armed only after 5 minutes of not being on both (a VPN reconnect is not a new stretch).
+ (BOOL)shouldAlertForState:(BOOL)onBoth defaults:(NSUserDefaults *)defaults now:(NSTimeInterval)now;

/// Undoes the "already alerted" mark when the notification could not be posted.
+ (void)alertFailedInDefaults:(NSUserDefaults *)defaults;

@end

NS_ASSUME_NONNULL_END
