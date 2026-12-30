#import "GLVPNWifiAlert.h"

#import <Network/Network.h>
#import <UIKit/UIKit.h>
#import <UserNotifications/UserNotifications.h>
#import <arpa/inet.h>
#import <ifaddrs.h>
#import <net/if.h>
#import <netdb.h>
#import <unistd.h>

#import "GLManager.h"
#import "GLVPNWifiRule.h"

static NSInteger const kAttempts = 6;
static NSTimeInterval const kAttemptGap = 2;

static NSString *GLNumericAddress(const struct sockaddr *address) {
    char host[NI_MAXHOST];
    if (getnameinfo(address, address->sa_len, host, sizeof(host), NULL, 0, NI_NUMERICHOST) != 0) return nil;
    return @(host);
}

static NSDictionary<NSString *, NSArray<NSString *> *> *GLInterfaceAddresses(void) {
    NSMutableDictionary<NSString *, NSMutableArray<NSString *> *> *result = [NSMutableDictionary dictionary];
    struct ifaddrs *list = NULL;
    if (getifaddrs(&list) != 0) {
        NSLog(@"VPN alert: getifaddrs failed: %s", strerror(errno));
        return result;
    }
    for (struct ifaddrs *item = list; item; item = item->ifa_next) {
        if (!item->ifa_addr || !(item->ifa_flags & IFF_UP) || !(item->ifa_flags & IFF_RUNNING)) continue;
        if (item->ifa_addr->sa_family != AF_INET && item->ifa_addr->sa_family != AF_INET6) continue;
        NSString *address = GLNumericAddress(item->ifa_addr);
        if (!address) continue;
        NSString *name = @(item->ifa_name);
        if (!result[name]) result[name] = [NSMutableArray array];
        [result[name] addObject:address];
    }
    freeifaddrs(list);
    return result;
}

/// The local address the system picks for traffic to `remote`. Connecting a UDP socket only
/// looks up the route; nothing is sent.
static NSString *GLSourceAddress(const struct sockaddr *remote) {
    int fd = socket(remote->sa_family, SOCK_DGRAM, 0);
    if (fd < 0) return nil;
    NSString *result = nil;
    struct sockaddr_storage local;
    socklen_t length = sizeof(local);
    if (connect(fd, remote, remote->sa_len) == 0 && getsockname(fd, (struct sockaddr *)&local, &length) == 0) {
        result = GLNumericAddress((struct sockaddr *)&local);
    }
    close(fd);
    return result;
}

static NSString *GLInternetInterface(NSDictionary<NSString *, NSArray<NSString *> *> *addresses) {
    struct sockaddr_in v4 = {.sin_len = sizeof(v4), .sin_family = AF_INET, .sin_port = htons(53)};
    inet_pton(AF_INET, "1.1.1.1", &v4.sin_addr);
    struct sockaddr_in6 v6 = {.sin6_len = sizeof(v6), .sin6_family = AF_INET6, .sin6_port = htons(53)};
    inet_pton(AF_INET6, "2606:4700:4700::1111", &v6.sin6_addr);

    // IPv4 first; IPv6 covers networks that have no IPv4 at all.
    NSString *source = GLSourceAddress((struct sockaddr *)&v4) ?: GLSourceAddress((struct sockaddr *)&v6);
    if (!source) return nil;
    for (NSString *name in addresses) {
        if ([addresses[name] containsObject:source]) return name;
    }
    return nil;
}

@implementation GLVPNWifiAlert

static nw_path_monitor_t sMonitor;

+ (void)load {
    NSNotificationCenter *center = [NSNotificationCenter defaultCenter];
    for (NSNotificationName name in @[GLNewDataNotification, UIApplicationDidBecomeActiveNotification]) {
        [center addObserverForName:name object:nil queue:[NSOperationQueue mainQueue] usingBlock:^(NSNotification *note) {
            [self check];
        }];
    }
    [center addObserverForName:UIApplicationDidFinishLaunchingNotification object:nil queue:nil usingBlock:^(NSNotification *note) {
        sMonitor = nw_path_monitor_create();
        nw_path_monitor_set_queue(sMonitor, dispatch_get_main_queue());
        nw_path_monitor_set_update_handler(sMonitor, ^(nw_path_t path) {
            [self check];
        });
        nw_path_monitor_start(sMonitor);
    }];
}

+ (void)check {
    [self checkWithPosted:nil alerting:NULL];
}

/// Main queue only, so two wakes can't both decide to alert. Returns whether the phone is on both.
/// When this check alerts, `alerting` is set and `posted` follows on the main queue (nil error = posted).
+ (BOOL)checkWithPosted:(nullable void (^)(NSError *_Nullable error))posted alerting:(nullable BOOL *)alerting {
    NSDictionary *addresses = GLInterfaceAddresses();
    NSString *route = GLInternetInterface(addresses);
    BOOL onBoth = [GLVPNWifiRule isOnVPNAndWifiWithRoute:route addresses:addresses];
    NSUserDefaults *defaults = [NSUserDefaults standardUserDefaults];
    if (![GLVPNWifiRule shouldAlertForState:onBoth defaults:defaults now:NSDate.date.timeIntervalSince1970]) return onBoth;
    if (alerting) *alerting = YES;

    UNMutableNotificationContent *content = [UNMutableNotificationContent new];
    content.title = @"Windscribe is on";
    content.body = @"You're on WiFi.";
    content.sound = [UNNotificationSound defaultSound];
    UNNotificationRequest *request = [UNNotificationRequest requestWithIdentifier:@"GLVPNWifiAlert" content:content trigger:nil];
    [[UNUserNotificationCenter currentNotificationCenter] addNotificationRequest:request withCompletionHandler:^(NSError *error) {
        dispatch_async(dispatch_get_main_queue(), ^{
            if (error) {
                NSLog(@"VPN alert: notification failed: %@", error);
                [GLVPNWifiRule alertFailedInDefaults:defaults];
            }
            if (posted) posted(error);
        });
    }];
    return onBoth;
}

+ (void)checkWithRetryCompletion:(void (^)(NSString *))completion {
    dispatch_async(dispatch_get_main_queue(), ^{
        [self attempt:1 completion:completion];
    });
}

+ (void)attempt:(NSInteger)attempt completion:(void (^)(NSString *))completion {
    BOOL alerting = NO;
    BOOL onBoth = [self checkWithPosted:^(NSError *error) {
        completion(error ? [NSString stringWithFormat:@"Notification failed: %@", error.localizedDescription]
                         : @"On VPN and WiFi: notified");
    } alerting:&alerting];
    if (alerting) return;
    if (onBoth) {
        completion(@"On VPN and WiFi: already notified");
    } else if (attempt == kAttempts) {
        completion(@"Not on VPN and WiFi");
    } else {
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(kAttemptGap * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
            [self attempt:attempt + 1 completion:completion];
        });
    }
}

@end
