// The clip file lifecycle of CycleSpeech (orphan sweep, ack, cancel, the 30-day kept folder) and the level callback. The recorder
// itself needs a mic and is not started here: clips are files dropped into an injected voice folder.
#import <XCTest/XCTest.h>
#import "CycleSpeech.h"

@interface FakeLiveTranscriber : NSObject <CycleLiveTranscribing>
@property (nonatomic, assign) int starts, resets;
@end
@implementation FakeLiveTranscriber
@synthesize onText, onError;
- (void)start { self.starts++; }
- (void)reset { self.resets++; }
@end

@interface CycleSpeech (LevelTest)
- (void)poll;
@end

/// The three AVAudioRecorder calls -poll makes.
@interface FakeRecorder : NSObject
@property (nonatomic, assign) float db;
@end
@implementation FakeRecorder
- (BOOL)isRecording { return YES; }
- (void)updateMeters {}
- (float)averagePowerForChannel:(NSUInteger)channel { return self.db; }
@end

@interface CycleSpeechTests : XCTestCase
@property (nonatomic, strong) NSURL *kept;
@property (nonatomic, strong) NSURL *dir;
@property (nonatomic, strong) CycleSpeech *speech;
@end

@implementation CycleSpeechTests

- (void)setUp {
    self.dir = [NSURL fileURLWithPath:[NSTemporaryDirectory() stringByAppendingPathComponent:[NSUUID UUID].UUIDString] isDirectory:YES];
    XCTAssertTrue([NSFileManager.defaultManager createDirectoryAtURL:self.dir withIntermediateDirectories:YES attributes:nil error:NULL]);
    self.speech = [[CycleSpeech alloc] init];
    self.speech.voiceDirectory = self.dir;
    self.kept = [NSURL fileURLWithPath:[NSTemporaryDirectory() stringByAppendingPathComponent:[NSUUID UUID].UUIDString] isDirectory:YES];
    self.speech.keptDirectory = self.kept;
}

- (void)tearDown {
    [NSFileManager.defaultManager removeItemAtURL:self.dir error:NULL];
    [NSFileManager.defaultManager removeItemAtURL:self.kept error:NULL];
}

/// A file in the kept folder as if it had been kept `days` ago.
- (NSURL *)dropKept:(NSString *)clipID daysAgo:(double)days {
    XCTAssertTrue([NSFileManager.defaultManager createDirectoryAtURL:self.kept withIntermediateDirectories:YES attributes:nil error:NULL]);
    long long ms = (long long)((NSDate.date.timeIntervalSince1970 - days * 86400) * 1000);
    NSURL *url = [self.kept URLByAppendingPathComponent:[NSString stringWithFormat:@"cycle-kept-%lld-sent-%@.m4a", ms, clipID]];
    XCTAssertTrue([[@"audio" dataUsingEncoding:NSUTF8StringEncoding] writeToURL:url atomically:YES]);
    return url;
}

- (NSURL *)drop:(NSString *)name bytes:(NSString *)bytes {
    NSURL *url = [self.dir URLByAppendingPathComponent:name];
    XCTAssertTrue([[bytes dataUsingEncoding:NSUTF8StringEncoding] writeToURL:url atomically:YES]);
    return url;
}

- (void)testOrphansListEveryUnackedClipWithItsIdAndBytes {
    [self drop:@"cycle-voice-AAA.m4a" bytes:@"one"];
    [self drop:@"cycle-voice-BBB.m4a" bytes:@"two"];
    NSArray<NSDictionary *> *orphans = [[self.speech orphanClips] sortedArrayUsingDescriptors:@[[NSSortDescriptor sortDescriptorWithKey:@"id" ascending:YES]]];
    XCTAssertEqual(orphans.count, 2u);
    XCTAssertEqualObjects(orphans[0][@"id"], @"AAA");
    XCTAssertEqualObjects(orphans[0][@"audio"], [@"one" dataUsingEncoding:NSUTF8StringEncoding]);
    XCTAssertEqualObjects(orphans[1][@"id"], @"BBB");
}

- (void)testOrphansIgnoreOtherFilesAndDeleteEmptyOnes {
    [self drop:@"notes.txt" bytes:@"x"];
    NSURL *empty = [self drop:@"cycle-voice-EMPTY.m4a" bytes:@""];
    XCTAssertEqual([self.speech orphanClips].count, 0u);
    XCTAssertFalse([NSFileManager.defaultManager fileExistsAtPath:empty.path], @"an empty recording is deleted");
    XCTAssertTrue([NSFileManager.defaultManager fileExistsAtPath:[self.dir URLByAppendingPathComponent:@"notes.txt"].path]);
}

- (void)testOrphansOfAMissingFolderIsEmpty {
    self.speech.voiceDirectory = [self.dir URLByAppendingPathComponent:@"nope"];
    XCTAssertEqual([self.speech orphanClips].count, 0u);
}

- (void)testAckMovesOnlyThatClipToTheKeptFolderAndIsIdempotent {
    NSURL *a = [self drop:@"cycle-voice-AA-11.m4a" bytes:@"one"];
    NSURL *b = [self drop:@"cycle-voice-BBB.m4a" bytes:@"two"];
    XCTAssertTrue([self.speech ackClip:@"AA-11"]);
    XCTAssertFalse([NSFileManager.defaultManager fileExistsAtPath:a.path]);
    XCTAssertTrue([NSFileManager.defaultManager fileExistsAtPath:b.path]);
    XCTAssertTrue([self.speech ackClip:@"AA-11"], @"acking twice is fine");
    XCTAssertEqual([self.speech orphanClips].count, 1u);
    NSArray<NSDictionary *> *kept = [self.speech keptClips];
    XCTAssertEqual(kept.count, 1u);
    XCTAssertEqualObjects(kept[0][@"id"], @"AA-11");
    XCTAssertEqualObjects(kept[0][@"why"], @"sent");
    XCTAssertEqualObjects(kept[0][@"bytes"], @3);
    XCTAssertNil(kept[0][@"audio"]);
    XCTAssertEqualObjects([self.speech keptClip:@"AA-11"][@"audio"], [@"one" dataUsingEncoding:NSUTF8StringEncoding]);
}

- (void)testCancelKeepsTheRecording {
    NSURL *live = [self drop:@"cycle-voice-LIVE.m4a" bytes:@"half"];
    [self.speech setValue:live forKey:@"url"];
    [self.speech setValue:@"LIVE" forKey:@"clipID"];
    [self.speech cancel];
    XCTAssertFalse([NSFileManager.defaultManager fileExistsAtPath:live.path]);
    XCTAssertEqualObjects([[self.speech keptClips] valueForKey:@"why"], @[@"canceled"]);
    XCTAssertEqualObjects([self.speech keptClip:@"LIVE"][@"audio"], [@"half" dataUsingEncoding:NSUTF8StringEncoding]);
}

- (void)testAFailedMoveKeepsTheOriginal {
    NSURL *notAFolder = [self drop:@"blocker" bytes:@"x"];
    self.speech.keptDirectory = notAFolder;
    NSURL *a = [self drop:@"cycle-voice-AAA.m4a" bytes:@"one"];
    XCTAssertFalse([self.speech ackClip:@"AAA"]);
    XCTAssertTrue([NSFileManager.defaultManager fileExistsAtPath:a.path]);
    [self.speech setValue:a forKey:@"url"];
    [self.speech setValue:@"AAA" forKey:@"clipID"];
    [self.speech cancel];
    XCTAssertTrue([NSFileManager.defaultManager fileExistsAtPath:a.path]);
}

- (void)testPruneRemovesOnlyWhatWasKeptOverThirtyDaysAgo {
    NSURL *old = [self dropKept:@"OLD" daysAgo:30.1];
    NSURL *young = [self dropKept:@"YOUNG" daysAgo:29.9];
    // The file's own dates say nothing: a moved file keeps them.
    XCTAssertTrue([NSFileManager.defaultManager setAttributes:@{ NSFileModificationDate: [NSDate dateWithTimeIntervalSince1970:0] } ofItemAtPath:young.path error:NULL]);
    [self.speech pruneKept];
    XCTAssertFalse([NSFileManager.defaultManager fileExistsAtPath:old.path]);
    XCTAssertTrue([NSFileManager.defaultManager fileExistsAtPath:young.path]);
}

- (void)testAnUnackedRecordingIsNeverPrunedHoweverOld {
    NSURL *a = [self drop:@"cycle-voice-AAA.m4a" bytes:@"one"];
    XCTAssertTrue([NSFileManager.defaultManager setAttributes:@{ NSFileModificationDate: [NSDate dateWithTimeIntervalSince1970:0] } ofItemAtPath:a.path error:NULL]);
    [self.speech pruneKept];
    XCTAssertEqual([self.speech orphanClips].count, 1u);
    XCTAssertTrue([NSFileManager.defaultManager fileExistsAtPath:a.path]);
}

- (void)testKeptListIsNewestFirstAndReadRefusesABadId {
    [self dropKept:@"A" daysAgo:2];
    [self dropKept:@"B" daysAgo:1];
    XCTAssertEqualObjects([[self.speech keptClips] valueForKey:@"id"], (@[@"B", @"A"]));
    for (NSString *bad in @[@"", @"../A", @"a/b", @".hidden", @"NOPE"]) XCTAssertNil([self.speech keptClip:bad], @"%@", bad);
}

- (void)testThePollReportsTheMicLevelLoudOrSilent {
    NSMutableArray<NSNumber *> *levels = [NSMutableArray array];
    self.speech.onLevel = ^(float db) { [levels addObject:@(db)]; };
    FakeRecorder *recorder = [[FakeRecorder alloc] init];
    [self.speech setValue:recorder forKey:@"recorder"];
    recorder.db = -12;
    [self.speech poll];
    recorder.db = -60;
    [self.speech poll];
    XCTAssertEqualObjects(levels, (@[@-12, @-60]));
    [self.speech setValue:nil forKey:@"recorder"];
}

- (void)testAckRefusesAnIdThatIsNotAPlainClipId {
    NSURL *outside = [self.dir.URLByDeletingLastPathComponent URLByAppendingPathComponent:@"cycle-voice-x.m4a"];
    [[@"keep" dataUsingEncoding:NSUTF8StringEncoding] writeToURL:outside atomically:YES];
    for (NSString *bad in @[@"", @"../cycle-voice-x", @"a/b", @".hidden"]) {
        XCTAssertFalse([self.speech ackClip:bad], @"%@", bad);
    }
    XCTAssertTrue([NSFileManager.defaultManager fileExistsAtPath:outside.path]);
    [NSFileManager.defaultManager removeItemAtURL:outside error:NULL];
}

// 2026-12-27: the folder listing spelled the live file's path differently from the recorder's own url, so the "still recording"
// check missed it and the page deleted a message mid-sentence. The recorder needs a mic, so its url and id are set directly.
- (void)testTheRecordingInProgressIsNeverListedOrDeleted {
    NSURL *live = [self drop:@"cycle-voice-LIVE.m4a" bytes:@"half"];
    NSURL *justStarted = [self drop:@"cycle-voice-NEW.m4a" bytes:@""];
    [self drop:@"cycle-voice-OLD.m4a" bytes:@"old"];
    NSURL *otherSpelling = [NSURL fileURLWithPath:[NSTemporaryDirectory() stringByAppendingPathComponent:NSUUID.UUID.UUIDString] isDirectory:YES];
    XCTAssertTrue([NSFileManager.defaultManager createSymbolicLinkAtURL:otherSpelling withDestinationURL:self.dir error:NULL]);
    [self.speech setValue:[otherSpelling URLByAppendingPathComponent:@"cycle-voice-LIVE.m4a"] forKey:@"url"];
    [self.speech setValue:@"LIVE" forKey:@"clipID"];
    XCTAssertEqualObjects([[self.speech orphanClips] valueForKey:@"id"], @[@"OLD"]);
    XCTAssertFalse([self.speech ackClip:@"LIVE"], @"an ack never deletes the live file");
    XCTAssertTrue([NSFileManager.defaultManager fileExistsAtPath:live.path]);
    XCTAssertFalse([NSFileManager.defaultManager fileExistsAtPath:justStarted.path], @"an empty file nobody is recording is removed");
    [self drop:@"cycle-voice-NEW.m4a" bytes:@""];
    [self.speech setValue:@"NEW" forKey:@"clipID"];
    [self.speech orphanClips];
    XCTAssertTrue([NSFileManager.defaultManager fileExistsAtPath:justStarted.path], @"a recording with no bytes yet is not removed");
    XCTAssertEqualObjects([self.speech finishClip][@"audio"], [@"half" dataUsingEncoding:NSUTF8StringEncoding], @"stop still returns it");
    [NSFileManager.defaultManager removeItemAtURL:otherSpelling error:NULL];
}

- (void)testStartingAgainKeepsARecordingThatWasNeverStopped {
    NSURL *left = [self drop:@"cycle-voice-LEFT.m4a" bytes:@"left"];
    [self.speech setValue:left forKey:@"url"];
    [self.speech setValue:@"LEFT" forKey:@"clipID"];
    [self.speech performSelector:@selector(audioRecorderEncodeErrorDidOccur:error:) withObject:nil withObject:nil];
    XCTAssertEqualObjects([[self.speech orphanClips] valueForKey:@"id"], @[@"LEFT"], @"a recorder error keeps the audio");
}

- (void)testIdleFinishAndCancelTouchNothing {
    NSURL *a = [self drop:@"cycle-voice-AAA.m4a" bytes:@"one"];
    XCTAssertNil([self.speech finishClip]);
    [self.speech cancel];
    XCTAssertTrue([NSFileManager.defaultManager fileExistsAtPath:a.path], @"a kept clip survives a cancel of a recording that never ran");
}

// The recorder needs a mic, so only the end of a recording is drivable here: every way it ends (finish, cancel) must reset
// the live transcript before the session is deactivated, and nothing but a running recorder may start it.
- (void)testEveryWayARecordingEndsResetsTheLiveTranscriber {
    FakeLiveTranscriber *live = [[FakeLiveTranscriber alloc] init];
    self.speech.liveTranscriber = live;
    [self.speech finishClip];
    XCTAssertEqual(live.resets, 1);
    [self.speech cancel];
    XCTAssertEqual(live.resets, 2);
    XCTAssertEqual(live.starts, 0);
}

// Auto-lock during a recording backgrounds the page and ends the clip, so the screen is held on while recording and every way
// a recording ends must let it lock again.
- (void)testEveryWayARecordingEndsReleasesTheScreen {
    NSMutableArray<NSNumber *> *calls = [NSMutableArray array];
    self.speech.setAwake = ^(BOOL on) { [calls addObject:@(on)]; };
    [self.speech finishClip];
    [self.speech cancel];
    XCTAssertEqualObjects(calls, (@[@NO, @NO]));
}

@end
