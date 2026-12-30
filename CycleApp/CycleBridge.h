#import <Foundation/Foundation.h>

@class CycleStore, CycleNotifier;

/// Native side of the page <-> shell contract (handler name `cycle`).
/// JS -> native: {id, cmd, args}. Native answers with window.__cycleReply(id, result, error).
/// Commands: store.get/set/keys, notify.permission/status/schedule/cancel, app.openSettings, app.info, app.openURL, speech.start/speech.stop/speech.cancel/speech.ack/speech.receipt/speech.ledger/speech.orphans/speech.kept/speech.keptRead, haptic, share, share.text, clipboard.set, lock.get/set,
/// creds.set/get/clear (Keychain), ready. notify.schedule also takes optional `category` (a registered category id such as `upsetcheck`),
/// `upsetId` and `next` (a payload the shell uses to schedule the following check-in when a button is tapped with the page not running);
/// older shells ignore all three.
/// Native -> JS: window.cycleNative.route(route) (queued until the page sends `ready`) and
/// window.cycleNative.speechLevel(db) (only if the page has it), window.cycleNative.foreground() (only once the page is ready), window.cycleNative.pushToken(hex) (on `ready` and when a token arrives),
/// window.cycleNative.speechSilence() and window.cycleNative.speechError(message) while speech.start is recording.
/// Everything runs on the main thread; script evaluation goes through `evaluateJS` so the bridge
/// has no WebKit dependency.
@interface CycleBridge : NSObject

@property (nonatomic, copy) void (^evaluateJS)(NSString *js);
/// Presents the system share sheet for these activity items (an NSURL for `share`, an NSString for `share.text`). Wired by the view controller.
@property (nonatomic, copy) void (^presentItems)(NSArray *items);

/// Puts a string on the system pasteboard (the `clipboard.set` command). Wired by the view controller.
@property (nonatomic, copy) void (^setClipboard)(NSString *text);

/// Fired on the main thread after lock.set changes the Face ID flag. Wired by the view controller.
@property (nonatomic, copy) void (^lockChanged)(void);

/// Opens this app's page in iOS Settings (the `app.openSettings` command). Wired by the view controller.
@property (nonatomic, copy) void (^openSettings)(void);

/// This build's Info.plist values for the `app.info` command ({shell, native}); defaults to the main bundle's, tests inject their own.
@property (nonatomic, copy) NSDictionary *bundleInfo;

/// Opens an https URL outside the app (the `app.openURL` command, used for the install page). Wired by the view controller.
@property (nonatomic, copy) void (^openURL)(NSURL *url);

/// Starts recording (the `speech.start` command); `done({id, seq, install}, nil)` once recording, else a short reason
/// ("Mic off" when denied).
/// Wired by the view controller. The page, not native, uploads the clip for transcription.
@property (nonatomic, copy) void (^speechStart)(void (^done)(NSDictionary *started, NSString *error));
/// Stops recording and returns {id, seq, audio: NSData, mime}, {error} or nil when nothing was recording (the `speech.stop`
/// command, which replies `{id, seq, audio: base64, mime}`, that error, or null). The file is kept until `speechAck`.
@property (nonatomic, copy) NSDictionary *(^speechStop)(void);
/// Moves a saved clip to the kept folder (the `speech.ack {id}` command); NO when the id is not a clip id or the move failed. Wired by the view controller.
@property (nonatomic, copy) BOOL (^speechAck)(NSString *clipID);
/// The server has the clip (`speech.receipt {id}`); NO when that could not be saved. Wired by the view controller.
@property (nonatomic, copy) BOOL (^speechReceipt)(NSString *clipID);
/// The `speech.ledger` reply, nil when the ledger cannot be read. Wired by the view controller.
@property (nonatomic, copy) NSDictionary *(^speechLedger)(void);
/// Kept clips nobody acked, as {id, audio: NSData, mime} (the `speech.orphans` command, which replies [{id, audio: base64, mime}]).
@property (nonatomic, copy) NSArray<NSDictionary *> *(^speechOrphans)(void);
/// Kept recordings without their audio (the `speech.kept` command). Wired by the view controller.
@property (nonatomic, copy) NSArray<NSDictionary *> *(^speechKept)(void);
/// One kept recording {id, audio: NSData, mime}, nil when there is none (the `speech.keptRead {id}` command). Wired by the view controller.
@property (nonatomic, copy) NSDictionary *(^speechKeptRead)(NSString *clipID);
/// `speech.orphans {list: true}`: the same clips without their audio.
@property (nonatomic, copy) NSArray<NSDictionary *> *(^speechOrphanList)(void);
/// `speech.orphanRead {id}`: one of them with its audio, nil when there is none.
@property (nonatomic, copy) NSDictionary *(^speechOrphanRead)(NSString *clipID);
/// Stops recording and moves it to the kept folder (the `speech.cancel` command); NO when that could not be saved.
@property (nonatomic, copy) BOOL (^speechCancel)(void);
/// The app went to the background (see -speechInterrupted). Wired by the view controller.
@property (nonatomic, copy) void (^speechInterrupt)(void);

/// The Face ID app-lock flag (NSUserDefaults, default ON).
+ (BOOL)lockEnabled;

/// YES until the first successful Face ID unlock; lock.set resets it, so turning the lock on asks once more.
+ (BOOL)lockNeedsAuth;
+ (void)markLockPassed;

- (instancetype)initWithStore:(CycleStore *)store notifier:(CycleNotifier *)notifier;

/// A script message body from the page; the reply goes out through `evaluateJS` on the main queue.
- (void)handleMessage:(id)body;
/// Runs one command; `done(result, error)` fires exactly once (error nil = success), possibly
/// asynchronously. handleMessage: wraps this with the reply plumbing.
- (void)dispatchCommand:(NSString *)cmd args:(NSDictionary *)args completion:(void (^)(id result, NSString *error))done;
/// A notification was tapped: deliver now if the page is ready, else queue.
- (void)deliverRoute:(NSString *)route;
/// The APNs device token (hex): remembered, and handed to the page as cycleNative.pushToken(hex) whenever it is
/// ready (now, and again after each page reload), so the page can register it with the box.
- (void)deliverPushToken:(NSString *)hex;
/// Speech then silence heard while recording -> window.cycleNative.speechSilence().
- (void)deliverSpeechSilence;
/// The microphone level in dB while recording -> window.cycleNative.speechLevel(db). A no-op on a page without it.
- (void)deliverSpeechLevel:(float)db;
/// The phone was shaken -> window.cycleNative.shake(png): base64 PNG of the screen, or null when the snapshot failed.
- (void)deliverShake:(NSString *)png;
/// A running recording failed -> window.cycleNative.speechError(message).
- (void)deliverSpeechError:(NSString *)message;
/// Live on-device transcript while recording: the whole text so far, display-only. Dropped before the page is ready, and
/// a no-op on a page that has no `cycleNative.speechText` (older web builds).
- (void)deliverSpeechText:(NSString *)text;
/// The app is leaving the foreground: iOS stops the microphone, so the recording is finalized but kept for the page's
/// pending speech.stop, and the page hears speechSilence (Talk ends its turn; a dictated field waits for its mic tap).
- (void)speechInterrupted;
/// Tells a page that has the handler that recording stopped on its own, so no timer is left running over no audio.
- (void)deliverSpeechInterrupted;
/// The app became active.
- (void)foreground;
/// The web view started a new navigation: the new page must send `ready` again.
- (void)pageWillReload;

@end
