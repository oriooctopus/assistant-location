#import "GLVPNWifiRule.h"

static NSString *const kAlerted = @"GLVPNWifiAlerted";
static NSString *const kOffSince = @"GLVPNWifiOffSince";
static NSTimeInterval const kRearmSeconds = 5 * 60;

@implementation GLVPNWifiRule

+ (BOOL)isOnVPNAndWifiWithRoute:(NSString *)route
                      addresses:(NSDictionary<NSString *, NSArray<NSString *> *> *)addresses {
    BOOL wifi = NO;
    for (NSString *address in addresses[@"en0"]) {
        // Link-local addresses exist on en0 with no network joined.
        if (![address hasPrefix:@"fe80:"] && ![address hasPrefix:@"169.254."]) wifi = YES;
    }
    if (!wifi || !route) return NO;

    BOOL tunnel = NO;
    for (NSString *prefix in @[@"utun", @"ipsec", @"ppp", @"tun", @"tap"]) {
        if ([route hasPrefix:prefix]) tunnel = YES;
    }
    if (!tunnel) return NO;

    // Every Tailscale node has an address in this range. Its IPv4 range (100.64/10) is shared
    // with other VPNs, so it can't be used to tell them apart.
    for (NSString *address in addresses[route]) {
        if ([address hasPrefix:@"fd7a:115c:a1e0:"]) return NO;
    }
    return YES;
}

+ (BOOL)shouldAlertForState:(BOOL)onBoth defaults:(NSUserDefaults *)defaults now:(NSTimeInterval)now {
    NSNumber *offSince = [defaults objectForKey:kOffSince];
    if (!onBoth) {
        if (!offSince) [defaults setDouble:now forKey:kOffSince];
        return NO;
    }
    [defaults removeObjectForKey:kOffSince];
    BOOL rearmed = offSince && now - offSince.doubleValue >= kRearmSeconds;
    if ([defaults boolForKey:kAlerted] && !rearmed) return NO;
    [defaults setBool:YES forKey:kAlerted];
    return YES;
}

+ (void)alertFailedInDefaults:(NSUserDefaults *)defaults {
    [defaults removeObjectForKey:kAlerted];
}

@end
