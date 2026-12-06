// Proves the Listen share extension's NSExtensionActivationRule (ListenShare/Info.plist) offers the sheet for web
// URLs and plain text and hides it for file URLs and images. Same real-plist, real-shape evaluation as
// GLShareActivationRuleTests: an object whose only key is "extensionItems", no substitution variables.
#import <XCTest/XCTest.h>

@interface GLListenShareActivationRuleTests : XCTestCase
@property(nonatomic, strong) NSPredicate *rule;
@end

@implementation GLListenShareActivationRuleTests

- (void)setUp {
    NSString *here = [@(__FILE__) stringByDeletingLastPathComponent];
    NSString *path = [[here stringByAppendingPathComponent:@"../ListenShare/Info.plist"] stringByStandardizingPath];
    NSDictionary *plist = [NSDictionary dictionaryWithContentsOfFile:path];
    XCTAssertNotNil(plist, @"could not read %@", path);
    XCTAssertEqualObjects(plist[@"NSExtension"][@"NSExtensionPointIdentifier"], @"com.apple.share-services");
    NSString *format = plist[@"NSExtension"][@"NSExtensionAttributes"][@"NSExtensionActivationRule"];
    XCTAssertTrue([format isKindOfClass:[NSString class]], @"activation rule must be the predicate-string form, got %@", format);
    self.rule = [NSPredicate predicateWithFormat:format];
}

- (NSItemProvider *)providerWithTypes:(NSArray<NSString *> *)types {
    NSItemProvider *provider = [[NSItemProvider alloc] init];
    for (NSString *type in types) {
        [provider registerDataRepresentationForTypeIdentifier:type
                                                    visibility:NSItemProviderRepresentationVisibilityAll
                                                   loadHandler:^NSProgress *(void (^done)(NSData *, NSError *)) {
            done([NSData data], nil);
            return nil;
        }];
    }
    return provider;
}

- (BOOL)offersAttachments:(NSArray<NSItemProvider *> *)attachments {
    NSExtensionItem *item = [[NSExtensionItem alloc] init];
    item.attachments = attachments;
    return [self.rule evaluateWithObject:@{@"extensionItems" : @[ item ]}];
}

- (void)testOffersWebURLsAndTextOnly {
    NSDictionary<NSArray<NSString *> *, NSNumber *> *cases = @{
        @[ @"public.url" ] : @YES,
        @[ @"public.plain-text" ] : @YES,
        @[ @"public.url", @"public.plain-text" ] : @YES,
        @[ @"public.utf8-plain-text" ] : @YES,
        @[ @"public.file-url" ] : @NO,
        @[ @"public.file-url", @"public.plain-text" ] : @NO,
        @[ @"public.jpeg" ] : @NO,
        @[ @"com.adobe.pdf" ] : @NO,
        @[ @"com.apple.m4a-audio" ] : @NO,
    };
    [cases enumerateKeysAndObjectsUsingBlock:^(NSArray<NSString *> *types, NSNumber *offered, BOOL *stop) {
        XCTAssertEqual([self offersAttachments:@[ [self providerWithTypes:types] ]], offered.boolValue, @"rule for %@", types);
    }];
}

- (void)testOffersAMixOfLinkAndPhoto {
    XCTAssertTrue(([self offersAttachments:@[ [self providerWithTypes:@[ @"public.jpeg" ]],
                                              [self providerWithTypes:@[ @"public.url" ]] ]]));
}

- (void)testRefusesAnEmptyShare {
    XCTAssertFalse([self offersAttachments:@[]]);
}

@end
