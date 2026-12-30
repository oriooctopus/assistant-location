// The Settings "US" switch: which shortcut runs, and how the URL is built.
#import <XCTest/XCTest.h>
#import "GLUSShortcut.h"

@interface GLUSShortcutTests : XCTestCase
@end

@implementation GLUSShortcutTests

- (NSDictionary<NSString *, NSString *> *)queryOf:(NSURL *)url {
    NSMutableDictionary *query = [NSMutableDictionary dictionary];
    for (NSURLQueryItem *item in [NSURLComponents componentsWithURL:url resolvingAgainstBaseURL:NO].queryItems) {
        query[item.name] = item.value;
    }
    return query;
}

- (void)testRunsTheFixedShortcutNames {
    NSURL *on = [GLUSShortcut runURLForOn:YES];
    NSURL *off = [GLUSShortcut runURLForOn:NO];
    XCTAssertEqualObjects([self queryOf:on][@"name"], @"US on");
    XCTAssertEqualObjects([self queryOf:off][@"name"], @"US off");
    XCTAssertTrue([on.absoluteString hasPrefix:@"shortcuts://x-callback-url/run-shortcut?"], @"%@", on);
    XCTAssertTrue([on.absoluteString containsString:@"name=US%20on&"], @"%@", on);
}

- (void)testEveryCallbackComesBackToAHostNoModuleClaims {
    NSDictionary *query = [self queryOf:[GLUSShortcut runURLForOn:YES]];
    for (NSString *key in @[@"x-success", @"x-cancel", @"x-error"]) {
        NSURL *callback = [NSURL URLWithString:query[key]];
        XCTAssertEqualObjects(callback.scheme, @"overland", @"%@", key);
        XCTAssertEqualObjects(callback.host, @"us-shortcut", @"%@", key);
    }
}

@end
