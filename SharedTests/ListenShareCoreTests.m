#import <XCTest/XCTest.h>
#import "ListenShareCore.h"

@interface ListenShareCoreTests : XCTestCase
@end

@implementation ListenShareCoreTests

#define U(s) [NSURL URLWithString:s]

- (void)testYouTubeTextShareYieldsItsLink {
    XCTAssertEqualObjects([ListenShareCore firstWebURLInText:@"Check this out https://youtu.be/x"], U(@"https://youtu.be/x"));
    XCTAssertEqualObjects([ListenShareCore firstWebURLInText:@"Title\nhttps://youtu.be/abc?si=q\nmore"], U(@"https://youtu.be/abc?si=q"));
}

- (void)testBareURLAndTrailingPunctuation {
    XCTAssertEqualObjects([ListenShareCore firstWebURLInText:@"https://example.com/a"], U(@"https://example.com/a"));
    XCTAssertEqualObjects([ListenShareCore firstWebURLInText:@"see (https://example.com/a)."], U(@"https://example.com/a"));
}

- (void)testFirstLinkWins {
    XCTAssertEqualObjects([ListenShareCore firstWebURLInText:@"http://a.example/1 and https://b.example/2"], U(@"http://a.example/1"));
}

- (void)testNoURLYieldsNil {
    XCTAssertNil([ListenShareCore firstWebURLInText:@"just words, no link"]);
    XCTAssertNil([ListenShareCore firstWebURLInText:@"www.example.com without a scheme"]);
    XCTAssertNil([ListenShareCore firstWebURLInText:@""]);
    XCTAssertNil([ListenShareCore firstWebURLInText:nil]);
}

- (void)testFileAndOtherSchemesRejected {
    XCTAssertNil([ListenShareCore webURLFromURL:U(@"file:///private/var/mobile/a.pdf")]);
    XCTAssertNil([ListenShareCore webURLFromURL:U(@"mailto:a@b.example")]);
    XCTAssertNil([ListenShareCore webURLFromURL:nil]);
    XCTAssertNil([ListenShareCore firstWebURLInText:@"file:///private/var/mobile/a.pdf"]);
    XCTAssertEqualObjects([ListenShareCore webURLFromURL:U(@"https://youtu.be/x")], U(@"https://youtu.be/x"));
}

- (void)testBaseURLMirrorsTheApp {
    XCTAssertEqualObjects([ListenShareCore baseURLWithBakedBaseURL:@"" bakedHost:@"box.example" port:9315], U(@"https://box.example:9315/"));
    XCTAssertEqualObjects([ListenShareCore baseURLWithBakedBaseURL:@"https://g.example/listen/" bakedHost:@"box.example" port:9315], U(@"https://g.example/listen/"));
    XCTAssertEqualObjects([ListenShareCore baseURLWithBakedBaseURL:@"https://g.example/listen" bakedHost:@"x" port:1], U(@"https://g.example/listen/"));
    XCTAssertNil([ListenShareCore baseURLWithBakedBaseURL:@"" bakedHost:@"NO_HOST_BAKED_IN" port:9315]);
}

- (void)testImportRequest {
    NSError *err = nil;
    NSURLRequest *r = [ListenShareCore importRequestForURL:U(@"https://youtu.be/x") opId:@"op-1" bakedBaseURL:@""
                                                 bakedHost:@"box.example" port:9315 guestCookie:@"" error:&err];
    XCTAssertNil(err);
    XCTAssertEqualObjects(r.URL, U(@"https://box.example:9315/api/items"));
    XCTAssertEqualObjects(r.HTTPMethod, @"POST");
    XCTAssertEqualObjects([r valueForHTTPHeaderField:@"Content-Type"], @"application/json");
    XCTAssertNil([r valueForHTTPHeaderField:@"Cookie"]);
    XCTAssertEqualObjects([NSJSONSerialization JSONObjectWithData:r.HTTPBody options:0 error:nil],
                          (@{@"url": @"https://youtu.be/x", @"opId": @"op-1", @"notifyWhenReady": @YES}));
}

- (void)testGuestRequestCarriesTheCookieAndBasePath {
    NSURLRequest *r = [ListenShareCore importRequestForURL:U(@"https://youtu.be/x") opId:@"op-2"
                                              bakedBaseURL:@"https://g.example/listen/" bakedHost:@"h" port:1
                                               guestCookie:@"sekret" error:nil];
    XCTAssertEqualObjects(r.URL, U(@"https://g.example/listen/api/items"));
    XCTAssertEqualObjects([r valueForHTTPHeaderField:@"Cookie"], @"listen_guest=sekret");
}

- (void)testUnbakedBuildFailsLoudly {
    NSError *err = nil;
    XCTAssertNil([ListenShareCore importRequestForURL:U(@"https://youtu.be/x") opId:@"o" bakedBaseURL:@""
                                            bakedHost:@"NO_HOST_BAKED_IN" port:9315 guestCookie:@"" error:&err]);
    XCTAssertNotNil(err.localizedDescription);
}

- (void)testFailureText {
    NSURL *u = U(@"https://box.example/api/items");
    NSHTTPURLResponse *ok = [[NSHTTPURLResponse alloc] initWithURL:u statusCode:200 HTTPVersion:nil headerFields:nil];
    NSHTTPURLResponse *bad = [[NSHTTPURLResponse alloc] initWithURL:u statusCode:400 HTTPVersion:nil headerFields:nil];
    NSHTTPURLResponse *down = [[NSHTTPURLResponse alloc] initWithURL:u statusCode:502 HTTPVersion:nil headerFields:nil];
    XCTAssertNil([ListenShareCore failureForResponse:ok data:[@"{\"id\":\"abc\",\"status\":\"queued\"}" dataUsingEncoding:NSUTF8StringEncoding] error:nil]);
    XCTAssertNotNil([ListenShareCore failureForResponse:ok data:[@"{}" dataUsingEncoding:NSUTF8StringEncoding] error:nil]);
    XCTAssertEqualObjects([ListenShareCore failureForResponse:bad data:[@"{\"error\":\"url must be http(s)\"}" dataUsingEncoding:NSUTF8StringEncoding] error:nil], @"url must be http(s)");
    XCTAssertEqualObjects([ListenShareCore failureForResponse:down data:[@"<html>" dataUsingEncoding:NSUTF8StringEncoding] error:nil], @"The server answered 502.");
    NSError *net = [NSError errorWithDomain:NSURLErrorDomain code:NSURLErrorNotConnectedToInternet userInfo:@{NSLocalizedDescriptionKey: @"offline"}];
    XCTAssertEqualObjects([ListenShareCore failureForResponse:nil data:nil error:net], @"offline");
}

- (void)testStatusRequestWatchesTheItem {
    NSURLRequest *r = [ListenShareCore statusRequestForItemId:@"abcdef123456" bakedBaseURL:@"" bakedHost:@"box.example" port:9315 guestCookie:@"tok"];
    XCTAssertEqualObjects(r.URL, U(@"https://box.example:9315/api/items/abcdef123456?watching=1"));
    XCTAssertEqualObjects(r.HTTPMethod, @"GET");
    XCTAssertEqualObjects([r valueForHTTPHeaderField:@"Cookie"], @"listen_guest=tok");
    XCTAssertNil([ListenShareCore statusRequestForItemId:@"abcdef123456" bakedBaseURL:@"" bakedHost:@"NO_HOST_BAKED_IN" port:9315 guestCookie:@""]);
}

- (void)testItemIdFromCreateReply {
    XCTAssertEqualObjects([ListenShareCore itemIdFromCreateReply:[@"{\"id\":\"abcdef123456\",\"status\":\"queued\"}" dataUsingEncoding:NSUTF8StringEncoding]], @"abcdef123456");
    XCTAssertNil([ListenShareCore itemIdFromCreateReply:[@"{\"status\":\"queued\"}" dataUsingEncoding:NSUTF8StringEncoding]]);
    XCTAssertNil([ListenShareCore itemIdFromCreateReply:nil]);
}

- (void)testStatusLabels {
    XCTAssertEqualObjects([ListenShareCore labelForItemStatus:@"queued"], @"Queued");
    XCTAssertEqualObjects([ListenShareCore labelForItemStatus:@"transcribing"], @"Transcribing");
    XCTAssertEqualObjects([ListenShareCore labelForItemStatus:@"enriching"], @"Writing clear versions");
    XCTAssertEqualObjects([ListenShareCore labelForItemStatus:@"tts"], @"Generating audio");
    XCTAssertEqualObjects([ListenShareCore labelForItemStatus:@"ready"], @"Ready");
    XCTAssertEqualObjects([ListenShareCore labelForItemStatus:@"failed"], @"Failed");
    XCTAssertEqualObjects([ListenShareCore labelForItemStatus:@"mystery"], @"mystery");
}

- (void)testDeepLinkUsesTheHostBundleId {
    XCTAssertEqualObjects([ListenShareCore hostBundleIdForExtensionBundleId:@"com.oliverullman.listen.share"], @"com.oliverullman.listen");
    XCTAssertEqualObjects([ListenShareCore deepLinkForItemId:@"abcdef123456" extensionBundleId:@"com.oliverullman.listen.share"],
                          U(@"com.oliverullman.listen://item/abcdef123456"));
    // The guest copy is a second app: its link carries its own bundle id.
    XCTAssertEqualObjects([ListenShareCore deepLinkForItemId:@"abcdef123456" extensionBundleId:@"com.oliverullman.listen.guest.share"],
                          U(@"com.oliverullman.listen.guest://item/abcdef123456"));
}

- (void)testDeepLinkRefusesABadItemId {
    XCTAssertNil([ListenShareCore deepLinkForItemId:@"short" extensionBundleId:@"com.x.listen.share"]);
    XCTAssertNil([ListenShareCore deepLinkForItemId:@"../../etc/passwd" extensionBundleId:@"com.x.listen.share"]);
    XCTAssertNil([ListenShareCore deepLinkForItemId:@"" extensionBundleId:@"com.x.listen.share"]);
}

@end
