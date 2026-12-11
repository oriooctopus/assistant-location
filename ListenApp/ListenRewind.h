// ListenRewind: pure-Foundation rules for Listen "rewind presets"
// (settings.rewinds in PROTOCOL.md). Kept free of AVFoundation/UIKit so the
// host-less SharedTests bundle can compile it. Mirrors listen/public/engine.js.

#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

@interface ListenRewind : NSObject

/// Max presets in settings.rewinds.
+ (NSInteger)maxPresets;
/// [{steps:[translation, original], slow:0}], used when settings.rewinds is absent.
+ (NSArray<NSDictionary *> *)defaultPresets;
/// settings.rewinds, or the default when absent.
+ (NSArray<NSDictionary *> *)presetsInSettings:(NSDictionary *)settings;
/// nil when `value` is a valid rewinds array (1...4 presets), else an error message.
+ (nullable NSString *)validatePresets:(nullable id)value;
/// nil when `steps`/`slow` are a valid rewind (non-empty known kinds, slow int 0...50), else an error message.
/// nil when `part` ({start, end, translation}, the rewind `part` param) is valid for a section spanning sectionStart...sectionEnd: finite start < end inside the section, a translation url string; else an error message.
+ (nullable NSString *)validatePart:(nullable id)part sectionStart:(double)sectionStart sectionEnd:(double)sectionEnd;
/// Which of a section's `parts` ({start, end, translation} each, in time order) the lock-screen back button replays: the last part
/// starting at or before `originalTime` (the original's last playhead, absolute episode seconds; NAN when the original has not
/// played in this section, which picks the first part), or the last part when `ended` (the original played to its end).
+ (NSInteger)partIndexForParts:(NSArray<NSDictionary *> *)parts originalTime:(double)originalTime ended:(BOOL)ended;
+ (nullable NSString *)validateSteps:(nullable id)steps slow:(nullable id)slow;
/// `steps` minus `vocab` when the section has no vocab clip, order kept.
+ (NSArray<NSString *> *)playableKindsForSteps:(NSArray<NSString *> *)steps hasVocab:(BOOL)hasVocab;
/// "English → Original", "Original 20% slower", "English → Original (original 20% slower)".
+ (NSString *)nameForSteps:(NSArray<NSString *> *)steps slow:(NSInteger)slow;
/// The lock screen's back button: English, then the section's narration again (`original`, or `clear` when it has none).
+ (NSArray<NSString *> *)englishThenAgainStepsHasOriginal:(BOOL)hasOriginal;

@end

NS_ASSUME_NONNULL_END
