// Declarative config of the Tasks app and its widget, read from the real files in the checkout (a
// host-less logic test has no app bundle): the URL scheme and keychain group the widget hand-off depends
// on, the identifiers that must agree between the project, the Fastfile and the workflow, and that
// every native file is wired into the Xcode project. A mismatch in any of these only shows on a
// device after a metered CI build, so they are pinned here. The widget and its intent are Swift and
// SharedTests is Objective-C only, so their logic is not covered here.
#import <XCTest/XCTest.h>

@interface TasksCloneConfigTests : XCTestCase
@property (nonatomic, copy) NSString *root;
@end

@implementation TasksCloneConfigTests

- (void)setUp {
    self.root = [[[@(__FILE__) stringByDeletingLastPathComponent] stringByAppendingPathComponent:@".."] stringByStandardizingPath];
}

- (NSString *)text:(NSString *)relativePath {
    NSError *error = nil;
    NSString *s = [NSString stringWithContentsOfFile:[self.root stringByAppendingPathComponent:relativePath] encoding:NSUTF8StringEncoding error:&error];
    XCTAssertNotNil(s, @"%@: %@", relativePath, error);
    return s ?: @"";
}

- (NSDictionary *)plist:(NSString *)relativePath {
    NSDictionary *d = [NSDictionary dictionaryWithContentsOfFile:[self.root stringByAppendingPathComponent:relativePath]];
    XCTAssertNotNil(d, @"could not read %@", relativePath);
    return d;
}

- (void)testAppInfoPlistDeclaresTheTasksUrlSchemeTheWidgetOpens {
    NSDictionary *plist = [self plist:@"TasksCloneApp/Info.plist"];
    XCTAssertEqualObjects(plist[@"CFBundleDisplayName"], @"Tasks");
    XCTAssertEqualObjects(plist[@"CFBundlePackageType"], @"APPL");
    XCTAssertEqualObjects(plist[@"CFBundleURLTypes"][0][@"CFBundleURLSchemes"], (@[@"tasksclone"]));
    // The widget links tasksclone://task/<id> and tasksclone://list/<id>; the delegate must accept both hosts.
    NSString *widget = [self text:@"TasksCloneWidget/TasksCloneWidget.swift"];
    XCTAssertTrue([widget containsString:@"tasksclone://task/"]);
    XCTAssertTrue([widget containsString:@"tasksclone://list/"]);
    NSString *delegate = [self text:@"TasksCloneApp/TasksCloneAppDelegate.m"];
    XCTAssertTrue([delegate containsString:@"@\"tasksclone\""]);
    XCTAssertTrue([delegate containsString:@"@\"task\""]);
    XCTAssertTrue([delegate containsString:@"@\"list\""]);
}

- (void)testWidgetInfoPlistIsAWidgetKitExtensionWithTheAppsVersion {
    NSDictionary *plist = [self plist:@"TasksCloneWidget/Info.plist"];
    XCTAssertEqualObjects(plist[@"CFBundlePackageType"], @"XPC!");
    XCTAssertEqualObjects(plist[@"NSExtension"][@"NSExtensionPointIdentifier"], @"com.apple.widgetkit-extension");
    XCTAssertEqualObjects(plist[@"CFBundleVersion"], [self plist:@"TasksCloneApp/Info.plist"][@"CFBundleVersion"], @"the widget's version must equal its host app's");
}

- (void)testAppAndWidgetShareOneKeychainGroupWrittenAndReadByTheCode {
    NSArray *group = @[@"$(AppIdentifierPrefix)com.oliverullman.tasksclone"];
    for (NSString *path in @[@"TasksCloneApp/TasksClone.entitlements", @"TasksCloneWidget/TasksCloneWidget.entitlements"]) {
        NSDictionary *e = [self plist:path];
        XCTAssertEqualObjects(e[@"keychain-access-groups"], group, @"%@", path);
        XCTAssertEqualObjects(e.allKeys, (@[@"keychain-access-groups"]), @"%@ must declare only the keychain group", path);
    }
    NSString *store = [self text:@"TasksCloneApp/TasksCloneStateStore.m"];
    NSString *model = [self text:@"TasksCloneWidget/TasksCloneWidgetModel.swift"];
    XCTAssertTrue([store containsString:@"kAccessGroup = @\"J66WVM2DTX.com.oliverullman.tasksclone\""]);
    XCTAssertTrue([model containsString:@"tasksKeychainAccessGroup = \"J66WVM2DTX.com.oliverullman.tasksclone\""]);
    XCTAssertTrue([store containsString:@"kService = @\"com.oliverullman.tasksclone\""]);
    XCTAssertTrue([model containsString:@"tasksKeychainService = \"com.oliverullman.tasksclone\""]);
    for (NSString *account in @[@"snapshot", @"config", @"widgetops"]) {
        XCTAssertTrue(([store containsString:[NSString stringWithFormat:@"= @\"%@\";", account]]), @"store account %@", account);
        XCTAssertTrue(([model containsString:[NSString stringWithFormat:@"= \"%@\"", account]]), @"widget account %@", account);
    }
    XCTAssertTrue([store containsString:@"kSecAttrAccessibleAfterFirstUnlock"], @"the widget reads while the phone is locked");
    XCTAssertTrue([model containsString:@"kSecAttrAccessibleAfterFirstUnlock"]);
}

- (void)testWidgetAndAppAgreeOnTheServerPortAndOpShape {
    // The port is written in two Objective-C files and reaches the widget through the "config" item.
    XCTAssertTrue([[self text:@"TasksCloneApp/TasksCloneStateStore.m"] containsString:@"kTasksServerPort = 9348"]);
    XCTAssertTrue([[self text:@"TasksCloneApp/TasksCloneViewController.m"] containsString:@"kTasksServerPort = 9348"]);
    // The widget's completion op is the server's task.complete wire shape.
    XCTAssertTrue([[self text:@"TasksCloneWidget/TasksCloneWidgetIntents.swift"] containsString:@"type: \"task.complete\""]);
}

- (void)testAppIconIsA1024Png {
    NSString *dir = [self.root stringByAppendingPathComponent:@"TasksCloneApp/Assets.xcassets/AppIcon.appiconset"];
    NSDictionary *contents = [NSJSONSerialization JSONObjectWithData:[NSData dataWithContentsOfFile:[dir stringByAppendingPathComponent:@"Contents.json"]] options:0 error:NULL];
    NSString *file = contents[@"images"][0][@"filename"];
    NSData *png = [NSData dataWithContentsOfFile:[dir stringByAppendingPathComponent:file]];
    XCTAssertGreaterThan(png.length, 24u, @"icon %@ missing", file);
    const uint8_t *b = png.bytes;
    XCTAssertEqual(memcmp(b, "\x89PNG\r\n\x1a\n", 8), 0, @"not a PNG");
    uint32_t w = (b[16] << 24) | (b[17] << 16) | (b[18] << 8) | b[19];
    uint32_t h = (b[20] << 24) | (b[21] << 16) | (b[22] << 8) | b[23];
    XCTAssertEqual(w, 1024u);
    XCTAssertEqual(h, 1024u);
}

- (void)testEveryNativeFileIsWiredIntoTheProjectAndTheSchemeBuildsTheApp {
    NSString *pbx = [self text:@"Overland.xcodeproj/project.pbxproj"];
    NSFileManager *fm = NSFileManager.defaultManager;
    for (NSString *dir in @[@"TasksCloneApp", @"TasksCloneWidget"]) {
        for (NSString *f in [fm contentsOfDirectoryAtPath:[self.root stringByAppendingPathComponent:dir] error:NULL]) {
            if ([f hasPrefix:@"."] || [f isEqualToString:@"AppIcon-source.svg"]) continue; // the SVG is the icon's source, not shipped
            XCTAssertTrue(([pbx containsString:[NSString stringWithFormat:@"path = %@/%@;", dir, f]] ||
                          [pbx containsString:[NSString stringWithFormat:@"path = \"%@/%@\";", dir, f]]), @"%@/%@ is not in the Xcode project", dir, f);
        }
    }
    // web/ is a folder reference (so web files ship without a project edit); the outbox is compiled from Modules/.
    XCTAssertTrue([pbx containsString:@"lastKnownFileType = folder; name = web; path = TasksCloneApp/web;"]);
    XCTAssertTrue([pbx containsString:@"path = Modules/GLDurableOutbox.m;"]);
    for (NSString *s in @[@"PRODUCT_BUNDLE_IDENTIFIER = com.oliverullman.tasksclone;", @"PRODUCT_BUNDLE_IDENTIFIER = com.oliverullman.tasksclone.widget;",
                          @"SWIFT_OBJC_INTERFACE_HEADER_NAME = \"TasksClone-Swift.h\";", @"PROVISIONING_PROFILE_SPECIFIER = \"TasksClone AdHoc\";",
                          @"PROVISIONING_PROFILE_SPECIFIER = \"TasksClone Widget AdHoc\";"]) {
        XCTAssertTrue([pbx containsString:s], @"project lacks %@", s);
    }
    XCTAssertTrue([[self text:@"TasksCloneApp/TasksCloneStateStore.m"] containsString:@"\"TasksClone-Swift.h\""]);
    // The shared scheme's blueprint id is the app target's id in the project.
    NSString *scheme = [self text:@"Overland.xcodeproj/xcshareddata/xcschemes/TasksClone.xcscheme"];
    NSRegularExpression *re = [NSRegularExpression regularExpressionWithPattern:@"BlueprintIdentifier = \"([0-9A-F]{24})\"" options:0 error:NULL];
    NSTextCheckingResult *m = [re firstMatchInString:scheme options:0 range:NSMakeRange(0, scheme.length)];
    XCTAssertNotNil(m);
    NSString *target = [scheme substringWithRange:[m rangeAtIndex:1]];
    XCTAssertTrue(([pbx containsString:[NSString stringWithFormat:@"%@ /* TasksClone */ = {", target]]));
    XCTAssertTrue([scheme containsString:@"BuildableName = \"TasksClone.app\""]);
}

- (void)testIdentifiersAgreeAcrossProjectFastfileAndWorkflow {
    NSString *fastfile = [self text:@"fastlane/Fastfile"];
    NSString *wf = [self text:@".github/workflows/ota-tasks-clone.yml"];
    XCTAssertTrue([fastfile containsString:@"TASKS_CLONE_ID = \"com.oliverullman.tasksclone\""]);
    XCTAssertTrue([fastfile containsString:@"TASKS_CLONE_WIDGET_ID = \"#{TASKS_CLONE_ID}.widget\""]);
    XCTAssertTrue([fastfile containsString:@"TASKS_CLONE_ADHOC_PROFILE_NAME = \"TasksClone AdHoc\""]);
    XCTAssertTrue([fastfile containsString:@"TASKS_CLONE_WIDGET_ADHOC_PROFILE_NAME = \"TasksClone Widget AdHoc\""]);
    XCTAssertTrue([fastfile containsString:@"lane :tasks_clone_adhoc do"]);
    XCTAssertTrue([wf containsString:@"fastlane tasks_clone_adhoc"]);
    XCTAssertTrue([fastfile containsString:@"scheme: \"TasksClone\""]);
    XCTAssertTrue([fastfile containsString:@"\"TasksCloneWidget\" => TASKS_CLONE_WIDGET_ADHOC_PROFILE_NAME"]);
    XCTAssertTrue([fastfile containsString:@"\"TasksCloneApp/Info.plist\", \"TasksCloneWidget/Info.plist\""]);
    // The poller downloads this artifact name and the ipa from this directory.
    XCTAssertTrue([wf containsString:@"name: ota-tasks-clone-ipa"]);
    XCTAssertTrue([wf containsString:@"build/adhoc-tasks-clone"]);
    XCTAssertTrue([fastfile containsString:@"TASKS_CLONE_ADHOC_OUTPUT_DIR = \"build/adhoc-tasks-clone\""]);
}

- (void)testOtaTasksCloneIsManualOnlyAndMainOtaIgnoresItsPaths {
    NSString *wf = [self text:@".github/workflows/ota-tasks-clone.yml"];
    XCTAssertTrue([wf containsString:@"workflow_dispatch:"]);
    XCTAssertFalse([wf containsString:@"push:"], @"macOS minutes bill at 10x: no push trigger (CI budget, MODULES.md)");
    NSString *ota = [self text:@".github/workflows/ota.yml"];
    for (NSString *p in @[@"\"TasksCloneApp/**\"", @"\"TasksCloneWidget/**\"", @"\".github/workflows/ota-tasks-clone.yml\""]) {
        XCTAssertTrue([ota containsString:p], @"ota.yml paths-ignore lacks %@", p);
    }
}

@end
