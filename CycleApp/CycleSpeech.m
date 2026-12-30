#import "CycleSpeech.h"

#import <AVFoundation/AVFoundation.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

#import "CycleBridge.h"
#import "CycleStore.h"

// Silence detection polls the recorder's average power. Both numbers are guesses (dB, 0 = full scale): speech above
// SPEECH_DB counts as heard, then SILENCE_MS below it ends the turn. Tune on a device.
static const float SPEECH_DB = -35.0f;
static const NSTimeInterval SILENCE_S = 1.8;
static const NSTimeInterval POLL_S = 0.1;
static const long long KEEP_MS = 30LL * 24 * 60 * 60 * 1000;

@interface CycleSpeech () <AVAudioRecorderDelegate>
@property (nonatomic, strong) AVAudioRecorder *recorder;
@property (nonatomic, strong) NSURL *url;
@property (nonatomic, strong) NSTimer *meter;
@property (nonatomic, assign) BOOL heardSpeech;
@property (nonatomic, assign) NSTimeInterval quietSince; // 0 while loud
@property (nonatomic, assign) NSUInteger generation;     // a permission prompt answered after cancel must not start a recording
@property (nonatomic, copy) NSString *clipID;            // the recording's file name stem; the page acks it once its copy is durable
@property (nonatomic, copy) NSDictionary *started;       // {id, seq, install} of the recording in self.url
@property (nonatomic, strong) NSArray<id<NSObject>> *observers;
@end

static NSString *const kClipPrefix = @"cycle-voice-";
// ADTS AAC: every frame carries its own header, so a file cut off by a kill still plays up to its last whole frame.
static NSString *const kClipExtension = @"aac";
// Recordings made by shells 3-6. An .m4a plays only if it was closed properly; still listed, read and moved.
static NSString *const kOldExtension = @"m4a";
static NSString *const kLedgerName = @"ledger.jsonl";
// Kept files are cycle-kept-<ms kept>-<why>-<id>.<ext>. The time is in the name because a move keeps the file's old dates.
static NSString *const kKeptPrefix = @"cycle-kept-";

static BOOL CyclePlainClipID(NSString *clipID) {
    return clipID.length && [clipID isEqualToString:clipID.lastPathComponent] && ![clipID hasPrefix:@"."];
}

static BOOL CycleIsClipFile(NSURL *url) {
    return [url.pathExtension isEqualToString:kClipExtension] || [url.pathExtension isEqualToString:kOldExtension];
}

static NSString *CycleMime(NSURL *url) {
    return [url.pathExtension isEqualToString:kOldExtension] ? @"audio/mp4" : @"audio/aac";
}

/// NO only when no audio was captured: no file, less than an ADTS header, or less than the first ADTS frame. Bytes that do not
/// look like ADTS count as audio, so a file that cannot be judged is never written off.
static BOOL CycleHasAudio(NSURL *url) {
    NSData *data = [NSData dataWithContentsOfURL:url];
    if (!data.length) return NO;
    const uint8_t *b = data.bytes;
    if (b[0] != 0xFF) return YES;
    if (data.length < 7) return NO;
    if ((b[1] & 0xF6) != 0xF0) return YES;
    NSUInteger frame = ((b[3] & 3u) << 11) | (b[4] << 3) | (b[5] >> 5);
    return data.length >= frame;
}

static long long CycleNowMs(void) {
    return (long long)(NSDate.date.timeIntervalSince1970 * 1000);
}

@implementation CycleSpeech

+ (NSDictionary *)recorderSettings {
    // 48kHz mono AAC at 96kbps. 16kHz at AVAudioQualityMedium (~32kbps) cost accuracy: in a 2026-11-06 bake-off on real phone
    // voice memos, the 48k/96k variant had fewer misheard words for nearly every model (nova-3 11 -> 7, gemini-3.5-transcribe
    // 6 -> 3). About 12KB per second uploaded, far under the box's 25MB cap.
    return @{ AVFormatIDKey: @(kAudioFormatMPEG4AAC), AVSampleRateKey: @48000, AVNumberOfChannelsKey: @1, AVEncoderBitRateKey: @96000, AVEncoderAudioQualityKey: @(AVAudioQualityHigh) };
}

/// A phone call, or the input going away (headset unplugged), ends the recording and keeps its file. Other route changes
/// (our own category change, a new device plugged in) leave the recorder running.
- (instancetype)init {
    if ((self = [super init])) {
        __weak CycleSpeech *weakSelf = self;
        NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
        id a = [center addObserverForName:AVAudioSessionInterruptionNotification object:nil queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *note) {
            if ([note.userInfo[AVAudioSessionInterruptionTypeKey] unsignedIntegerValue] == AVAudioSessionInterruptionTypeBegan) [weakSelf interrupt];
        }];
        id b = [center addObserverForName:AVAudioSessionRouteChangeNotification object:nil queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *note) {
            if ([note.userInfo[AVAudioSessionRouteChangeReasonKey] unsignedIntegerValue] == AVAudioSessionRouteChangeReasonOldDeviceUnavailable) [weakSelf interrupt];
        }];
        id c = [center addObserverForName:AVAudioSessionMediaServicesWereResetNotification object:nil queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *note) {
            [weakSelf interrupt];
        }];
        _observers = @[a, b, c];
    }
    return self;
}

- (void)dealloc {
    for (id<NSObject> observer in _observers) [NSNotificationCenter.defaultCenter removeObserver:observer];
}

/// Application Support, not tmp: iOS purges tmp, and a clip must survive until the page acks it.
- (NSURL *)voiceDirectory {
    if (_voiceDirectory) return _voiceDirectory;
    NSURL *support = [NSFileManager.defaultManager URLsForDirectory:NSApplicationSupportDirectory inDomains:NSUserDomainMask].firstObject;
    _voiceDirectory = [support URLByAppendingPathComponent:@"CycleVoice" isDirectory:YES];
    return _voiceDirectory;
}

- (NSURL *)keptDirectory {
    if (_keptDirectory) return _keptDirectory;
    _keptDirectory = [self.voiceDirectory.URLByDeletingLastPathComponent URLByAppendingPathComponent:@"CycleVoiceKept" isDirectory:YES];
    return _keptDirectory;
}

- (NSURL *)urlForClipID:(NSString *)clipID extension:(NSString *)extension {
    return [self.voiceDirectory URLByAppendingPathComponent:[NSString stringWithFormat:@"%@%@.%@", kClipPrefix, clipID, extension]];
}

/// The un-acked file of a clip, whichever format it was recorded in.
- (NSURL *)urlForClipID:(NSString *)clipID {
    NSURL *old = [self urlForClipID:clipID extension:kOldExtension];
    return [NSFileManager.defaultManager fileExistsAtPath:old.path] ? old : [self urlForClipID:clipID extension:kClipExtension];
}

#pragma mark - Ledger

// One JSON object per line, only ever appended: {t: install|start|empty|acked|receipted|cancelled, ...}. `empty` is a number that
// captured nothing; it is reported as cancelled but, unlike a cancel, starts no delete clock.

- (NSURL *)ledgerURL {
    return [self.voiceDirectory URLByAppendingPathComponent:kLedgerName];
}

/// NO when the line is not on disk (fsynced). A torn last line is closed off first, so it cannot swallow this one.
- (BOOL)appendFact:(NSDictionary *)fact {
    NSError *error = nil;
    if (![NSFileManager.defaultManager createDirectoryAtURL:self.voiceDirectory withIntermediateDirectories:YES attributes:nil error:&error]) {
        NSLog(@"[Cycle] could not create the voice folder: %@", error);
        return NO;
    }
    NSData *json = [NSJSONSerialization dataWithJSONObject:fact options:NSJSONWritingSortedKeys error:&error];
    if (!json) { NSLog(@"[Cycle] could not encode ledger fact %@: %@", fact, error); return NO; }
    int fd = open(self.ledgerURL.fileSystemRepresentation, O_RDWR | O_APPEND | O_CREAT, 0600);
    if (fd < 0) { NSLog(@"[Cycle] could not open the ledger: %s", strerror(errno)); return NO; }
    struct stat info;
    char last = '\n';
    BOOL ok = fstat(fd, &info) == 0 && (info.st_size == 0 || pread(fd, &last, 1, info.st_size - 1) == 1);
    NSMutableData *line = [NSMutableData data];
    if (last != '\n') [line appendBytes:"\n" length:1];
    [line appendData:json];
    [line appendBytes:"\n" length:1];
    ok = ok && CycleWriteSynced(fd, line) && (info.st_size > 0 || CycleSyncDirectory(self.voiceDirectory));
    if (!ok) NSLog(@"[Cycle] could not write the ledger: %s", strerror(errno));
    close(fd);
    return ok;
}

/// Every whole line of the ledger; a torn one is skipped (nothing is recorded until its start line is fsynced). Creates the
/// ledger with a new install id when there is none. One that was read and names no install is renamed aside first.
/// nil when the ledger cannot be read or written.
- (NSArray<NSDictionary *> *)ledgerFacts {
    NSURL *url = self.ledgerURL;
    BOOL exists = [NSFileManager.defaultManager fileExistsAtPath:url.path];
    NSError *error = nil;
    NSData *data = exists ? [NSData dataWithContentsOfURL:url options:0 error:&error] : nil;
    // A locked phone or an I/O error says nothing about the contents: leave it, and read again next time.
    if (exists && !data) { NSLog(@"[Cycle] could not read the ledger: %@", error); return nil; }
    NSMutableArray<NSDictionary *> *facts = [NSMutableArray array];
    BOOL named = NO;
    const char *bytes = data.bytes;
    for (NSUInteger from = 0, i = 0; i <= data.length; i++) {
        if (i < data.length && bytes[i] != '\n') continue;
        id fact = i > from ? [NSJSONSerialization JSONObjectWithData:[data subdataWithRange:NSMakeRange(from, i - from)] options:0 error:NULL] : nil;
        from = i + 1;
        if (![fact isKindOfClass:NSDictionary.class]) continue;
        if ([fact[@"t"] isEqual:@"install"]) named = YES;
        [facts addObject:fact];
    }
    if (named) return facts;
    if (data.length) {
        NSURL *aside = [url URLByAppendingPathExtension:[NSString stringWithFormat:@"unreadable-%lld", CycleNowMs()]];
        NSLog(@"[Cycle] ledger names no install, kept aside as %@", aside.lastPathComponent);
        if (![NSFileManager.defaultManager moveItemAtURL:url toURL:aside error:&error]) {
            NSLog(@"[Cycle] could not set the ledger aside: %@", error);
            return nil;
        }
    }
    NSDictionary *install = @{ @"t": @"install", @"install": NSUUID.UUID.UUIDString };
    return [self appendFact:install] ? @[install] : nil;
}

/// What the facts add up to: {install, highestSeq, clips: id -> {id, seq, state}, acked, receipted, cancelled: id -> ms,
/// starts: id -> {seq, install, at}}.
/// nil when the ledger cannot be used.
- (NSDictionary *)ledgerState {
    NSArray<NSDictionary *> *facts = [self ledgerFacts];
    if (!facts) return nil;
    NSString *install = nil;
    long long highest = 0;
    NSMutableDictionary<NSString *, NSMutableDictionary *> *clips = [NSMutableDictionary dictionary];
    NSMutableDictionary *starts = [NSMutableDictionary dictionary];
    NSMutableSet *empty = [NSMutableSet set];
    NSMutableDictionary *acked = [NSMutableDictionary dictionary], *receipted = [NSMutableDictionary dictionary], *cancelled = [NSMutableDictionary dictionary];
    for (NSDictionary *fact in facts) {
        NSString *type = fact[@"t"], *clipID = fact[@"id"];
        if ([type isEqualToString:@"install"]) { install = fact[@"install"]; continue; }
        if ([type isEqualToString:@"start"]) {
            highest = MAX(highest, [fact[@"seq"] longLongValue]);
            clips[clipID] = [@{ @"id": clipID, @"seq": fact[@"seq"], @"state": @"waiting" } mutableCopy];
            starts[clipID] = @{ @"seq": fact[@"seq"], @"install": install, @"at": fact[@"at"] };
        } else if ([type isEqualToString:@"empty"]) {
            [empty addObject:clipID];
            if ([clips[clipID][@"state"] isEqualToString:@"waiting"]) clips[clipID][@"state"] = @"cancelled";
        } else if ([type isEqualToString:@"acked"]) {
            if (!acked[clipID]) acked[clipID] = fact[@"at"];
            if ([clips[clipID][@"state"] isEqualToString:@"waiting"]) clips[clipID][@"state"] = @"kept";
        } else if ([type isEqualToString:@"cancelled"]) {
            if (!cancelled[clipID]) cancelled[clipID] = fact[@"at"];
            if (!receipted[clipID]) clips[clipID][@"state"] = @"cancelled";
        } else if ([type isEqualToString:@"receipted"]) {
            if (!receipted[clipID]) receipted[clipID] = fact[@"at"];
            clips[clipID][@"state"] = @"receipted";
        }
    }
    return @{ @"install": install, @"highestSeq": @(highest), @"clips": clips, @"acked": acked, @"receipted": receipted, @"cancelled": cancelled, @"empty": empty, @"starts": starts };
}

/// The clip being recorded right now. An interrupted one that nobody stopped is not live: it can be listed and acked.
- (NSString *)liveClipID {
    return self.recorder ? self.clipID : nil;
}

- (BOOL)hasKeptFile:(NSString *)clipID {
    return [[[self keptFiles] valueForKey:@"id"] containsObject:clipID];
}

- (NSDictionary *)ledger {
    NSDictionary *state = [self ledgerState];
    if (!state) return nil;
    NSArray<NSDictionary *> *clips = [[state[@"clips"] allValues] sortedArrayUsingDescriptors:@[[NSSortDescriptor sortDescriptorWithKey:@"seq" ascending:YES]]];
    NSMutableArray *cancelled = [NSMutableArray array], *missing = [NSMutableArray array], *rows = [NSMutableArray array];
    for (NSDictionary *clip in clips) {
        NSString *clipID = clip[@"id"];
        NSMutableDictionary *row = [clip mutableCopy];
        BOOL wasEmpty = [state[@"empty"] containsObject:clipID];
        if ([row[@"state"] isEqualToString:@"waiting"] && ![clipID isEqualToString:[self liveClipID]]) {
            NSString *path = [self urlForClipID:clipID].path;
            NSDictionary *attrs = [NSFileManager.defaultManager attributesOfItemAtPath:path error:NULL];
            if (attrs && !attrs.fileSize) { // killed before the first byte; written down so it stays explained
                if (![self appendClip:clipID fact:@"empty"]) return nil;
                wasEmpty = YES;
                row[@"state"] = @"cancelled";
            } else if (!attrs && ![self hasKeptFile:clipID]) {
                row[@"state"] = @"missing"; // a lost recording: the server must see the gap
                [missing addObject:row[@"seq"]];
            }
        }
        if (state[@"cancelled"][clipID] || (wasEmpty && [row[@"state"] isEqualToString:@"cancelled"])) [cancelled addObject:row[@"seq"]];
        [rows addObject:[row copy]];
    }
    return @{ @"install": state[@"install"], @"highestSeq": state[@"highestSeq"], @"cancelled": cancelled, @"missing": missing, @"clips": rows };
}

- (BOOL)appendClip:(NSString *)clipID fact:(NSString *)type {
    return [self appendFact:@{ @"t": type, @"id": clipID, @"at": @(CycleNowMs()) }];
}

#pragma mark - Recording

- (void)startWithCompletion:(void (^)(NSDictionary *, NSString *))done {
    [self finishClip]; // a recording still running here belongs to a page that died: its file is kept for -orphanClips, not deleted
    NSUInteger gen = self.generation;
    [self requestMic:^(BOOL granted) {
        dispatch_async(dispatch_get_main_queue(), ^{
            if (!granted) { NSLog(@"[Cycle] microphone permission denied"); done(nil, @"Mic off"); return; }
            if (gen != self.generation) { done(nil, @"Speech stopped"); return; }
            NSDictionary *started = nil;
            NSString *failure = [self beginRecording:&started];
            done(started, failure);
        });
    }];
}

- (void)requestMic:(void (^)(BOOL granted))done {
    [AVAudioSession.sharedInstance requestRecordPermission:done];
}

- (BOOL)activateSession:(NSError **)error {
    AVAudioSession *session = AVAudioSession.sharedInstance;
    return [session setCategory:AVAudioSessionCategoryRecord mode:AVAudioSessionModeMeasurement options:AVAudioSessionCategoryOptionDuckOthers error:error] &&
        [session setActive:YES withOptions:AVAudioSessionSetActiveOptionNotifyOthersOnDeactivation error:error];
}

- (AVAudioRecorder *)recorderForURL:(NSURL *)url error:(NSError **)error {
    return [[AVAudioRecorder alloc] initWithURL:url settings:CycleSpeech.recorderSettings error:error];
}

- (void)deactivateSession {
    NSError *error = nil;
    if (![AVAudioSession.sharedInstance setActive:NO withOptions:AVAudioSessionSetActiveOptionNotifyOthersOnDeactivation error:&error]) {
        NSLog(@"[Cycle] could not deactivate audio session: %@", error);
    }
}

/// Returns nil once recording (with *started = {id, seq, install}), else the short reason.
- (NSString *)beginRecording:(NSDictionary **)started {
    NSError *error = nil;
    if (![self activateSession:&error]) {
        NSLog(@"[Cycle] audio session failed: %@ (%@ %ld)", error.localizedDescription, error.domain, (long)error.code);
        return @"Mic busy";
    }
    // The sequence number is on disk before anything records.
    NSString *clipID = NSUUID.UUID.UUIDString;
    NSDictionary *state = [self ledgerState];
    NSNumber *seq = @([state[@"highestSeq"] longLongValue] + 1);
    if (!state || ![self appendFact:@{ @"t": @"start", @"id": clipID, @"seq": seq, @"at": @(CycleNowMs()) }]) {
        [self deactivateSession];
        return @"Can't save";
    }
    NSURL *url = [self urlForClipID:clipID extension:kClipExtension];
    AVAudioRecorder *recorder = [self recorderForURL:url error:&error];
    if (!recorder || ![recorder prepareToRecord] || ![recorder record]) {
        NSLog(@"[Cycle] recorder failed: %@ (%@ %ld)", error.localizedDescription, error.domain, (long)error.code);
        [self appendClip:clipID fact:@"empty"]; // a lost line only leaves the number reported as missing
        [self deactivateSession];
        return @"Mic busy";
    }
    recorder.delegate = self;
    recorder.meteringEnabled = YES;
    self.recorder = recorder; self.url = url; self.clipID = clipID; self.heardSpeech = NO; self.quietSince = 0;
    self.started = @{ @"id": clipID, @"seq": seq, @"install": state[@"install"] };
    *started = self.started;
    __weak CycleSpeech *weakSelf = self;
    self.meter = [NSTimer scheduledTimerWithTimeInterval:POLL_S repeats:YES block:^(NSTimer *t) { [weakSelf poll]; }];
    // Last, so the recorder already owns the input: if the engine tap conflicts, the recorder wins and only live text fails.
    [self.liveTranscriber start];
    if (self.setAwake) self.setAwake(YES);
    return nil;
}

- (void)poll {
    if (!self.recorder) return;
    if (!self.recorder.isRecording) { [self interrupt]; return; } // it died without saying so
    [self.recorder updateMeters];
    float db = [self.recorder averagePowerForChannel:0];
    if (self.onLevel) self.onLevel(db);
    NSTimeInterval now = NSProcessInfo.processInfo.systemUptime;
    if (db > SPEECH_DB) { self.heardSpeech = YES; self.quietSince = 0; return; }
    if (!self.heardSpeech) return;
    if (self.quietSince == 0) self.quietSince = now;
    if (now - self.quietSince >= SILENCE_S) {
        self.heardSpeech = NO; // once per utterance; the page decides whether to stop
        if (self.onSilence) self.onSilence();
    }
}

- (void)audioRecorderEncodeErrorDidOccur:(AVAudioRecorder *)recorder error:(NSError *)error {
    NSLog(@"[Cycle] recorder error: %@", error);
    if (recorder != self.recorder) return;
    [self interrupt];
    if (self.onError) self.onError(@"Mic busy");
}

/// Only for an end we did not ask for (storage full, the system): -halt drops the delegate before its own -stop.
- (void)audioRecorderDidFinishRecording:(AVAudioRecorder *)recorder successfully:(BOOL)flag {
    if (recorder != self.recorder) return;
    NSLog(@"[Cycle] recorder finished on its own, success %d", flag);
    [self interrupt];
}

/// Ends the timer and the recorder (-stop, not -pause, closes the file) and frees the audio session.
- (void)halt {
    [self.meter invalidate]; self.meter = nil;
    if (self.setAwake) self.setAwake(NO);
    // Before the session is deactivated (a running engine would make that fail); a no-op when idle.
    [self.liveTranscriber reset];
    if (!self.recorder) return;
    self.recorder.delegate = nil;
    [self.recorder stop];
    [self deactivateSession];
}

/// Stops recording and returns {id, seq, audio, mime}, or {error} when the recording holds nothing that can be read; nil when
/// nothing was recording. The file stays where it is either way, so a page that dies before it saves the clip still finds it
/// through -orphanClips.
- (NSDictionary *)finishClip {
    self.generation++;
    [self halt];
    NSURL *url = self.url; NSString *clipID = self.clipID; NSDictionary *started = self.started;
    self.recorder = nil; self.url = nil; self.clipID = nil; self.started = nil;
    if (!url) return nil;
    NSError *error = nil;
    NSData *audio = [NSData dataWithContentsOfURL:url options:0 error:&error];
    if (!CycleHasAudio(url)) {
        NSLog(@"[Cycle] clip %@ has no audio: %@", clipID, error);
        // Written off only when the file was read and holds nothing. One that is gone or cannot be read may have been a recording,
        // so it gets no line and the ledger reports it as missing (gone) or waiting (still there).
        if (audio && ![self appendClip:clipID fact:@"empty"]) NSLog(@"[Cycle] clip %@ stays unexplained", clipID);
        return @{ @"error": @"No audio" };
    }
    NSMutableDictionary *clip = [@{ @"id": clipID, @"audio": audio, @"mime": CycleMime(url) } mutableCopy];
    clip[@"seq"] = started[@"seq"];
    return clip;
}

/// Recorded in the ledger first, so a kill in between leaves the file listed by -orphanClips and the next ack moves it.
- (BOOL)ackClip:(NSString *)clipID {
    if (!CyclePlainClipID(clipID)) return NO;
    if ([clipID isEqualToString:[self liveClipID]]) { NSLog(@"[Cycle] refused to ack clip %@: still recording", clipID); return NO; }
    NSDictionary *state = [self ledgerState];
    if (!state) return NO;
    if (!state[@"acked"][clipID] && ![self appendClip:clipID fact:@"acked"]) return NO; // shell 6 clips have no start line
    if (![self keepClip:clipID why:@"sent"]) return NO;
    // An interrupted clip the page has now taken: a later speech.stop has nothing left to hand out.
    if ([clipID isEqualToString:self.clipID]) { self.url = nil; self.clipID = nil; self.started = nil; }
    return YES;
}

/// The server named this clip.
- (BOOL)receiptClip:(NSString *)clipID {
    if (!CyclePlainClipID(clipID)) return NO;
    if ([clipID isEqualToString:[self liveClipID]]) { NSLog(@"[Cycle] refused a receipt for clip %@: still recording", clipID); return NO; }
    NSDictionary *state = [self ledgerState];
    if (!state) return NO;
    if (!state[@"receipted"][clipID] && ![self appendClip:clipID fact:@"receipted"]) return NO;
    [self pruneKept];
    return YES;
}

/// The only way a recording leaves the voice folder: a move. A failed move leaves it there.
- (BOOL)keepClip:(NSString *)clipID why:(NSString *)why {
    NSFileManager *fm = NSFileManager.defaultManager;
    NSURL *url = [self urlForClipID:clipID];
    if (![fm fileExistsAtPath:url.path]) return YES; // acked twice, or a restored copy whose original is already kept
    NSError *error = nil;
    NSURL *kept = [self.keptDirectory URLByAppendingPathComponent:[NSString stringWithFormat:@"%@%lld-%@-%@.%@", kKeptPrefix, CycleNowMs(), why, clipID, url.pathExtension]];
    if (![fm createDirectoryAtURL:self.keptDirectory withIntermediateDirectories:YES attributes:nil error:&error] ||
        ![fm moveItemAtURL:url toURL:kept error:&error]) {
        NSLog(@"[Cycle] could not keep clip %@: %@", clipID, error);
        return NO;
    }
    [self pruneKept];
    return YES;
}

/// {url, id, at, why} for every file in the kept folder that carries a kept name.
- (NSArray<NSDictionary *> *)keptFiles {
    NSArray<NSURL *> *files = [NSFileManager.defaultManager contentsOfDirectoryAtURL:self.keptDirectory includingPropertiesForKeys:nil options:0 error:NULL];
    NSMutableArray *out = [NSMutableArray array];
    for (NSURL *file in files) {
        NSString *name = file.lastPathComponent;
        if (![name hasPrefix:kKeptPrefix] || !CycleIsClipFile(file)) continue;
        NSString *stem = [name.stringByDeletingPathExtension substringFromIndex:kKeptPrefix.length];
        NSArray<NSString *> *parts = [stem componentsSeparatedByString:@"-"];
        if (parts.count < 3 || parts[0].longLongValue <= 0) continue;
        NSString *clipID = [[parts subarrayWithRange:NSMakeRange(2, parts.count - 2)] componentsJoinedByString:@"-"];
        [out addObject:@{ @"url": file, @"id": clipID, @"at": @(parts[0].longLongValue), @"why": parts[1] }];
    }
    return out;
}

- (NSArray<NSDictionary *> *)keptClips {
    NSMutableArray *out = [NSMutableArray array];
    for (NSDictionary *file in [self keptFiles]) {
        NSURL *url = file[@"url"];
        NSDictionary *attrs = [NSFileManager.defaultManager attributesOfItemAtPath:url.path error:NULL];
        AVAudioPlayer *player = [[AVAudioPlayer alloc] initWithContentsOfURL:url error:NULL];
        [out addObject:@{ @"id": file[@"id"], @"at": file[@"at"], @"why": file[@"why"], @"bytes": @(attrs.fileSize),
                          @"seconds": player ? (id)@(player.duration) : (id)NSNull.null }];
    }
    [out sortUsingComparator:^NSComparisonResult(NSDictionary *a, NSDictionary *b) { return [b[@"at"] compare:a[@"at"]]; }];
    return out;
}

- (NSDictionary *)keptClip:(NSString *)clipID {
    if (!CyclePlainClipID(clipID)) return nil;
    for (NSDictionary *file in [self keptFiles]) {
        if (![file[@"id"] isEqualToString:clipID]) continue;
        NSData *audio = [NSData dataWithContentsOfURL:file[@"url"]];
        return audio.length ? @{ @"id": clipID, @"audio": audio, @"mime": CycleMime(file[@"url"]) } : nil;
    }
    return nil;
}

/// Age alone never removes a recording: it needs both the page's ack and the server's receipt, or the person's cancel, and
/// then 30 days.
- (void)pruneKept {
    NSDictionary *state = [self ledgerState];
    if (!state) return;
    for (NSDictionary *file in [self keptFiles]) {
        NSNumber *acked = state[@"acked"][file[@"id"]], *receipted = state[@"receipted"][file[@"id"]];
        NSNumber *since = acked && receipted ? @(MAX(acked.longLongValue, receipted.longLongValue)) : state[@"cancelled"][file[@"id"]];
        if (!since || CycleNowMs() - since.longLongValue <= KEEP_MS) continue;
        NSError *error = nil;
        if (![NSFileManager.defaultManager removeItemAtURL:file[@"url"] error:&error]) NSLog(@"[Cycle] could not prune %@: %@", file[@"url"], error);
    }
}

/// {url, id} of every un-acked clip that holds bytes, except the one being recorded.
- (NSArray<NSDictionary *> *)orphanFiles {
    NSArray<NSURL *> *files = [NSFileManager.defaultManager contentsOfDirectoryAtURL:self.voiceDirectory includingPropertiesForKeys:nil options:0 error:NULL];
    NSMutableArray *out = [NSMutableArray array];
    for (NSURL *file in files) {
        NSString *name = file.lastPathComponent;
        if (![name hasPrefix:kClipPrefix] || !CycleIsClipFile(file)) continue;
        NSString *clipID = [name.stringByDeletingPathExtension substringFromIndex:kClipPrefix.length];
        // Still recording. By id, never by path: the listing can spell the folder /private/var where self.url says /var, so a path
        // compare missed the live file and the page took it mid-sentence (2026-12-17 and 2026-12-27).
        if ([clipID isEqualToString:[self liveClipID]]) continue;
        if (![NSFileManager.defaultManager attributesOfItemAtPath:file.path error:NULL].fileSize) continue; // nothing to send; the file stays
        [out addObject:@{ @"url": file, @"id": clipID }];
    }
    return out;
}

/// nil when the file cannot be read or is empty.
- (NSDictionary *)clipAt:(NSURL *)url clipID:(NSString *)clipID {
    NSData *audio = [NSData dataWithContentsOfURL:url];
    return audio.length ? @{ @"id": clipID, @"audio": audio, @"mime": CycleMime(url) } : nil;
}

- (NSArray<NSDictionary *> *)orphanClips {
    NSMutableArray *out = [NSMutableArray array];
    for (NSDictionary *file in [self orphanFiles]) {
        NSDictionary *clip = [self clipAt:file[@"url"] clipID:file[@"id"]];
        if (clip) [out addObject:clip];
    }
    return out;
}

- (NSArray<NSDictionary *> *)orphanList {
    // A clip with no start line (shell 6, or a ledger since set aside) has no number: seq and install are null.
    NSDictionary *starts = [self ledgerState][@"starts"];
    NSMutableArray *out = [NSMutableArray array];
    for (NSDictionary *file in [self orphanFiles]) {
        NSURL *url = file[@"url"];
        NSDictionary *attrs = [NSFileManager.defaultManager attributesOfItemAtPath:url.path error:NULL];
        NSDictionary *start = starts[file[@"id"]];
        [out addObject:@{ @"id": file[@"id"], @"seq": start[@"seq"] ?: NSNull.null, @"install": start[@"install"] ?: NSNull.null,
                          @"at": start[@"at"] ?: @((long long)(attrs.fileCreationDate.timeIntervalSince1970 * 1000)),
                          @"bytes": @(attrs.fileSize), @"mime": CycleMime(url) }];
    }
    return out;
}

- (NSDictionary *)orphanClip:(NSString *)clipID {
    for (NSDictionary *file in [self orphanFiles]) {
        if ([file[@"id"] isEqualToString:clipID]) return [self clipAt:file[@"url"] clipID:clipID];
    }
    return nil;
}

/// Records the cancel, stops, and moves the file to the kept folder. Safe when idle. NO when the cancel could not be saved or
/// the file could not be moved (it is then still in the voice folder).
- (BOOL)cancel {
    NSString *clipID = self.clipID;
    [self finishClip];
    if (!clipID) return YES;
    BOOL recorded = [self appendClip:clipID fact:@"cancelled"];
    return [self keepClip:clipID why:@"canceled"] && recorded;
}

- (void)wireBridge:(CycleBridge *)bridge {
    self.onSilence = ^{ [bridge deliverSpeechSilence]; };
    self.onInterrupt = ^{ [bridge deliverSpeechInterrupted]; };
    self.onError = ^(NSString *message) { [bridge deliverSpeechError:message]; };
    self.onLevel = ^(float db) { [bridge deliverSpeechLevel:db]; };
    CycleSpeech *speech = self; // the bridge owns the recorder; the recorder's callbacks hold the bridge, as before
    bridge.speechStart = ^(void (^done)(NSDictionary *, NSString *)) { [speech startWithCompletion:done]; };
    bridge.speechReceipt = ^BOOL(NSString *clipID) { return [speech receiptClip:clipID]; };
    bridge.speechLedger = ^NSDictionary *{ return [speech ledger]; };
    bridge.speechStop = ^NSDictionary *{ return [speech finishClip]; };
    bridge.speechAck = ^BOOL(NSString *clipID) { return [speech ackClip:clipID]; };
    bridge.speechOrphans = ^NSArray<NSDictionary *> *{ return [speech orphanClips]; };
    bridge.speechOrphanList = ^NSArray<NSDictionary *> *{ return [speech orphanList]; };
    bridge.speechOrphanRead = ^NSDictionary *(NSString *clipID) { return [speech orphanClip:clipID]; };
    bridge.speechKept = ^NSArray<NSDictionary *> *{ return [speech keptClips]; };
    bridge.speechKeptRead = ^NSDictionary *(NSString *clipID) { return [speech keptClip:clipID]; };
    bridge.speechCancel = ^BOOL { return [speech cancel]; };
    bridge.speechInterrupt = ^{ [speech interrupt]; };
}

/// Ends the recording and keeps its file: a call, a lost input, the app leaving the screen, or the page reloading. With none
/// running it drops a -start still waiting on the mic prompt, which would otherwise record for a page that is gone.
- (void)interrupt {
    if (!self.recorder) { self.generation++; return; }
    [self halt]; // keeps self.url and the file; finishClip still returns it
    self.recorder = nil;
    if (self.onSilence) self.onSilence(); // ends a Talk or voice-message turn
    if (self.onInterrupt) self.onInterrupt();
}

@end
