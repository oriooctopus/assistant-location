// The kept-clip file lifecycle of CycleSpeech (orphan sweep, ack). The recorder itself needs a mic and is not started here:
// clips are files dropped into an injected voice folder, which is all the sweep and the ack look at.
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

@interface CycleSpeechTests : XCTestCase
@property (nonatomic, strong) NSURL *dir;
@property (nonatomic, strong) CycleSpeech *speech;
@end

@implementation CycleSpeechTests

- (void)setUp {
    self.dir = [NSURL fileURLWithPath:[NSTemporaryDirectory() stringByAppendingPathComponent:[NSUUID UUID].UUIDString] isDirectory:YES];
    XCTAssertTrue([NSFileManager.defaultManager createDirectoryAtURL:self.dir withIntermediateDirectories:YES attributes:nil error:NULL]);
    self.speech = [[CycleSpeech alloc] init];
    self.speech.voiceDirectory = self.dir;
}

- (void)tearDown {
    [NSFileManager.defaultManager removeItemAtURL:self.dir error:NULL];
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

- (void)testAckDeletesOnlyThatClipAndIsIdempotent {
    NSURL *a = [self drop:@"cycle-voice-AAA.m4a" bytes:@"one"];
    NSURL *b = [self drop:@"cycle-voice-BBB.m4a" bytes:@"two"];
    XCTAssertTrue([self.speech ackClip:@"AAA"]);
    XCTAssertFalse([NSFileManager.defaultManager fileExistsAtPath:a.path]);
    XCTAssertTrue([NSFileManager.defaultManager fileExistsAtPath:b.path]);
    XCTAssertTrue([self.speech ackClip:@"AAA"], @"acking twice is fine");
    XCTAssertEqual([self.speech orphanClips].count, 1u);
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
