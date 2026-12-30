// "Windscribe on while on WiFi" alert: which network states count, and once per stretch.
#import <XCTest/XCTest.h>
#import "GLVPNWifiRule.h"

@interface GLVPNWifiRuleTests : XCTestCase
@property (nonatomic, strong) NSUserDefaults *defaults;
@end

@implementation GLVPNWifiRuleTests

- (void)setUp {
    NSString *suite = [@"GLVPNWifiRuleTests." stringByAppendingString:NSUUID.UUID.UUIDString];
    self.defaults = [[NSUserDefaults alloc] initWithSuiteName:suite];
}

- (BOOL)route:(NSString *)route wifi:(NSArray *)wifi tunnel:(NSArray *)tunnel {
    NSMutableDictionary *addresses = [@{@"en0": wifi, @"pdp_ip0": @[@"10.20.30.40"]} mutableCopy];
    if (route && !addresses[route]) addresses[route] = tunnel;
    return [GLVPNWifiRule isOnVPNAndWifiWithRoute:route addresses:addresses];
}

- (void)testWindscribeOnWifi {
    // Windscribe can use the same 100.64/10 IPv4 range as Tailscale.
    XCTAssertTrue([self route:@"utun4" wifi:@[@"192.168.1.20"] tunnel:@[@"100.64.12.3"]]);
    XCTAssertTrue([self route:@"ipsec0" wifi:@[@"192.168.1.20"] tunnel:@[@"10.120.0.5"]]);
}

- (void)testTailscaleDoesNotCount {
    // Exit node: traffic does leave by Tailscale's tunnel.
    NSArray *tailscale = @[@"100.100.1.2", @"fd7a:115c:a1e0::1234:5678"];
    XCTAssertFalse([self route:@"utun4" wifi:@[@"192.168.1.20"] tunnel:tailscale]);
    // No exit node: the tunnel exists but internet traffic uses WiFi.
    NSDictionary *addresses = @{@"en0": @[@"192.168.1.20"], @"utun4": tailscale};
    XCTAssertFalse([GLVPNWifiRule isOnVPNAndWifiWithRoute:@"en0" addresses:addresses]);
}

- (void)testWifiCallingTunnelDoesNotCount {
    NSDictionary *addresses = @{@"en0": @[@"192.168.1.20"], @"ipsec1": @[@"2607:fb90::1"]};
    XCTAssertFalse([GLVPNWifiRule isOnVPNAndWifiWithRoute:@"en0" addresses:addresses]);
}

- (void)testVPNWithoutWifiDoesNotCount {
    XCTAssertFalse([self route:@"utun4" wifi:@[] tunnel:@[@"100.64.12.3"]]);
    NSArray *linkLocal = @[@"fe80::1%en0", @"169.254.3.4"];
    XCTAssertFalse([self route:@"utun4" wifi:linkLocal tunnel:@[@"100.64.12.3"]]);
}

- (void)testOffline {
    XCTAssertFalse([self route:nil wifi:@[@"192.168.1.20"] tunnel:@[]]);
}

- (BOOL)observe:(BOOL)onBoth at:(NSTimeInterval)now {
    return [GLVPNWifiRule shouldAlertForState:onBoth defaults:self.defaults now:now];
}

- (void)testAlertsOncePerStretch {
    XCTAssertFalse([self observe:NO at:1000]);
    XCTAssertTrue([self observe:YES at:1010]);
    XCTAssertFalse([self observe:YES at:1020]);
    XCTAssertFalse([self observe:YES at:1000 + 86400]);
}

- (void)testReconnectDoesNotAlertAgain {
    XCTAssertTrue([self observe:YES at:1000]);
    XCTAssertFalse([self observe:NO at:1100]);
    XCTAssertFalse([self observe:YES at:1160]);
    // The short gap must not count towards a later one.
    XCTAssertFalse([self observe:NO at:1500]);
    XCTAssertFalse([self observe:YES at:1560]);
}

- (void)testAlertsAgainAfterFiveMinutesOff {
    XCTAssertTrue([self observe:YES at:1000]);
    XCTAssertFalse([self observe:NO at:1100]);
    XCTAssertFalse([self observe:NO at:1300]);
    XCTAssertTrue([self observe:YES at:1400]);
}

- (void)testFailedNotificationIsTriedAgain {
    XCTAssertTrue([self observe:YES at:1000]);
    [GLVPNWifiRule alertFailedInDefaults:self.defaults];
    XCTAssertTrue([self observe:YES at:1010]);
}

@end
