#import "CycleSpeech.h"

#import <AVFoundation/AVFoundation.h>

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
@end

static NSString *const kClipPrefix = @"cycle-voice-";
static NSString *const kClipSuffix = @".m4a";
// Kept files are cycle-kept-<ms kept>-<why>-<id>.m4a. The time is in the name because a move keeps the file's old dates.
static NSString *const kKeptPrefix = @"cycle-kept-";

static BOOL CyclePlainClipID(NSString *clipID) {
    return clipID.length && [clipID isEqualToString:clipID.lastPathComponent] && ![clipID hasPrefix:@"."];
}

/// Only a file known to hold nothing: a read that failed is not an empty recording.
static BOOL CycleFileIsEmpty(NSURL *url) {
    NSDictionary *attrs = [NSFileManager.defaultManager attributesOfItemAtPath:url.path error:NULL];
    return attrs && attrs.fileSize == 0;
}

@implementation CycleSpeech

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

- (NSURL *)urlForClipID:(NSString *)clipID {
    return [self.voiceDirectory URLByAppendingPathComponent:[NSString stringWithFormat:@"%@%@%@", kClipPrefix, clipID, kClipSuffix]];
}

- (void)startWithCompletion:(void (^)(NSString *))done {
    [self finishClip]; // a recording still running here belongs to a page that died: its file is kept for -orphanClips, not deleted
    NSUInteger gen = self.generation;
    [AVAudioSession.sharedInstance requestRecordPermission:^(BOOL granted) {
        dispatch_async(dispatch_get_main_queue(), ^{
            if (!granted) { NSLog(@"[Cycle] microphone permission denied"); done(@"Mic off"); return; }
            if (gen != self.generation) { done(@"Speech stopped"); return; }
            done([self beginRecording]);
        });
    }];
}

/// Returns nil once recording, else the short reason.
- (NSString *)beginRecording {
    NSError *error = nil;
    AVAudioSession *session = AVAudioSession.sharedInstance;
    if (![session setCategory:AVAudioSessionCategoryRecord mode:AVAudioSessionModeMeasurement options:AVAudioSessionCategoryOptionDuckOthers error:&error] ||
        ![session setActive:YES withOptions:AVAudioSessionSetActiveOptionNotifyOthersOnDeactivation error:&error]) {
        NSLog(@"[Cycle] audio session failed: %@ (%@ %ld)", error.localizedDescription, error.domain, (long)error.code);
        return @"Mic busy";
    }
    NSError *dirError = nil;
    if (![NSFileManager.defaultManager createDirectoryAtURL:self.voiceDirectory withIntermediateDirectories:YES attributes:nil error:&dirError]) {
        NSLog(@"[Cycle] could not create the voice folder: %@", dirError);
        [session setActive:NO withOptions:AVAudioSessionSetActiveOptionNotifyOthersOnDeactivation error:NULL];
        return @"Mic busy";
    }
    NSString *clipID = NSUUID.UUID.UUIDString;
    NSURL *url = [self urlForClipID:clipID];
    // 48kHz mono AAC at 96kbps. 16kHz at AVAudioQualityMedium (~32kbps) cost accuracy: in a 2026-11-06 bake-off on real phone
    // voice memos, the 48k/96k variant had fewer misheard words for nearly every model (nova-3 11 -> 7, gemini-3.5-transcribe
    // 6 -> 3). About 12KB per second uploaded, far under the box's 25MB cap.
    NSDictionary *settings = @{ AVFormatIDKey: @(kAudioFormatMPEG4AAC), AVSampleRateKey: @48000, AVNumberOfChannelsKey: @1, AVEncoderBitRateKey: @96000, AVEncoderAudioQualityKey: @(AVAudioQualityHigh) };
    AVAudioRecorder *recorder = [[AVAudioRecorder alloc] initWithURL:url settings:settings error:&error];
    if (!recorder || ![recorder prepareToRecord] || ![recorder record]) {
        NSLog(@"[Cycle] recorder failed: %@ (%@ %ld)", error.localizedDescription, error.domain, (long)error.code);
        [session setActive:NO withOptions:AVAudioSessionSetActiveOptionNotifyOthersOnDeactivation error:NULL];
        return @"Mic busy";
    }
    recorder.delegate = self;
    recorder.meteringEnabled = YES;
    self.recorder = recorder; self.url = url; self.clipID = clipID; self.heardSpeech = NO; self.quietSince = 0;
    __weak CycleSpeech *weakSelf = self;
    self.meter = [NSTimer scheduledTimerWithTimeInterval:POLL_S repeats:YES block:^(NSTimer *t) { [weakSelf poll]; }];
    // Last, so the recorder already owns the input: if the engine tap conflicts, the recorder wins and only live text fails.
    [self.liveTranscriber start];
    if (self.setAwake) self.setAwake(YES);
    return nil;
}

- (void)poll {
    if (!self.recorder.isRecording) return;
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
    [self finishClip]; // what was recorded so far stays on disk for -orphanClips
    if (self.onError) self.onError(@"Mic busy");
}

/// Ends the timer and the recorder (-stop finalizes the m4a container, -pause would not) and frees the audio session.
- (void)halt {
    [self.meter invalidate]; self.meter = nil;
    if (self.setAwake) self.setAwake(NO);
    // Before the session is deactivated (a running engine would make that fail); a no-op when idle.
    [self.liveTranscriber reset];
    if (!self.recorder) return;
    [self.recorder stop];
    NSError *error = nil;
    if (![AVAudioSession.sharedInstance setActive:NO withOptions:AVAudioSessionSetActiveOptionNotifyOthersOnDeactivation error:&error]) {
        NSLog(@"[Cycle] could not deactivate audio session: %@", error);
    }
}

/// Stops recording and returns {id, audio}. The file stays in the voice folder until -ackClip:, so a page that dies before
/// it saves the clip still finds it through -orphanClips. An empty recording is deleted and reads as nothing; a file that
/// cannot be read is left alone.
- (NSDictionary *)finishClip {
    self.generation++;
    [self halt];
    NSURL *url = self.url; NSString *clipID = self.clipID;
    self.recorder = nil; self.url = nil; self.clipID = nil;
    if (!url) return nil;
    NSData *audio = [NSData dataWithContentsOfURL:url];
    if (!audio.length) { if (CycleFileIsEmpty(url)) [NSFileManager.defaultManager removeItemAtURL:url error:NULL]; return nil; }
    return @{ @"id": clipID, @"audio": audio };
}

- (BOOL)ackClip:(NSString *)clipID {
    return [self keepClip:clipID why:@"sent"];
}

/// The only way a recording leaves the voice folder: a move. A failed move leaves it there.
- (BOOL)keepClip:(NSString *)clipID why:(NSString *)why {
    if (!CyclePlainClipID(clipID)) return NO;
    if ([clipID isEqualToString:self.clipID]) { NSLog(@"[Cycle] refused to move clip %@: still recording", clipID); return NO; }
    NSFileManager *fm = NSFileManager.defaultManager;
    NSURL *url = [self urlForClipID:clipID];
    if (![fm fileExistsAtPath:url.path]) return YES; // acked twice, or a restored copy whose original is already kept
    if (CycleFileIsEmpty(url)) return [fm removeItemAtURL:url error:NULL];
    NSError *error = nil;
    long long ms = (long long)(NSDate.date.timeIntervalSince1970 * 1000);
    NSURL *kept = [self.keptDirectory URLByAppendingPathComponent:[NSString stringWithFormat:@"%@%lld-%@-%@%@", kKeptPrefix, ms, why, clipID, kClipSuffix]];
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
        if (![name hasPrefix:kKeptPrefix] || ![name hasSuffix:kClipSuffix]) continue;
        NSString *stem = [name substringWithRange:NSMakeRange(kKeptPrefix.length, name.length - kKeptPrefix.length - kClipSuffix.length)];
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
        return audio.length ? @{ @"id": clipID, @"audio": audio } : nil;
    }
    return nil;
}

- (void)pruneKept {
    long long now = (long long)(NSDate.date.timeIntervalSince1970 * 1000);
    for (NSDictionary *file in [self keptFiles]) {
        if (now - [file[@"at"] longLongValue] <= KEEP_MS) continue;
        NSError *error = nil;
        if (![NSFileManager.defaultManager removeItemAtURL:file[@"url"] error:&error]) NSLog(@"[Cycle] could not prune %@: %@", file[@"url"], error);
    }
}

- (NSArray<NSDictionary *> *)orphanClips {
    NSArray<NSURL *> *files = [NSFileManager.defaultManager contentsOfDirectoryAtURL:self.voiceDirectory includingPropertiesForKeys:nil options:0 error:NULL];
    NSMutableArray *out = [NSMutableArray array];
    for (NSURL *file in files) {
        NSString *name = file.lastPathComponent;
        if (![name hasPrefix:kClipPrefix] || ![name hasSuffix:kClipSuffix]) continue;
        NSString *clipID = [name substringWithRange:NSMakeRange(kClipPrefix.length, name.length - kClipPrefix.length - kClipSuffix.length)];
        // Still recording. By id, never by path: the listing can spell the folder /private/var where self.url says /var, so a path
        // compare missed the live file and the page took it mid-sentence (2026-12-17 and 2026-12-27).
        if ([clipID isEqualToString:self.clipID]) continue;
        NSData *audio = [NSData dataWithContentsOfURL:file];
        if (!audio.length) { if (CycleFileIsEmpty(file)) [NSFileManager.defaultManager removeItemAtURL:file error:NULL]; continue; }
        [out addObject:@{ @"id": clipID, @"audio": audio }];
    }
    return out;
}

/// Stops recording and moves the file to the kept folder. Safe when idle.
- (void)cancel {
    NSString *clipID = self.clipID;
    [self finishClip];
    if (clipID) [self keepClip:clipID why:@"canceled"];
}

- (void)interrupt {
    if (!self.recorder) return;
    [self halt]; // keeps self.url and the file; finishClip still returns it
    if (self.onSilence) self.onSilence();
}

@end
