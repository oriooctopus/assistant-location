#import "CycleStore.h"

#include <fcntl.h>
#include <unistd.h>

NSString *const CycleStoreErrorDomain = @"CycleStore";

BOOL CycleWriteSynced(int fd, NSData *data) {
    const char *bytes = data.bytes;
    size_t left = data.length;
    while (left) {
        ssize_t n = write(fd, bytes, left);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) return NO;
        bytes += n; left -= (size_t)n;
    }
    return fsync(fd) == 0;
}

BOOL CycleSyncDirectory(NSURL *directory) {
    int fd = open(directory.fileSystemRepresentation, O_RDONLY);
    if (fd < 0) return NO;
    BOOL ok = fsync(fd) == 0;
    int err = errno;
    close(fd);
    errno = err;
    return ok;
}

@interface CycleStore ()
@property (nonatomic, strong) NSURL *fileURL;
@property (nonatomic, strong) NSMutableDictionary<NSString *, NSString *> *values;
@end

@implementation CycleStore

- (instancetype)initWithDirectory:(NSURL *)directory error:(NSError **)error {
    if ((self = [super init])) {
        _fileURL = [directory URLByAppendingPathComponent:@"cycle-store.json"];
        NSData *data = [NSData dataWithContentsOfURL:_fileURL options:0 error:NULL];
        if (!data) {
            if ([NSFileManager.defaultManager fileExistsAtPath:_fileURL.path]) {
                if (error) *error = [NSError errorWithDomain:CycleStoreErrorDomain code:1 userInfo:@{NSLocalizedDescriptionKey: [NSString stringWithFormat:@"store file exists but cannot be read: %@", _fileURL.path]}];
                return nil;
            }
            _values = [NSMutableDictionary dictionary];
            return self;
        }
        NSError *parseError = nil;
        id parsed = [NSJSONSerialization JSONObjectWithData:data options:NSJSONReadingMutableContainers error:&parseError];
        if (![parsed isKindOfClass:NSMutableDictionary.class]) {
            if (error) *error = [NSError errorWithDomain:CycleStoreErrorDomain code:2 userInfo:@{NSLocalizedDescriptionKey: [NSString stringWithFormat:@"store file is not a JSON object (parsed %@, error %@)", NSStringFromClass([parsed class]), parseError]}];
            return nil;
        }
        _values = parsed;
    }
    return self;
}

- (NSString *)valueForKey:(NSString *)key {
    return self.values[key];
}

- (BOOL)setValue:(NSString *)value forKey:(NSString *)key error:(NSError **)error {
    NSString *previous = self.values[key];
    if (value) self.values[key] = value; else [self.values removeObjectForKey:key];
    NSError *jsonError = nil;
    NSData *data = [NSJSONSerialization dataWithJSONObject:self.values options:NSJSONWritingSortedKeys error:&jsonError];
    NSError *writeError = nil;
    if (data && [self replaceFileWith:data error:&writeError]) return YES;
    if (previous) self.values[key] = previous; else [self.values removeObjectForKey:key];
    if (error) *error = [NSError errorWithDomain:CycleStoreErrorDomain code:3 userInfo:@{NSLocalizedDescriptionKey: [NSString stringWithFormat:@"store write failed: %@", writeError ?: jsonError]}];
    return NO;
}

/// The file holds either the old bytes or the new ones, never a part: temporary file, fsync, rename, fsync of the folder.
- (BOOL)replaceFileWith:(NSData *)data error:(NSError **)error {
    NSURL *tmp = [self.fileURL URLByAppendingPathExtension:@"tmp"];
    int fd = open(tmp.fileSystemRepresentation, O_WRONLY | O_CREAT | O_TRUNC, 0600);
    BOOL ok = fd >= 0 && CycleWriteSynced(fd, data);
    int err = errno;
    if (fd >= 0) close(fd);
    if (ok) {
        ok = rename(tmp.fileSystemRepresentation, self.fileURL.fileSystemRepresentation) == 0
            && CycleSyncDirectory(self.fileURL.URLByDeletingLastPathComponent);
        err = errno;
    }
    if (!ok && error) *error = [NSError errorWithDomain:NSPOSIXErrorDomain code:err userInfo:nil];
    return ok;
}

- (NSArray<NSString *> *)keysWithPrefix:(NSString *)prefix {
    NSMutableArray *keys = [NSMutableArray array];
    for (NSString *k in self.values) if (prefix.length == 0 || [k hasPrefix:prefix]) [keys addObject:k];
    return [keys sortedArrayUsingSelector:@selector(compare:)];
}

@end
