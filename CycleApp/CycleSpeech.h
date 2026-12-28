#import <Foundation/Foundation.h>
#import "CycleLiveTranscriber.h"

/// Voice capture for a page field or Talk (bridge `speech.start` / `speech.stop` / `speech.cancel`): records the microphone
/// to an m4a (AAC, 16 kHz mono). The page uploads the clip to the Cycle box, which transcribes it with Deepgram, so no
/// recognition happens on the device. The recording lives in Application Support/CycleVoice until `ackClip:` or `cancel` moves it to
/// Application Support/CycleVoiceKept, where it stays for at least 30 days.
@interface CycleSpeech : NSObject

/// Main queue. Once speech has been heard and then silence has held for a while (thresholds are guesses, see the .m).
@property (nonatomic, copy) void (^onSilence)(void);
/// Main queue. A short user-facing reason a running recording failed.
@property (nonatomic, copy) void (^onError)(NSString *message);
/// Holds the screen on while recording (YES at start, NO whenever it ends): auto-lock backgrounds the page, which ends the clip.
@property (nonatomic, copy, nullable) void (^setAwake)(BOOL on);

/// Main queue, every poll while recording: the microphone's average power in dB (0 = full scale).
@property (nonatomic, copy, nullable) void (^onLevel)(float db);

/// Optional display-only live transcript: started once the recorder runs, reset whenever the recording ends. The recorder
/// never depends on it (the clip is the source of truth), so it is started last and its failures stay out of `onError`.
@property (nonatomic, strong, nullable) id<CycleLiveTranscribing> liveTranscriber;

/// Asks for the microphone permission on first use, then starts recording. `done(nil)` once recording, else
/// `done(@"Mic off")` when denied or `done(<short reason>)` ("Mic busy"). Main queue, exactly once.
- (void)startWithCompletion:(void (^)(NSString *error))done;
/// Where recordings live (default Application Support/CycleVoice). Settable for tests; set before the first recording.
@property (nonatomic, strong) NSURL *voiceDirectory;
/// Where acked and canceled recordings are kept (default: CycleVoiceKept beside the voice folder). Settable for tests.
@property (nonatomic, strong) NSURL *keptDirectory;
/// Stops recording and returns {id: NSString, audio: NSData}; nil when nothing was recording (or it was empty). The file is
/// kept until -ackClip: with that id. Releases the microphone and the audio session.
- (NSDictionary *)finishClip;
/// The page has saved its own copy: moves the clip to the kept folder. NO for an id that is not a plain clip id, or when the
/// move failed (the file stays where it was); YES when already moved.
- (BOOL)ackClip:(NSString *)clipID;
/// Every clip nobody acked (the page died first, or the app was killed mid-recording), as {id, audio}. The recording in
/// progress is not listed. Empty files are deleted.
- (NSArray<NSDictionary *> *)orphanClips;
/// Stops recording and moves the file to the kept folder. Safe when idle.
- (void)cancel;
/// Kept recordings, newest first: {id, at (ms kept), bytes, seconds (NSNull when unreadable), why: "sent" | "canceled"}. No audio.
- (NSArray<NSDictionary *> *)keptClips;
/// One kept recording as {id, audio}; nil for an id that is not a plain clip id or is not kept.
- (NSDictionary *)keptClip:(NSString *)clipID;
/// Deletes kept recordings that were kept more than 30 days ago. Never touches the voice folder (un-acked clips).
- (void)pruneKept;
/// The app went to the background: iOS stops the microphone, so finalize the file and keep it for the pending `finishClip`,
/// and report silence so Talk ends its turn. A dictated field keeps its mic lit until the person taps it.
- (void)interrupt;

@end
