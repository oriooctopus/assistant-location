#import "GLVoiceRecordings.h"

static NSString *const kPrefix = @"session-voice-";
static NSString *const kSuffix = @".m4a";
static NSString *const kErrorDomain = @"GLVoiceRecordings";

@implementation GLVoiceRecordings

+ (NSURL *)defaultDirectory {
    NSURL *support = [[NSFileManager defaultManager] URLsForDirectory:NSApplicationSupportDirectory inDomains:NSUserDomainMask].firstObject;
    return [support URLByAppendingPathComponent:@"VoiceRecordings" isDirectory:YES];
}

+ (NSURL *)newRecordingURLInDirectory:(NSURL *)directory error:(NSError **)error {
    if (![[NSFileManager defaultManager] createDirectoryAtURL:directory withIntermediateDirectories:YES attributes:nil error:error]) return nil;
    return [directory URLByAppendingPathComponent:[NSString stringWithFormat:@"%@%@%@", kPrefix, NSUUID.UUID.UUIDString, kSuffix]];
}

/// "/sessions/transcribe", plus "?lang=<percent-encoded lang>" for any non-empty string ("multi" gives the unchanged
/// "?lang=multi"; the server decides what each value means, and an unknown one falls back to its default path).
+ (NSString *)transcribePathForLang:(NSString *)lang {
    if (![lang isKindOfClass:[NSString class]] || lang.length == 0) return @"/sessions/transcribe";
    NSCharacterSet *unreserved = [NSCharacterSet characterSetWithCharactersInString:@"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~"];
    NSString *encoded = [lang stringByAddingPercentEncodingWithAllowedCharacters:unreserved];
    return [@"/sessions/transcribe?lang=" stringByAppendingString:encoded];
}

+ (NSString *)enqueueRecordingAtURL:(NSURL *)url
                             outbox:(GLDurableOutbox *)outbox
                               lang:(NSString *)lang
                           launchId:(NSString *)launchId
                          recovered:(BOOL)recovered
                              error:(NSError **)error {
    return [self enqueueRecordingAtURL:url outbox:outbox lang:lang launchId:launchId launchHeader:nil recovered:recovered error:error];
}

+ (NSString *)enqueueRecordingAtURL:(NSURL *)url
                             outbox:(GLDurableOutbox *)outbox
                               lang:(NSString *)lang
                           launchId:(NSString *)launchId
                       launchHeader:(NSString *)launchHeader
                          recovered:(BOOL)recovered
                              error:(NSError **)error {
    NSData *audio = [NSData dataWithContentsOfURL:url options:0 error:error];
    if (!audio) return nil;
    if (audio.length == 0) {
        if (error) *error = [NSError errorWithDomain:kErrorDomain code:1 userInfo:@{NSLocalizedDescriptionKey: @"the recording file is empty"}];
        return nil;
    }
    NSMutableDictionary *headers = [@{@"Content-Type": @"audio/m4a"} mutableCopy];
    if (launchHeader.length > 0) headers[@"X-Session-Launch"] = launchHeader;
    NSString *itemID = [outbox enqueueKind:@"session-voice"
                                      // Baked into the queued item's path so audio recorded offline still gets the
                                      // code-switching transcriber on replay.
                                      path:[self transcribePathForLang:lang]
                                   headers:headers
                                      body:audio
                                      meta:@{@"launchId": launchId ?: @"", @"recovered": @(recovered)}
                                keepResult:YES
                          acceptedStatuses:@[@422]
                            retryTransient:YES
                                     error:error];
    if (!itemID) return nil;
    // A plain delete: the outbox body is a byte-for-byte copy, and it is kept when the item is removed.
    [[NSFileManager defaultManager] removeItemAtURL:url error:NULL];
    return itemID;
}

+ (NSString *)enqueueJournalVoiceAtURL:(NSURL *)url
                              filename:(NSString *)filename
                                outbox:(GLDurableOutbox *)outbox
                                 error:(NSError **)error {
    NSData *audio = [NSData dataWithContentsOfURL:url options:0 error:error];
    if (!audio) return nil;
    if (audio.length == 0) {
        if (error) *error = [NSError errorWithDomain:kErrorDomain code:1 userInfo:@{NSLocalizedDescriptionKey: @"the recording file is empty"}];
        return nil;
    }
    NSString *itemID = [outbox enqueueKind:@"journal-voice"
                                      path:@"/drop"
                                   headers:@{@"X-Filename": filename, @"Content-Type": @"application/octet-stream"}
                                      body:audio
                                      meta:nil
                                keepResult:NO
                          acceptedStatuses:nil
                            retryTransient:YES
                                     error:error];
    if (!itemID) return nil;
    // A plain delete: the outbox body is a byte-for-byte copy, and it is kept when the item is removed.
    [[NSFileManager defaultManager] removeItemAtURL:url error:NULL];
    return itemID;
}

+ (NSUInteger)recoverRecordingsInDirectory:(NSURL *)directory outbox:(GLDurableOutbox *)outbox {
    NSArray<NSURL *> *files = [[NSFileManager defaultManager] contentsOfDirectoryAtURL:directory includingPropertiesForKeys:nil options:0 error:NULL];
    NSUInteger queued = 0;
    for (NSURL *file in files) {
        NSString *name = file.lastPathComponent;
        if (![name hasPrefix:kPrefix] || ![name hasSuffix:kSuffix]) continue;
        NSError *error = nil;
        if ([self enqueueRecordingAtURL:file outbox:outbox lang:nil launchId:nil recovered:YES error:&error]) {
            queued++;
        } else if ([error.domain isEqualToString:kErrorDomain]) {
            [GLDurableOutbox keepAudioAtURL:file reason:@"empty"]; // zero-byte: nothing to keep, so it is removed
        } else {
            NSLog(@"GLVoiceRecordings: could not queue %@, leaving it for the next launch: %@", name, error.localizedDescription);
        }
    }
    return queued;
}

@end
