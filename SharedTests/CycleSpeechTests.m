// The clip file lifecycle of CycleSpeech (ledger, orphan sweep, ack, receipt, cancel, the kept folder), the audio format and the
// level callback. The real recorder needs a mic: clips are files dropped into an injected voice folder, or a fake recorder.
#import <AVFoundation/AVFoundation.h>
#import <XCTest/XCTest.h>
#include <sys/stat.h>
#import "CycleBridge.h"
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
- (NSString *)beginRecording:(NSDictionary **)started;
- (BOOL)activateSession:(NSError **)error;
- (AVAudioRecorder *)recorderForURL:(NSURL *)url error:(NSError **)error;
- (void)requestMic:(void (^)(BOOL granted))done;
@end

/// The AVAudioRecorder calls CycleSpeech makes. -stop writes the tail, as the real one flushes its last frames.
@interface FakeRecorder : NSObject
@property (nonatomic, assign) float db;
@property (nonatomic, assign) BOOL broken;
@property (nonatomic, assign) BOOL refuses; // -record returns NO
@property (nonatomic, assign) BOOL stopped; // the recorder died by itself
@property (nonatomic, strong) NSURL *url;
@property (nonatomic, copy) NSString *tail;
@end
@implementation FakeRecorder
- (BOOL)prepareToRecord { return !self.broken; }
- (BOOL)record { return !self.refuses; }
- (void)stop {
    if (!self.tail) return;
    NSFileHandle *handle = [NSFileHandle fileHandleForWritingAtPath:self.url.path];
    [handle seekToEndOfFile];
    [handle writeData:[self.tail dataUsingEncoding:NSUTF8StringEncoding]];
    [handle closeFile];
}
- (void)setDelegate:(id)delegate {}
- (void)setMeteringEnabled:(BOOL)on {}
- (BOOL)isRecording { return !self.stopped; }
- (void)updateMeters {}
- (float)averagePowerForChannel:(NSUInteger)channel { return self.db; }
@end

/// Everything real except the audio session and the recorder. Writes `audio` where the recorder would.
@interface MiclessSpeech : CycleSpeech
@property (nonatomic, strong) FakeRecorder *fake;
@property (nonatomic, strong) NSMutableArray<NSURL *> *urls;
@property (nonatomic, copy) NSString *audio;
@property (nonatomic, copy) void (^onRecorder)(void);
@end
@implementation MiclessSpeech
- (BOOL)activateSession:(NSError **)error { return YES; }
- (void)requestMic:(void (^)(BOOL))done { done(YES); }
- (AVAudioRecorder *)recorderForURL:(NSURL *)url error:(NSError **)error {
    if (!self.urls) self.urls = [NSMutableArray array];
    [self.urls addObject:url];
    [[self.audio ?: @"some sound" dataUsingEncoding:NSUTF8StringEncoding] writeToURL:url atomically:NO];
    self.fake.url = url;
    self.fake.tail = self.audio && !self.audio.length ? nil : @"tail";
    if (self.onRecorder) self.onRecorder();
    return (AVAudioRecorder *)self.fake;
}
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

/// A new object over the same folders, as after the app was killed.
- (MiclessSpeech *)launch {
    MiclessSpeech *speech = [[MiclessSpeech alloc] init];
    speech.voiceDirectory = self.dir;
    speech.keptDirectory = self.kept;
    speech.fake = [[FakeRecorder alloc] init];
    return speech;
}

- (NSDictionary *)record:(CycleSpeech *)speech {
    NSDictionary *started = nil;
    XCTAssertNil([speech beginRecording:&started]);
    XCTAssertNotNil(started);
    return started;
}

- (NSURL *)ledgerURL {
    return [self.dir URLByAppendingPathComponent:@"ledger.jsonl"];
}

- (NSString *)ledgerText {
    return [NSString stringWithContentsOfURL:self.ledgerURL encoding:NSUTF8StringEncoding error:NULL];
}

- (void)appendRaw:(NSString *)text {
    if (![NSFileManager.defaultManager fileExistsAtPath:self.ledgerURL.path]) XCTAssertNotNil([self.speech ledger]);
    NSFileHandle *handle = [NSFileHandle fileHandleForWritingAtPath:self.ledgerURL.path];
    [handle seekToEndOfFile];
    [handle writeData:[text dataUsingEncoding:NSUTF8StringEncoding]];
    [handle closeFile];
}

- (void)fact:(NSString *)type clip:(NSString *)clipID daysAgo:(double)days {
    long long ms = (long long)((NSDate.date.timeIntervalSince1970 - days * 86400) * 1000);
    [self appendRaw:[NSString stringWithFormat:@"{\"t\":\"%@\",\"id\":\"%@\",\"at\":%lld}\n", type, clipID, ms]];
}

- (NSDictionary *)states:(CycleSpeech *)speech {
    NSMutableDictionary *out = [NSMutableDictionary dictionary];
    for (NSDictionary *clip in [speech ledger][@"clips"]) out[clip[@"id"]] = clip[@"state"];
    return out;
}

#pragma mark - The format

/// Ten seconds written with the recorder's settings into a file of that extension (which picks the container, as it does for
/// AVAudioRecorder), then only its first 60% of bytes.
- (NSURL *)truncatedRecording:(NSString *)extension {
    NSURL *whole = [self.dir URLByAppendingPathComponent:[@"whole." stringByAppendingString:extension]];
    @autoreleasepool {
        NSError *error = nil;
        AVAudioFile *file = [[AVAudioFile alloc] initForWriting:whole settings:CycleSpeech.recorderSettings error:&error];
        XCTAssertNotNil(file, @"%@", error);
        AVAudioPCMBuffer *buffer = [[AVAudioPCMBuffer alloc] initWithPCMFormat:file.processingFormat frameCapacity:4800];
        buffer.frameLength = 4800;
        for (int i = 0; i < 100; i++) {
            for (int j = 0; j < 4800; j++) buffer.floatChannelData[0][j] = 0.3f * sinf((i * 4800 + j) * 0.05f) + 0.1f * ((float)arc4random_uniform(1000) / 1000.0f - 0.5f);
            XCTAssertTrue([file writeFromBuffer:buffer error:&error], @"%@", error);
        }
    }
    NSData *data = [NSData dataWithContentsOfURL:whole];
    XCTAssertGreaterThan(data.length, 50000u);
    NSURL *cut = [self.dir URLByAppendingPathComponent:[@"cut." stringByAppendingString:extension]];
    XCTAssertTrue([[data subdataWithRange:NSMakeRange(0, data.length * 6 / 10)] writeToURL:cut atomically:NO]);
    return cut;
}

- (double)secondsReadFrom:(NSURL *)url {
    NSError *error = nil;
    AVAudioFile *file = [[AVAudioFile alloc] initForReading:url error:&error];
    if (!file) return 0;
    AVAudioPCMBuffer *buffer = [[AVAudioPCMBuffer alloc] initWithPCMFormat:file.processingFormat frameCapacity:4096];
    long long frames = 0;
    while ([file readIntoBuffer:buffer error:&error] && buffer.frameLength) frames += buffer.frameLength;
    return frames / file.processingFormat.sampleRate;
}

- (void)testARecordingCutOffByAKillStillReads {
    [self record:[self launch]];
    NSString *extension = [self.dir URLByAppendingPathComponent:@"x"].pathExtension;
    for (NSURL *file in [NSFileManager.defaultManager contentsOfDirectoryAtURL:self.dir includingPropertiesForKeys:nil options:0 error:NULL]) {
        if ([file.lastPathComponent hasPrefix:@"cycle-voice-"]) extension = file.pathExtension;
    }
    XCTAssertEqualObjects(extension, @"aac");
    XCTAssertGreaterThan([self secondsReadFrom:[self truncatedRecording:extension]], 5.0, @"60% of a 10 s recording");
}

#pragma mark - The ledger

- (void)testTheSequenceNumberIsOnDiskBeforeTheRecorderExists {
    MiclessSpeech *speech = [self launch];
    __block NSString *atRecorder = nil;
    __weak CycleSpeechTests *weakSelf = self;
    speech.onRecorder = ^{ atRecorder = [weakSelf ledgerText]; };
    NSDictionary *started = [self record:speech];
    XCTAssertEqualObjects(started[@"seq"], @1);
    XCTAssertEqualObjects(started[@"install"], [speech ledger][@"install"]);
    XCTAssertTrue([atRecorder containsString:started[@"id"]], @"%@", atRecorder);
    XCTAssertTrue([atRecorder containsString:@"\"seq\":1"], @"%@", atRecorder);
    NSDictionary *clip = [speech finishClip];
    XCTAssertEqualObjects(clip[@"id"], started[@"id"]);
    XCTAssertEqualObjects(clip[@"seq"], @1);
    XCTAssertEqualObjects(clip[@"mime"], @"audio/aac");
}

- (void)testSequenceNumbersAreNeverReusedAcrossRelaunchOrCancel {
    MiclessSpeech *first = [self launch];
    NSDictionary *a = [self record:first]; // killed while recording
    MiclessSpeech *second = [self launch];
    NSDictionary *b = [self record:second];
    XCTAssertTrue([second cancel]);
    NSDictionary *c = [self record:[self launch]];
    XCTAssertEqualObjects((@[a[@"seq"], b[@"seq"], c[@"seq"]]), (@[@1, @2, @3]));
    XCTAssertEqualObjects(c[@"install"], a[@"install"]);
    NSDictionary *ledger = [[self launch] ledger];
    XCTAssertEqualObjects(ledger[@"highestSeq"], @3);
    XCTAssertEqualObjects(ledger[@"cancelled"], @[@2]);
    XCTAssertEqualObjects([ledger[@"clips"] valueForKey:@"state"], (@[@"waiting", @"cancelled", @"waiting"]));
}

- (void)testATornLastLineLosesNeitherNumbersNorTheNextLine {
    MiclessSpeech *speech = [self launch];
    NSDictionary *a = [self record:speech];
    [speech finishClip];
    [self appendRaw:@"{\"t\":\"start\",\"id\":\"TORN\",\"se"];
    NSDictionary *b = [self record:[self launch]];
    XCTAssertEqualObjects(b[@"seq"], @2);
    XCTAssertEqualObjects(b[@"install"], a[@"install"]);
    NSDictionary *c = [self record:[self launch]];
    XCTAssertEqualObjects(c[@"seq"], @3, @"the line written after the torn one was not swallowed by it");
}

- (void)testAnUnreadableLedgerIsKeptAsideAndANewInstallStarts {
    NSDictionary *a = [self record:[self launch]];
    XCTAssertTrue([@"\0garbage" writeToURL:self.ledgerURL atomically:NO encoding:NSUTF8StringEncoding error:NULL]);
    NSDictionary *b = [self record:[self launch]];
    XCTAssertNotEqualObjects(b[@"install"], a[@"install"]);
    XCTAssertEqualObjects(b[@"seq"], @1);
    NSArray<NSString *> *names = [NSFileManager.defaultManager contentsOfDirectoryAtPath:self.dir.path error:NULL];
    NSArray<NSString *> *aside = [names filteredArrayUsingPredicate:[NSPredicate predicateWithFormat:@"SELF BEGINSWITH 'ledger.jsonl.unreadable-'"]];
    XCTAssertEqual(aside.count, 1u, @"%@", names);
    XCTAssertEqualObjects([NSString stringWithContentsOfFile:[self.dir.path stringByAppendingPathComponent:aside.firstObject ?: @""] encoding:NSUTF8StringEncoding error:NULL], @"\0garbage");
}

- (void)testNothingRecordsWhenTheSequenceNumberCannotBeSaved {
    MiclessSpeech *speech = [self launch];
    XCTAssertNotNil([speech ledger]);
    XCTAssertTrue([NSFileManager.defaultManager setAttributes:@{ NSFilePosixPermissions: @0400 } ofItemAtPath:self.ledgerURL.path error:NULL]);
    NSDictionary *started = nil;
    XCTAssertEqualObjects([speech beginRecording:&started], @"Can't save");
    XCTAssertNil(started);
    XCTAssertEqual(speech.urls.count, 0u, @"no recorder was made");
    XCTAssertNil([speech finishClip]);
}

- (void)testARecorderThatWillNotStartLeavesItsNumberExplained {
    MiclessSpeech *speech = [self launch];
    speech.fake.broken = YES;
    speech.audio = @"";
    NSDictionary *started = nil;
    XCTAssertEqualObjects([speech beginRecording:&started], @"Mic busy");
    XCTAssertEqualObjects([speech ledger][@"cancelled"], @[@1]);
}

- (void)testStopWithNoAudioIsAnErrorAndKeepsTheFile {
    MiclessSpeech *speech = [self launch];
    speech.audio = @"";
    [self record:speech];
    XCTAssertEqualObjects([speech finishClip], (@{ @"error": @"No audio" }));
    XCTAssertTrue([NSFileManager.defaultManager fileExistsAtPath:speech.urls.firstObject.path]);
    XCTAssertEqualObjects([[self launch] ledger][@"cancelled"], @[@1]);
}

// ADTS headers that each announce an 11 byte frame, as the recorder writes them.
- (void)testOnlyAZeroByteFileIsWrittenOffAsEmptyAndAVanishedOneIsMissing {
    const uint8_t frame[] = { 0xFF, 0xF9, 0x4C, 0x60, 0x01, 0x60, 0x00, 0x01, 0x02, 0x03, 0x04 };
    NSData *whole = [NSData dataWithBytes:frame length:sizeof frame];
    for (NSData *content in @[ NSData.data, [whole subdataWithRange:NSMakeRange(0, 9)], whole ]) {
        MiclessSpeech *speech = [self launch];
        [self record:speech]; // killed while recording
        XCTAssertTrue([content writeToURL:speech.urls.firstObject atomically:NO]);
    }
    MiclessSpeech *gone = [self launch];
    [self record:gone];
    XCTAssertTrue([NSFileManager.defaultManager removeItemAtURL:gone.urls.firstObject error:NULL]);
    NSDictionary *ledger = [[self launch] ledger];
    XCTAssertEqualObjects(ledger[@"cancelled"], (@[@1]));
    XCTAssertEqualObjects(ledger[@"missing"], (@[@4]));
    XCTAssertEqualObjects([ledger[@"clips"] valueForKey:@"state"], (@[@"cancelled", @"waiting", @"waiting", @"missing"]));
    XCTAssertTrue([[self ledgerText] containsString:@"\"empty\""], @"%@", [self ledgerText]);
    XCTAssertFalse([[self ledgerText] containsString:@"\"cancelled\""], @"nothing that could start a delete clock was written");
}

- (void)testTheRecordingStillRunningIsNotCancelledBeforeItsFirstFrame {
    MiclessSpeech *speech = [self launch];
    speech.audio = @"";
    [self record:speech];
    XCTAssertEqualObjects([speech ledger][@"cancelled"], @[]);
}

- (void)testAckThenRelaunchStillListsTheClipAsKept {
    MiclessSpeech *speech = [self launch];
    NSString *clipID = [self record:speech][@"id"];
    [speech finishClip];
    XCTAssertEqualObjects([self states:[self launch]], (@{ clipID: @"waiting" }));
    XCTAssertTrue([speech ackClip:clipID]);
    MiclessSpeech *relaunched = [self launch];
    XCTAssertEqualObjects([self states:relaunched], (@{ clipID: @"kept" }));
    XCTAssertEqualObjects([[relaunched keptClips] valueForKey:@"id"], @[clipID]);
    XCTAssertTrue([relaunched receiptClip:clipID]);
    XCTAssertEqualObjects([self states:[self launch]], (@{ clipID: @"receipted" }));
    XCTAssertEqual([relaunched keptClips].count, 1u, @"a receipt starts a clock, it does not delete");
}

#pragma mark - What may be deleted

- (void)testOnlyAckedAndReceiptedOrCancelledRecordingsOverThirtyDaysArePruned {
    NSURL *waited = [self dropKept:@"UNCONFIRMED" daysAgo:60];
    NSURL *unreceipted = [self dropKept:@"ACKONLY" daysAgo:60];
    NSURL *unacked = [self dropKept:@"RECEIPTONLY" daysAgo:60];
    NSURL *both = [self dropKept:@"B31" daysAgo:60];
    NSURL *lateReceipt = [self dropKept:@"LATER" daysAgo:60];
    NSURL *lateAck = [self dropKept:@"LATEA" daysAgo:60];
    NSURL *cancelledLong = [self dropKept:@"C31" daysAgo:31];
    NSURL *cancelledLately = [self dropKept:@"C29" daysAgo:29];
    [self fact:@"acked" clip:@"ACKONLY" daysAgo:60];
    [self fact:@"receipted" clip:@"RECEIPTONLY" daysAgo:60];
    [self fact:@"acked" clip:@"B31" daysAgo:31];
    [self fact:@"receipted" clip:@"B31" daysAgo:31];
    [self fact:@"acked" clip:@"LATER" daysAgo:60];
    [self fact:@"receipted" clip:@"LATER" daysAgo:29];
    [self fact:@"receipted" clip:@"LATEA" daysAgo:60];
    [self fact:@"acked" clip:@"LATEA" daysAgo:29];
    [self fact:@"cancelled" clip:@"C31" daysAgo:31];
    [self fact:@"cancelled" clip:@"C29" daysAgo:29];
    [[self launch] pruneKept];
    NSFileManager *fm = NSFileManager.defaultManager;
    XCTAssertTrue([fm fileExistsAtPath:waited.path], @"never confirmed: kept however old");
    XCTAssertTrue([fm fileExistsAtPath:unreceipted.path], @"ack without receipt");
    XCTAssertTrue([fm fileExistsAtPath:unacked.path], @"receipt without ack");
    XCTAssertFalse([fm fileExistsAtPath:both.path]);
    XCTAssertTrue([fm fileExistsAtPath:lateReceipt.path], @"the 30 days run from the later of the two");
    XCTAssertTrue([fm fileExistsAtPath:lateAck.path], @"the 30 days run from the later of the two");
    XCTAssertFalse([fm fileExistsAtPath:cancelledLong.path]);
    XCTAssertTrue([fm fileExistsAtPath:cancelledLately.path]);
}

- (void)testRecordingsLeftByShellSixAreListedReadableAndNeedAReceiptAndAnAck {
    [self drop:@"cycle-voice-UNSENT.m4a" bytes:@"a closed recording"];
    [self drop:@"cycle-voice-KILLED.m4a" bytes:@"ftyp mdat, no moov"];
    NSURL *sent = [self dropKept:@"SENT" daysAgo:60];
    MiclessSpeech *speech = [self launch];
    XCTAssertEqualObjects([[[speech orphanClips] valueForKey:@"id"] sortedArrayUsingSelector:@selector(compare:)], (@[@"KILLED", @"UNSENT"]));
    XCTAssertEqualObjects([speech keptClip:@"SENT"][@"mime"], @"audio/mp4");
    XCTAssertEqualObjects([speech ledger][@"cancelled"], @[], @"they have no numbers");
    XCTAssertTrue([speech receiptClip:@"SENT"]);
    [speech pruneKept];
    XCTAssertTrue([NSFileManager.defaultManager fileExistsAtPath:sent.path]);
    XCTAssertTrue([speech ackClip:@"KILLED"]);
    XCTAssertTrue([[self ledgerText] containsString:@"acked"], @"an ack of a clip with no start line is still written");
    XCTAssertEqualObjects([[speech keptClips] valueForKey:@"id"], (@[@"KILLED", @"SENT"]));
}

- (void)testASecondReceiptDoesNotRestartTheClock {
    NSURL *file = [self dropKept:@"A" daysAgo:60];
    [self fact:@"acked" clip:@"A" daysAgo:31];
    [self fact:@"receipted" clip:@"A" daysAgo:31];
    XCTAssertTrue([self.speech receiptClip:@"A"]);
    XCTAssertFalse([NSFileManager.defaultManager fileExistsAtPath:file.path]);
}

- (void)testAReceiptThatCannotBeSavedSaysSo {
    XCTAssertNotNil([self.speech ledger]);
    XCTAssertTrue([NSFileManager.defaultManager setAttributes:@{ NSFilePosixPermissions: @0400 } ofItemAtPath:self.ledgerURL.path error:NULL]);
    XCTAssertFalse([self.speech receiptClip:@"A"]);
}

#pragma mark - Interruptions

- (void)post:(NSNotificationName)name key:(NSString *)key value:(NSUInteger)value {
    [NSNotificationCenter.defaultCenter postNotificationName:name object:AVAudioSession.sharedInstance userInfo:@{ key: @(value) }];
    [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.1]];
}

- (void)testACallOrAnUnpluggedMicFinishesTheRecordingAndKeepsIt {
    NSArray *events = @[ @[AVAudioSessionInterruptionNotification, AVAudioSessionInterruptionTypeKey, @(AVAudioSessionInterruptionTypeBegan)],
                         @[AVAudioSessionRouteChangeNotification, AVAudioSessionRouteChangeReasonKey, @(AVAudioSessionRouteChangeReasonOldDeviceUnavailable)] ];
    for (NSArray *event in events) {
        MiclessSpeech *speech = [self launch];
        __block int silences = 0, interrupts = 0;
        speech.onSilence = ^{ silences++; };
        speech.onInterrupt = ^{ interrupts++; };
        NSString *clipID = [self record:speech][@"id"];
        [self post:event[0] key:event[1] value:[event[2] unsignedIntegerValue]];
        XCTAssertEqual(silences, 1, @"%@", event[0]);
        XCTAssertEqual(interrupts, 1, @"%@", event[0]);
        XCTAssertNil([speech valueForKey:@"recorder"], @"%@", event[0]);
        XCTAssertEqualObjects([speech finishClip][@"id"], clipID, @"%@", event[0]);
        XCTAssertEqualObjects([speech ledger][@"cancelled"], @[], @"%@", event[0]);
        XCTAssertTrue([NSFileManager.defaultManager fileExistsAtPath:speech.urls.firstObject.path], @"%@", event[0]);
    }
}

- (void)testOtherRouteChangesLeaveTheRecordingRunning {
    MiclessSpeech *speech = [self launch];
    [self record:speech];
    [self post:AVAudioSessionRouteChangeNotification key:AVAudioSessionRouteChangeReasonKey value:AVAudioSessionRouteChangeReasonCategoryChange];
    [self post:AVAudioSessionRouteChangeNotification key:AVAudioSessionRouteChangeReasonKey value:AVAudioSessionRouteChangeReasonNewDeviceAvailable];
    [self post:AVAudioSessionInterruptionNotification key:AVAudioSessionInterruptionTypeKey value:AVAudioSessionInterruptionTypeEnded];
    XCTAssertNotNil([speech valueForKey:@"recorder"]);
    [speech finishClip];
}

#pragma mark - Files

- (void)testOrphansListEveryUnackedClipWithItsIdAndBytes {
    [self drop:@"cycle-voice-AAA.m4a" bytes:@"one"];
    [self drop:@"cycle-voice-BBB.aac" bytes:@"two"];
    NSArray<NSDictionary *> *orphans = [[self.speech orphanClips] sortedArrayUsingDescriptors:@[[NSSortDescriptor sortDescriptorWithKey:@"id" ascending:YES]]];
    XCTAssertEqual(orphans.count, 2u);
    XCTAssertEqualObjects(orphans[0][@"id"], @"AAA");
    XCTAssertEqualObjects(orphans[0][@"audio"], [@"one" dataUsingEncoding:NSUTF8StringEncoding]);
    XCTAssertEqualObjects(orphans[0][@"mime"], @"audio/mp4");
    XCTAssertEqualObjects(orphans[1][@"id"], @"BBB");
    XCTAssertEqualObjects(orphans[1][@"mime"], @"audio/aac");
}

- (void)testOrphansIgnoreOtherFilesAndNeverDeleteEmptyOnes {
    [self drop:@"notes.txt" bytes:@"x"];
    NSURL *empty = [self drop:@"cycle-voice-EMPTY.m4a" bytes:@""];
    XCTAssertEqual([self.speech orphanClips].count, 0u);
    XCTAssertTrue([NSFileManager.defaultManager fileExistsAtPath:empty.path]);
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
    [self.speech setValue:[[FakeRecorder alloc] init] forKey:@"recorder"];
    XCTAssertEqualObjects([[self.speech orphanClips] valueForKey:@"id"], @[@"OLD"]);
    XCTAssertFalse([self.speech ackClip:@"LIVE"], @"an ack never deletes the live file");
    XCTAssertTrue([NSFileManager.defaultManager fileExistsAtPath:live.path]);
    XCTAssertTrue([NSFileManager.defaultManager fileExistsAtPath:justStarted.path]);
    [self.speech setValue:@"NEW" forKey:@"clipID"];
    [self.speech orphanClips];
    XCTAssertTrue([NSFileManager.defaultManager fileExistsAtPath:justStarted.path], @"a recording with no bytes yet is not removed");
    XCTAssertEqualObjects([self.speech finishClip][@"audio"], [@"half" dataUsingEncoding:NSUTF8StringEncoding], @"stop still returns it");
    [NSFileManager.defaultManager removeItemAtURL:otherSpelling error:NULL];
}

- (void)testStartingWhileARecordingIsLiveKeepsTheFirstOne {
    MiclessSpeech *speech = [self launch];
    NSDictionary *first = [self start:speech];
    NSDictionary *second = [self start:speech];
    XCTAssertEqualObjects((@[first[@"seq"], second[@"seq"]]), (@[@1, @2]));
    XCTAssertEqualObjects([[speech orphanClips] valueForKey:@"id"], @[first[@"id"]]);
    XCTAssertEqualObjects([speech orphanClips].firstObject[@"audio"], [self bytes:@"some soundtail"]);
    XCTAssertEqualObjects([speech ledger][@"cancelled"], @[]);
    [speech finishClip];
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

#pragma mark - After review

- (NSData *)bytes:(NSString *)text { return [text dataUsingEncoding:NSUTF8StringEncoding]; }

- (NSDictionary *)start:(CycleSpeech *)speech {
    XCTestExpectation *done = [self expectationWithDescription:@"start"];
    __block NSDictionary *out = nil;
    [speech startWithCompletion:^(NSDictionary *started, NSString *error) { XCTAssertNil(error); out = started; [done fulfill]; }];
    [self waitForExpectations:@[done] timeout:5];
    return out;
}

/// One bridge command: its result, or @{@"error": ...}.
- (id)send:(CycleBridge *)bridge cmd:(NSString *)cmd args:(NSDictionary *)args {
    XCTestExpectation *done = [self expectationWithDescription:cmd];
    __block id out = nil;
    [bridge dispatchCommand:cmd args:args completion:^(id result, NSString *error) { out = error ? @{ @"error": error } : result; [done fulfill]; }];
    [self waitForExpectations:@[done] timeout:5];
    return out;
}

- (CycleBridge *)bridgeFor:(CycleSpeech *)speech {
    CycleBridge *bridge = [[CycleBridge alloc] initWithStore:(id _Nonnull)nil notifier:(id _Nonnull)nil];
    bridge.evaluateJS = ^(NSString *js) {};
    [speech wireBridge:bridge];
    return bridge;
}

- (void)testTheWiredBridgeKeepsOneRecordingFromStartToLedger {
    MiclessSpeech *speech = [self launch];
    CycleBridge *bridge = [self bridgeFor:speech];
    NSDictionary *started = [self send:bridge cmd:@"speech.start" args:@{}];
    NSString *clipID = started[@"id"];
    XCTAssertEqualObjects(started[@"seq"], @1);
    [bridge speechInterrupted]; // the app went to the background
    NSDictionary *clip = [self send:bridge cmd:@"speech.stop" args:@{}];
    XCTAssertEqualObjects(clip[@"id"], clipID);
    NSString *base64 = [[self bytes:@"some soundtail"] base64EncodedStringWithOptions:0];
    XCTAssertTrue([[clip description] containsString:base64], @"%@", clip);
    NSArray *orphans = [self send:bridge cmd:@"speech.orphans" args:@{}];
    XCTAssertEqualObjects([orphans valueForKey:@"id"], @[clipID]);
    XCTAssertEqualObjects([self send:bridge cmd:@"speech.ack" args:@{ @"id": clipID }], NSNull.null);
    XCTAssertFalse([NSFileManager.defaultManager fileExistsAtPath:speech.urls.firstObject.path]);
    XCTAssertEqualObjects([[speech keptClips] valueForKey:@"why"], @[@"sent"]);
    XCTAssertEqualObjects([self send:bridge cmd:@"speech.receipt" args:@{ @"id": clipID }], NSNull.null);
    NSDictionary *ledger = [self send:bridge cmd:@"speech.ledger" args:@{}];
    XCTAssertEqualObjects([ledger[@"clips"] valueForKey:@"state"], @[@"receipted"]);
    XCTAssertTrue([[self ledgerText] containsString:@"\"acked\""]);
    XCTAssertFalse([[self ledgerText] containsString:@"\"cancelled\""]);
}

- (void)testALedgerThatCannotBeReadIsNotSetAside {
    NSDictionary *a = [self record:[self launch]];
    NSFileManager *fm = NSFileManager.defaultManager;
    XCTAssertTrue([fm setAttributes:@{ NSFilePosixPermissions: @0000 } ofItemAtPath:self.ledgerURL.path error:NULL]);
    NSDictionary *started = nil;
    XCTAssertEqualObjects([[self launch] beginRecording:&started], @"Can't save");
    XCTAssertNil([[self launch] ledger]);
    NSArray<NSString *> *names = [fm contentsOfDirectoryAtPath:self.dir.path error:NULL];
    XCTAssertEqual([names filteredArrayUsingPredicate:[NSPredicate predicateWithFormat:@"SELF CONTAINS 'unreadable'"]].count, 0u, @"%@", names);
    XCTAssertTrue([fm setAttributes:@{ NSFilePosixPermissions: @0600 } ofItemAtPath:self.ledgerURL.path error:NULL]);
    NSDictionary *b = [self record:[self launch]];
    XCTAssertEqualObjects(b[@"install"], a[@"install"]);
    XCTAssertEqualObjects(b[@"seq"], @2);
}

- (void)testARecorderThatRefusesToRecordWritesTheEmptyFact {
    MiclessSpeech *speech = [self launch];
    speech.fake.refuses = YES;
    NSDictionary *started = nil;
    XCTAssertEqualObjects([speech beginRecording:&started], @"Mic busy");
    XCTAssertTrue([[self ledgerText] containsString:@"\"empty\""], @"%@", [self ledgerText]);
    XCTAssertEqualObjects([speech ledger][@"cancelled"], @[@1]);
}

- (void)testStopThatFindsNoAudioWritesTheEmptyFact {
    MiclessSpeech *speech = [self launch];
    speech.audio = @"";
    [self record:speech];
    [speech finishClip];
    XCTAssertTrue([[self ledgerText] containsString:@"\"empty\""], @"%@", [self ledgerText]);
}

/// A file that is gone, or cannot be read, may have held a recording. Reporting it as cancelled would hide the loss.
- (void)testStopThatCannotReadTheFileDoesNotWriteItOff {
    MiclessSpeech *gone = [self launch];
    [self record:gone];
    XCTAssertTrue([NSFileManager.defaultManager removeItemAtURL:gone.urls.firstObject error:NULL]);
    XCTAssertEqualObjects([gone finishClip], (@{ @"error": @"No audio" }));
    MiclessSpeech *locked = [self launch];
    [self record:locked];
    XCTAssertEqual(chmod(locked.urls.firstObject.fileSystemRepresentation, 0), 0);
    XCTAssertEqualObjects([locked finishClip], (@{ @"error": @"No audio" }));
    NSDictionary *ledger = [[self launch] ledger];
    XCTAssertEqualObjects(ledger[@"cancelled"], @[]);
    XCTAssertEqualObjects(ledger[@"missing"], @[@1]);
    XCTAssertEqualObjects([ledger[@"clips"] valueForKey:@"state"], (@[@"missing", @"waiting"]));
}

/// iOS still asking for the microphone when the page went away: nothing may start recording for a page that is gone.
- (void)testAReloadWhileTheMicPromptIsUpStartsNoRecording {
    MiclessSpeech *speech = [self launch];
    XCTestExpectation *answered = [self expectationWithDescription:@"start answered"];
    [speech startWithCompletion:^(NSDictionary *started, NSString *error) {
        XCTAssertNil(started);
        XCTAssertEqualObjects(error, @"Speech stopped");
        [answered fulfill];
    }];
    [[self bridgeFor:speech] pageWillReload]; // the answer to the prompt is still queued on the main queue
    [self waitForExpectations:@[answered] timeout:5];
    XCTAssertEqual(speech.urls.count, 0u);
}

/// Interrupted and never stopped: listed, ackable, and not handed out again.
- (void)testAnInterruptedRecordingIsListedAndCanBeAcked {
    MiclessSpeech *speech = [self launch];
    NSString *clipID = [self record:speech][@"id"];
    [speech interrupt];
    XCTAssertEqualObjects([[speech orphanClips] valueForKey:@"id"], @[clipID]);
    XCTAssertEqualObjects([speech orphanClips].firstObject[@"audio"], [self bytes:@"some soundtail"]);
    XCTAssertTrue([speech ackClip:clipID]);
    XCTAssertEqual([speech orphanClips].count, 0u);
    XCTAssertNil([speech finishClip]);
    XCTAssertFalse([[self ledgerText] containsString:@"\"empty\""]);
}

- (void)testAPageReloadFinishesTheRecording {
    MiclessSpeech *speech = [self launch];
    NSMutableArray *awake = [NSMutableArray array];
    speech.setAwake = ^(BOOL on) { [awake addObject:@(on)]; };
    CycleBridge *bridge = [self bridgeFor:speech];
    NSDictionary *started = [self send:bridge cmd:@"speech.start" args:@{}];
    [bridge pageWillReload];
    XCTAssertNil([speech valueForKey:@"recorder"]);
    XCTAssertEqualObjects(awake, (@[@NO, @YES, @NO])); // the first NO is -start closing whatever ran before
    NSArray *orphans = [self send:bridge cmd:@"speech.orphans" args:@{}];
    XCTAssertEqualObjects([orphans valueForKey:@"id"], @[started[@"id"]]);
}

/// The recorder stops without being asked: the clip is finished, kept, and the page is told.
- (void)assertEndsOnItsOwn:(void (^)(MiclessSpeech *speech))event name:(NSString *)name {
    MiclessSpeech *speech = [self launch];
    __block int interrupts = 0;
    speech.onInterrupt = ^{ interrupts++; };
    NSString *clipID = [self record:speech][@"id"];
    event(speech);
    XCTAssertEqual(interrupts, 1, @"%@", name);
    XCTAssertNil([speech valueForKey:@"recorder"], @"%@", name);
    XCTAssertEqualObjects([speech finishClip][@"id"], clipID, @"%@", name);
}

- (void)testARecorderThatFinishesByItselfEndsTheClip {
    SEL finished = @selector(audioRecorderDidFinishRecording:successfully:);
    XCTAssertTrue([self.speech respondsToSelector:finished]);
    if (![self.speech respondsToSelector:finished]) return;
    // Storage full: the recorder gives up, and what it captured stays.
    [self assertEndsOnItsOwn:^(MiclessSpeech *speech) {
        [(id<AVAudioRecorderDelegate>)speech audioRecorderDidFinishRecording:(AVAudioRecorder *)speech.fake successfully:NO];
        XCTAssertEqualObjects([speech orphanClips].lastObject[@"audio"], [self bytes:@"some soundtail"]);
    } name:@"didFinish"];
}

- (void)testARecorderThatStopsRecordingEndsTheClip {
    [self assertEndsOnItsOwn:^(MiclessSpeech *speech) { speech.fake.stopped = YES; [speech poll]; } name:@"isRecording NO"];
}

- (void)testAnEncodeErrorEndsTheClipAndSaysSo {
    __block NSString *said = nil;
    [self assertEndsOnItsOwn:^(MiclessSpeech *speech) {
        speech.onError = ^(NSString *message) { said = message; };
        [(id<AVAudioRecorderDelegate>)speech audioRecorderEncodeErrorDidOccur:(AVAudioRecorder *)speech.fake error:nil];
    } name:@"encode error"];
    XCTAssertEqualObjects(said, @"Mic busy");
}

- (void)testAMediaServicesResetEndsTheClip {
    [self assertEndsOnItsOwn:^(MiclessSpeech *speech) {
        [NSNotificationCenter.defaultCenter postNotificationName:AVAudioSessionMediaServicesWereResetNotification object:nil];
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.1]];
    } name:@"media reset"];
}

- (void)testOrphansCanBeListedWithoutAudioAndReadOneAtATime {
    MiclessSpeech *speech = [self launch];
    NSDictionary *started = [self record:speech];
    [speech finishClip];
    [self drop:@"cycle-voice-SIX.m4a" bytes:@"old"];
    CycleBridge *bridge = [self bridgeFor:speech];
    NSArray<NSDictionary *> *list = [[self send:bridge cmd:@"speech.orphans" args:@{ @"list": @YES }]
        sortedArrayUsingDescriptors:@[[NSSortDescriptor sortDescriptorWithKey:@"bytes" ascending:NO]]];
    XCTAssertEqual(list.count, 2u);
    XCTAssertEqualObjects([NSSet setWithArray:list[0].allKeys], ([NSSet setWithArray:@[@"id", @"seq", @"install", @"at", @"bytes", @"mime"]]));
    XCTAssertEqualObjects(list[0][@"id"], started[@"id"]);
    XCTAssertEqualObjects(list[0][@"seq"], @1);
    XCTAssertEqualObjects(list[0][@"install"], started[@"install"]);
    XCTAssertEqualObjects(list[0][@"bytes"], @14);
    XCTAssertEqualObjects(list[0][@"mime"], @"audio/aac");
    XCTAssertGreaterThan([list[0][@"at"] longLongValue], 0);
    XCTAssertEqualObjects(list[1][@"seq"], NSNull.null);
    NSDictionary *one = [self send:bridge cmd:@"speech.orphanRead" args:@{ @"id": @"SIX" }];
    NSArray<NSDictionary *> *all = [self send:bridge cmd:@"speech.orphans" args:@{}];
    XCTAssertEqualObjects(one, [all filteredArrayUsingPredicate:[NSPredicate predicateWithFormat:@"id == 'SIX'"]].firstObject);
    XCTAssertNotNil([self send:bridge cmd:@"speech.orphanRead" args:@{ @"id": @"NOPE" }][@"error"]);
}

- (void)testTheScreenIsHeldFromStartUntilEveryKindOfEnd {
    for (NSString *end in @[@"finishClip", @"cancel", @"interrupt"]) {
        MiclessSpeech *speech = [self launch];
        NSMutableArray *calls = [NSMutableArray array];
        speech.setAwake = ^(BOOL on) { [calls addObject:@(on)]; };
        [self record:speech];
        XCTAssertEqualObjects(calls, @[@YES], @"%@", end);
        if ([end isEqualToString:@"finishClip"]) [speech finishClip];
        else if ([end isEqualToString:@"cancel"]) [speech cancel];
        else [speech interrupt];
        XCTAssertEqualObjects(calls, (@[@YES, @NO]), @"%@", end);
    }
}

- (void)testStopAndInterruptFlushTheRecorderBeforeTheFileIsRead {
    MiclessSpeech *stopped = [self launch];
    [self record:stopped];
    XCTAssertEqualObjects([stopped finishClip][@"audio"], [self bytes:@"some soundtail"]);
    MiclessSpeech *interrupted = [self launch];
    [self record:interrupted];
    [interrupted interrupt];
    XCTAssertEqualObjects([interrupted finishClip][@"audio"], [self bytes:@"some soundtail"]);
}

- (void)testAnAckThatCannotBeSavedKeepsTheFile {
    MiclessSpeech *speech = [self launch];
    NSString *clipID = [self record:speech][@"id"];
    [speech finishClip];
    XCTAssertTrue([NSFileManager.defaultManager setAttributes:@{ NSFilePosixPermissions: @0400 } ofItemAtPath:self.ledgerURL.path error:NULL]);
    XCTAssertFalse([speech ackClip:clipID]);
    XCTAssertTrue([NSFileManager.defaultManager fileExistsAtPath:speech.urls.firstObject.path]);
}

- (void)testCancelWritesItsLine {
    MiclessSpeech *speech = [self launch];
    [self record:speech];
    XCTAssertTrue([speech cancel]);
    XCTAssertTrue([[self ledgerText] containsString:@"\"cancelled\""], @"%@", [self ledgerText]);
}

/// Does the real recorder put frames on disk while it records, or only at -stop? Decides whether a kill keeps the words.
- (void)testTheRealRecorderWritesAsItGoes {
    NSError *error = nil;
    XCTAssertTrue([[[CycleSpeech alloc] init] activateSession:&error], @"%@", error);
    NSURL *url = [self.dir URLByAppendingPathComponent:@"real.aac"];
    AVAudioRecorder *recorder = [[AVAudioRecorder alloc] initWithURL:url settings:CycleSpeech.recorderSettings error:&error];
    BOOL prepared = [recorder prepareToRecord], recording = prepared && [recorder record];
    NSLog(@"PROBE prepared %d recording %d error %@", prepared, recording, error);
    if (!recording) XCTSkip(@"no audio input on this simulator");
    unsigned long long (^size)(void) = ^{ return [NSFileManager.defaultManager attributesOfItemAtPath:url.path error:NULL].fileSize; };
    NSURL *copy = [self.dir URLByAppendingPathComponent:@"copy.aac"];
    for (int second = 1; second <= 5; second++) {
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:1]];
        NSLog(@"PROBE second %d size %llu recorder time %.2f", second, size(), recorder.currentTime);
        if (second == 4) XCTAssertTrue([NSFileManager.defaultManager copyItemAtURL:url toURL:copy error:&error], @"%@", error);
    }
    double fromCopy = [self secondsReadFrom:copy];
    unsigned long long copied = [NSFileManager.defaultManager attributesOfItemAtPath:copy.path error:NULL].fileSize;
    [recorder stop];
    NSLog(@"PROBE copy at 4 s: %llu bytes, %.2f s decoded; after stop: %llu bytes, %.2f s", copied, fromCopy, size(), [self secondsReadFrom:url]);
    XCTAssertGreaterThan(fromCopy, 2.0, @"a copy taken at 4 s, mid-recording");
}

@end
