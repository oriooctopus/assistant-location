// GLVoiceRecordings: the file lifecycle of a Sessions voice recording against a real temp-dir GLDurableOutbox (no
// network is ever reached: nothing here flushes).
#import <XCTest/XCTest.h>
#import "GLVoiceRecordings.h"

@interface GLVoiceRecordingsTests : XCTestCase
@property (nonatomic, strong) NSURL *root;
@property (nonatomic, strong) NSURL *recordings;
@property (nonatomic, strong) GLDurableOutbox *outbox;
@end

@implementation GLVoiceRecordingsTests

- (void)setUp {
    self.root = [[NSURL fileURLWithPath:NSTemporaryDirectory()] URLByAppendingPathComponent:[NSString stringWithFormat:@"voice-rec-%@", NSUUID.UUID.UUIDString] isDirectory:YES];
    self.recordings = [self.root URLByAppendingPathComponent:@"rec" isDirectory:YES];
    NSURLSessionConfiguration *config = [NSURLSessionConfiguration ephemeralSessionConfiguration];
    self.outbox = [[GLDurableOutbox alloc] initWithDirectory:[self.root URLByAppendingPathComponent:@"outbox" isDirectory:YES]
                                                  urlBuilder:^NSURL *(NSString *path) { return [NSURL URLWithString:[@"http://box.invalid" stringByAppendingString:path]]; }
                                                       token:@"tok"
                                        sessionConfiguration:config];
    self.outbox.retryInterval = 3600;
}

- (void)tearDown {
    [[NSFileManager defaultManager] removeItemAtURL:self.root error:NULL];
}

- (NSURL *)clip:(NSString *)bytes {
    NSURL *url = [GLVoiceRecordings newRecordingURLInDirectory:self.recordings error:NULL];
    XCTAssertNotNil(url);
    XCTAssertTrue([bytes writeToURL:url atomically:YES encoding:NSUTF8StringEncoding error:NULL]);
    return url;
}

- (void)testNewRecordingURLCreatesTheDirectoryAndIsUnique {
    NSURL *a = [GLVoiceRecordings newRecordingURLInDirectory:self.recordings error:NULL];
    NSURL *b = [GLVoiceRecordings newRecordingURLInDirectory:self.recordings error:NULL];
    XCTAssertTrue([[NSFileManager defaultManager] fileExistsAtPath:self.recordings.path]);
    XCTAssertNotEqualObjects(a, b);
    XCTAssertTrue([a.lastPathComponent hasPrefix:@"session-voice-"] && [a.lastPathComponent hasSuffix:@".m4a"]);
}

- (void)testEnqueueQueuesTheAudioThenDeletesTheFile {
    NSURL *url = [self clip:@"audio-bytes"];
    NSString *itemID = [GLVoiceRecordings enqueueRecordingAtURL:url outbox:self.outbox lang:@"multi" launchId:@"L1" recovered:NO error:NULL];
    XCTAssertNotNil(itemID);
    XCTAssertFalse([[NSFileManager defaultManager] fileExistsAtPath:url.path], @"deleted only after the outbox holds it");
    NSDictionary *item = [self.outbox itemWithID:itemID];
    XCTAssertEqualObjects(item[@"kind"], @"session-voice");
    XCTAssertEqualObjects(item[@"meta"][@"launchId"], @"L1");
    XCTAssertEqualObjects(item[@"meta"][@"recovered"], @NO);
    XCTAssertEqualObjects(item[@"path"], @"/sessions/transcribe?lang=multi");
}

- (void)testTranscribePathCarriesAnyNonEmptyLangPercentEncoded {
    XCTAssertEqualObjects([GLVoiceRecordings transcribePathForLang:nil], @"/sessions/transcribe");
    XCTAssertEqualObjects([GLVoiceRecordings transcribePathForLang:@""], @"/sessions/transcribe");
    XCTAssertEqualObjects([GLVoiceRecordings transcribePathForLang:@"multi"], @"/sessions/transcribe?lang=multi");
    XCTAssertEqualObjects([GLVoiceRecordings transcribePathForLang:@"pt"], @"/sessions/transcribe?lang=pt");
    XCTAssertEqualObjects([GLVoiceRecordings transcribePathForLang:@"pt&x=1 é"], @"/sessions/transcribe?lang=pt%26x%3D1%20%C3%A9");
}

- (void)testEnqueueWithPtLangQueuesTheLangPath {
    NSURL *url = [self clip:@"audio-bytes"];
    NSString *itemID = [GLVoiceRecordings enqueueRecordingAtURL:url outbox:self.outbox lang:@"pt" launchId:@"L2" recovered:NO error:NULL];
    XCTAssertEqualObjects([self.outbox itemWithID:itemID][@"path"], @"/sessions/transcribe?lang=pt");
}

- (void)testLaunchHeaderIsPersistedInTheQueuedItemAndSurvivesAReload {
    NSURL *url = [self clip:@"audio-bytes"];
    NSString *itemID = [GLVoiceRecordings enqueueRecordingAtURL:url outbox:self.outbox lang:nil launchId:@"L3" launchHeader:@"eyJhIjoxfQ==" recovered:NO error:NULL];
    XCTAssertNotNil(itemID);
    XCTAssertEqualObjects([self.outbox itemWithID:itemID][@"headers"][@"X-Session-Launch"], @"eyJhIjoxfQ==");
    XCTAssertEqualObjects([self.outbox itemWithID:itemID][@"headers"][@"Content-Type"], @"audio/m4a");
    // A second outbox over the same directory reads the manifest from disk: the header is persisted, not in memory.
    GLDurableOutbox *reloaded = [[GLDurableOutbox alloc] initWithDirectory:[self.root URLByAppendingPathComponent:@"outbox" isDirectory:YES]
                                                                urlBuilder:^NSURL *(NSString *path) { return [NSURL URLWithString:[@"http://box.invalid" stringByAppendingString:path]]; }
                                                                     token:@"tok"
                                                      sessionConfiguration:[NSURLSessionConfiguration ephemeralSessionConfiguration]];
    reloaded.retryInterval = 3600;
    XCTAssertEqualObjects([reloaded itemWithID:itemID][@"headers"][@"X-Session-Launch"], @"eyJhIjoxfQ==");
}

- (void)testNoLaunchHeaderWhenNoneGiven {
    NSURL *url = [self clip:@"audio-bytes"];
    NSString *itemID = [GLVoiceRecordings enqueueRecordingAtURL:url outbox:self.outbox lang:nil launchId:@"L4" recovered:NO error:NULL];
    XCTAssertNil([self.outbox itemWithID:itemID][@"headers"][@"X-Session-Launch"]);
}

- (void)testEmptyFileIsRefusedAndLeftAlone {
    NSURL *url = [self clip:@""];
    NSError *error = nil;
    XCTAssertNil([GLVoiceRecordings enqueueRecordingAtURL:url outbox:self.outbox lang:nil launchId:nil recovered:NO error:&error]);
    XCTAssertNotNil(error);
    XCTAssertEqual(self.outbox.items.count, 0u);
}

- (void)testRecoverQueuesEveryClipAsRecoveredAndDropsEmptyOnes {
    [self clip:@"one"];
    [self clip:@"two"];
    NSURL *empty = [self clip:@""];
    [@"x" writeToURL:[self.recordings URLByAppendingPathComponent:@"unrelated.txt"] atomically:YES encoding:NSUTF8StringEncoding error:NULL];
    XCTAssertEqual([GLVoiceRecordings recoverRecordingsInDirectory:self.recordings outbox:self.outbox], 2u);
    XCTAssertEqual(self.outbox.items.count, 2u);
    for (NSDictionary *item in self.outbox.items) {
        XCTAssertEqualObjects(item[@"kind"], @"session-voice");
        XCTAssertEqualObjects(item[@"meta"][@"recovered"], @YES);
        XCTAssertEqualObjects(item[@"path"], @"/sessions/transcribe");
    }
    XCTAssertFalse([[NSFileManager defaultManager] fileExistsAtPath:empty.path]);
    XCTAssertTrue([[NSFileManager defaultManager] fileExistsAtPath:[self.recordings URLByAppendingPathComponent:@"unrelated.txt"].path]);
    XCTAssertEqual([GLVoiceRecordings recoverRecordingsInDirectory:self.recordings outbox:self.outbox], 0u, @"second sweep finds nothing");
}

- (void)testRecoverOnAMissingDirectoryIsANoOp {
    XCTAssertEqual([GLVoiceRecordings recoverRecordingsInDirectory:self.recordings outbox:self.outbox], 0u);
}

// Journal voice Save: each entry leaves the recorder for the outbox at once, so several can wait for the box together.
- (void)testJournalVoiceEntriesQueueSideBySideAndFreeTheirFiles {
    NSURL *first = [self clip:@"first-entry"];
    NSURL *second = [self clip:@"second-entry"];
    NSError *error = nil;
    NSString *a = [GLVoiceRecordings enqueueJournalVoiceAtURL:first filename:@"journal-voice-2026-11-14-090000.m4a" outbox:self.outbox error:&error];
    XCTAssertNotNil(a, @"first enqueue failed: %@", error);
    NSString *b = [GLVoiceRecordings enqueueJournalVoiceAtURL:second filename:@"journal-voice-tweet-2026-11-14-090100-walk.m4a" outbox:self.outbox error:&error];
    XCTAssertNotNil(b, @"second enqueue failed while the first was still pending: %@", error);
    XCTAssertFalse([[NSFileManager defaultManager] fileExistsAtPath:first.path]);
    XCTAssertFalse([[NSFileManager defaultManager] fileExistsAtPath:second.path]);

    NSArray<NSDictionary *> *items = self.outbox.items;
    XCTAssertEqual(items.count, 2u);
    XCTAssertEqualObjects(items[0][@"id"], a, @"oldest first");
    for (NSDictionary *item in items) {
        XCTAssertEqualObjects(item[@"kind"], @"journal-voice");
        XCTAssertEqualObjects(item[@"path"], @"/drop");
        XCTAssertEqualObjects(item[@"state"], GLDurableOutboxStatePending);
        XCTAssertEqualObjects(item[@"retryTransient"], @YES, @"a struggling box must not strand a recording as rejected");
    }
    XCTAssertEqualObjects(items[1][@"headers"][@"X-Filename"], @"journal-voice-tweet-2026-11-14-090100-walk.m4a");
    XCTAssertEqualObjects([self.outbox bodyDataForItemID:b], [@"second-entry" dataUsingEncoding:NSUTF8StringEncoding]);
}

- (void)testEmptyJournalVoiceIsRefusedAndLeftAlone {
    NSURL *url = [self clip:@""];
    NSError *error = nil;
    XCTAssertNil([GLVoiceRecordings enqueueJournalVoiceAtURL:url filename:@"journal-voice-x.m4a" outbox:self.outbox error:&error]);
    XCTAssertNotNil(error);
    XCTAssertTrue([[NSFileManager defaultManager] fileExistsAtPath:url.path]);
    XCTAssertEqual(self.outbox.items.count, 0u);
}

#pragma mark - Kept audio

- (NSURL *)kept {
    return [self.root URLByAppendingPathComponent:@"VoiceKept" isDirectory:YES];
}

- (NSArray<NSString *> *)keptNames {
    return [[NSFileManager defaultManager] contentsOfDirectoryAtPath:[self kept].path error:NULL] ?: @[];
}

- (NSString *)keptContents:(NSString *)name {
    return [NSString stringWithContentsOfURL:[[self kept] URLByAppendingPathComponent:name] encoding:NSUTF8StringEncoding error:NULL];
}

- (void)testKeepMovesTheFileUnderANameDatedAtKeepTime {
    NSURL *url = [self clip:@"audio-bytes"];
    XCTAssertTrue([GLDurableOutbox keepAudioAtURL:url reason:@"cancelled" inDirectory:[self kept] now:[NSDate dateWithTimeIntervalSince1970:2000000000]]);
    XCTAssertFalse([[NSFileManager defaultManager] fileExistsAtPath:url.path]);
    XCTAssertEqual([self keptNames].count, 1u);
    NSString *name = [self keptNames].firstObject;
    XCTAssertTrue([name hasPrefix:@"2000000000-cancelled-"] && [name hasSuffix:@".m4a"], @"%@", name);
    XCTAssertEqualObjects([self keptContents:name], @"audio-bytes");
}

- (void)testKeepPrunesOnlyWhatWasKeptMoreThanThirtyDaysAgo {
    NSTimeInterval day = 24 * 60 * 60;
    NSDate *now = [NSDate dateWithTimeIntervalSince1970:2000000000];
    [GLDurableOutbox keepAudioAtURL:[self clip:@"31-days"] reason:@"a" inDirectory:[self kept] now:[now dateByAddingTimeInterval:-31 * day]];
    [GLDurableOutbox keepAudioAtURL:[self clip:@"29-days"] reason:@"b" inDirectory:[self kept] now:[now dateByAddingTimeInterval:-29 * day]];
    // An old recording kept today: its mtime must not matter.
    NSURL *old = [self clip:@"old-recording"];
    XCTAssertTrue([[NSFileManager defaultManager] setAttributes:@{NSFileModificationDate: [NSDate dateWithTimeIntervalSince1970:0]} ofItemAtPath:old.path error:NULL]);
    [GLDurableOutbox keepAudioAtURL:old reason:@"c" inDirectory:[self kept] now:now];
    NSMutableSet *contents = [NSMutableSet set];
    for (NSString *name in [self keptNames]) [contents addObject:[self keptContents:name]];
    XCTAssertEqualObjects(contents, ([NSSet setWithObjects:@"29-days", @"old-recording", nil]));
}

- (void)testKeepLeavesTheOriginalWhenTheMoveFails {
    NSURL *url = [self clip:@"audio-bytes"];
    // A plain file where the kept directory should be: it can't be created, so the move can't happen.
    XCTAssertTrue([@"x" writeToURL:[self kept] atomically:YES encoding:NSUTF8StringEncoding error:NULL]);
    XCTAssertFalse([GLDurableOutbox keepAudioAtURL:url reason:@"cancelled" inDirectory:[self kept] now:[NSDate date]]);
    XCTAssertEqualObjects([NSString stringWithContentsOfURL:url encoding:NSUTF8StringEncoding error:NULL], @"audio-bytes");
}

- (void)testKeepRemovesAnEmptyFile {
    NSURL *url = [self clip:@""];
    XCTAssertTrue([GLDurableOutbox keepAudioAtURL:url reason:@"empty" inDirectory:[self kept] now:[NSDate date]]);
    XCTAssertFalse([[NSFileManager defaultManager] fileExistsAtPath:url.path]);
    XCTAssertEqual([self keptNames].count, 0u);
}

- (void)testRemovingAVoiceItemKeepsItsAudio {
    NSString *session = [GLVoiceRecordings enqueueRecordingAtURL:[self clip:@"session-bytes"] outbox:self.outbox lang:nil launchId:@"L1" recovered:NO error:NULL];
    NSString *journal = [GLVoiceRecordings enqueueJournalVoiceAtURL:[self clip:@"journal-bytes"] filename:@"j.m4a" outbox:self.outbox error:NULL];
    [self.outbox removeItemID:session];
    [self.outbox removeItemID:journal];
    XCTAssertEqual(self.outbox.items.count, 0u);
    NSMutableSet *contents = [NSMutableSet set];
    for (NSString *name in [self keptNames]) [contents addObject:[self keptContents:name]];
    XCTAssertEqualObjects(contents, ([NSSet setWithObjects:@"session-bytes", @"journal-bytes", nil]));
}

- (void)testRemovingAnItemWithAnUnreadableManifestKeepsItsAudio {
    NSString *itemID = [GLVoiceRecordings enqueueJournalVoiceAtURL:[self clip:@"journal-bytes"] filename:@"j.m4a" outbox:self.outbox error:NULL];
    NSURL *manifest = [[self.root URLByAppendingPathComponent:@"outbox" isDirectory:YES] URLByAppendingPathComponent:[itemID stringByAppendingPathExtension:@"json"]];
    XCTAssertTrue([[NSFileManager defaultManager] fileExistsAtPath:manifest.path]);
    XCTAssertTrue([[@"{" dataUsingEncoding:NSUTF8StringEncoding] writeToURL:manifest atomically:YES]);
    [self.outbox removeItemID:itemID];
    XCTAssertEqual([self keptNames].count, 1u);
    XCTAssertEqualObjects([self keptContents:[self keptNames].firstObject], @"journal-bytes");
}

- (void)testRemovingANonAudioItemKeepsNothing {
    NSString *itemID = [self.outbox enqueueKind:@"journal-note" path:@"/drop" headers:@{} body:[@"text" dataUsingEncoding:NSUTF8StringEncoding]
                                           meta:nil keepResult:NO acceptedStatuses:nil error:NULL];
    [self.outbox removeItemID:itemID];
    XCTAssertNil([self.outbox bodyDataForItemID:itemID]);
    XCTAssertEqual([self keptNames].count, 0u);
}

- (void)testKeptRecordingsAreNotRecoveredAgain {
    [GLDurableOutbox keepAudioAtURL:[self clip:@"audio-bytes"] reason:@"cancelled" inDirectory:[self kept] now:[NSDate date]];
    XCTAssertEqual([GLVoiceRecordings recoverRecordingsInDirectory:self.recordings outbox:self.outbox], 0u);
    XCTAssertEqual([GLVoiceRecordings recoverRecordingsInDirectory:[self kept] outbox:self.outbox], 0u);
    XCTAssertEqual(self.outbox.items.count, 0u);
}

@end
