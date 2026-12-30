#import <Foundation/Foundation.h>
#import "CycleLiveTranscriber.h"

@class CycleBridge;

/// Voice capture for a page field or Talk (bridge `speech.start` / `speech.stop` / `speech.cancel`): records the microphone
/// to an ADTS AAC file (.aac, 48 kHz mono), readable up to its last frame if the app is killed. The page uploads the clip to the Cycle box, which transcribes it with Deepgram, so no
/// recognition happens on the device. The recording lives in Application Support/CycleVoice until `ackClip:` or `cancel` moves it to
/// Application Support/CycleVoiceKept. It is deleted only 30 days after `receiptClip:` or a cancel.
/// CycleVoice/ledger.jsonl numbers every recording and is only ever appended to.
@interface CycleSpeech : NSObject

/// Connects the bridge's speech commands and this recorder's callbacks, both ways.
- (void)wireBridge:(CycleBridge *)bridge;

/// Main queue. Once speech has been heard and then silence has held for a while (thresholds are guesses, see the .m).
@property (nonatomic, copy) void (^onSilence)(void);
/// A call, Siri, an alarm, an unplugged headset or the app leaving the screen ended the recording (the file is kept).
@property (nonatomic, copy) void (^onInterrupt)(void);
/// Main queue. A short user-facing reason a running recording failed.
@property (nonatomic, copy) void (^onError)(NSString *message);
/// Holds the screen on while recording (YES at start, NO whenever it ends): auto-lock backgrounds the page, which ends the clip.
@property (nonatomic, copy, nullable) void (^setAwake)(BOOL on);

/// Main queue, every poll while recording: the microphone's average power in dB (0 = full scale).
@property (nonatomic, copy, nullable) void (^onLevel)(float db);

/// Optional display-only live transcript: started once the recorder runs, reset whenever the recording ends. The recorder
/// never depends on it (the clip is the source of truth), so it is started last and its failures stay out of `onError`.
@property (nonatomic, strong, nullable) id<CycleLiveTranscribing> liveTranscriber;

/// The AVAudioRecorder settings every clip is written with.
+ (NSDictionary *)recorderSettings;
/// Asks for the microphone permission on first use, then starts recording. `done({id, seq, install}, nil)` once recording, else
/// `done(nil, @"Mic off")` when denied or `done(nil, <short reason>)` ("Mic busy", "Can't save"). Main queue, exactly once.
- (void)startWithCompletion:(void (^)(NSDictionary *started, NSString *error))done;
/// Where recordings live (default Application Support/CycleVoice). Settable for tests; set before the first recording.
@property (nonatomic, strong) NSURL *voiceDirectory;
/// Where acked and canceled recordings are kept (default: CycleVoiceKept beside the voice folder). Settable for tests.
@property (nonatomic, strong) NSURL *keptDirectory;
/// Stops recording and returns {id: NSString, seq: NSNumber, audio: NSData, mime: NSString}; {error: NSString} when the
/// recording holds nothing readable; nil when nothing was recording. The file is kept until -ackClip: with that id.
/// Releases the microphone and the audio session.
- (NSDictionary *)finishClip;
/// The page has saved its own copy: moves the clip to the kept folder. NO for an id that is not a plain clip id, or when the
/// move failed (the file stays where it was); YES when already moved.
- (BOOL)ackClip:(NSString *)clipID;
/// The server has this clip: records it and starts the 30-day clock. NO when that could not be saved.
- (BOOL)receiptClip:(NSString *)clipID;
/// {install, highestSeq, cancelled: [seq], missing: [seq], clips: [{id, seq, state: waiting|kept|receipted|cancelled|missing}]};
/// nil when the ledger cannot be read or written. `cancelled` only where a line says so (a cancel, or `empty`).
- (NSDictionary *)ledger;
/// Every clip nobody acked (the page died first, or the app was killed mid-recording), as {id, audio, mime}. The recording in
/// progress and empty files are not listed.
- (NSArray<NSDictionary *> *)orphanClips;
/// -orphanClips without the audio: [{id, seq, install, at (ms), bytes, mime}], so a long backlog is read one at a time.
- (NSArray<NSDictionary *> *)orphanList;
/// One of -orphanClips; nil when there is no such clip.
- (NSDictionary *)orphanClip:(NSString *)clipID;
/// Records the cancel, stops, and moves the file to the kept folder. Safe when idle. NO when that could not be saved.
- (BOOL)cancel;
/// Kept recordings, newest first: {id, at (ms kept), bytes, seconds (NSNull when unreadable), why: "sent" | "canceled"}. No audio.
- (NSArray<NSDictionary *> *)keptClips;
/// One kept recording as {id, audio, mime}; nil for an id that is not a plain clip id or is not kept.
- (NSDictionary *)keptClip:(NSString *)clipID;
/// Deletes kept recordings whose receipt or cancel is more than 30 days old; nothing else, however old. Never touches the
/// voice folder (un-acked clips).
- (void)pruneKept;
/// The app went to the background, a call came in or the input was unplugged: close the file and keep it for the pending `finishClip`,
/// and report silence so Talk ends its turn. A dictated field keeps its mic lit until the person taps it.
- (void)interrupt;

@end
