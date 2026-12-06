#import "TasksCloneStateStore.h"

#import <Security/Security.h>

#import "BakedConfig.h"
#import "GLDurableOutbox.h"
#import "TasksClone-Swift.h"

// Service, account names and access group must equal the constants in
// TasksCloneWidget/TasksCloneWidgetModel.swift (TasksCloneConfigTests pins this). The access group is
// the Team-ID-prefixed string, not the `$(AppIdentifierPrefix)` macro used in the .entitlements file:
// SecItem calls need the resolved value at runtime (copied from ListsStateStore.m).
static NSString *const kService = @"com.oliverullman.tasksclone";
static NSString *const kAccountSnapshot = @"snapshot";
static NSString *const kAccountConfig = @"config";
static NSString *const kAccountWidgetOps = @"widgetops";
static NSString *const kAccessGroup = @"J66WVM2DTX.com.oliverullman.tasksclone";

// The tailnet-only HTTPS port of the tasks server on the box GL_BAKED_HOST names (served by
// `tailscale serve`, like Lists on 9346). HTTPS because ATS blocks plain http.
static NSInteger const kTasksServerPort = 9348;

static NSString *const kErrorDomain = @"TasksCloneStateStore";

// `since` for a send-only sync request: a cursor past every row, so the response carries no rows.
// (The page does its own pull; this request only needs the ops applied.)
static long long const kSinceNothing = 9007199254740991LL;

static NSError *StoreError(NSInteger code, NSString *message) {
    return [NSError errorWithDomain:kErrorDomain code:code userInfo:@{NSLocalizedDescriptionKey: message}];
}

@interface TasksCloneStateStore ()
@property (nonatomic, strong) GLDurableOutbox *outbox;
@end

@implementation TasksCloneStateStore

- (instancetype)init {
    if ((self = [super init])) {
        NSURL *support = [NSFileManager.defaultManager URLForDirectory:NSApplicationSupportDirectory inDomain:NSUserDomainMask
                                                     appropriateForURL:nil create:YES error:NULL];
        NSAssert(support, @"Application Support directory unavailable");
        NSURL *dir = [support URLByAppendingPathComponent:@"TasksCloneOutbox" isDirectory:YES];
        // The outbox builds the full URL from an item's path; the token is added at send time and never
        // written to disk. Own instance, not +[GLDurableOutbox shared], which targets the drop server.
        _outbox = [[GLDurableOutbox alloc] initWithDirectory:dir
                                                   urlBuilder:^NSURL *(NSString *path) {
            return [NSURL URLWithString:[NSString stringWithFormat:@"https://%@:%ld%@", GL_BAKED_HOST, (long)kTasksServerPort, path]];
        }
                                                        token:GL_BAKED_TOKEN
                                         sessionConfiguration:nil];
        // Flushes now (drains what a previous run left on disk) and on every app-active.
        [_outbox startDraining];
    }
    return self;
}

// ---- keychain ----

- (NSDictionary *)queryForAccount:(NSString *)account {
    return @{
        (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
        (__bridge id)kSecAttrService: kService,
        (__bridge id)kSecAttrAccount: account,
        (__bridge id)kSecAttrAccessGroup: kAccessGroup,
    };
}

// Inserts or updates one generic-password item. A failure is returned as an NSError, including
// errSecMissingEntitlement: a signed build always has the entitlement, so seeing it means the build is wrong.
- (BOOL)writeKeychain:(NSData *)payload account:(NSString *)account error:(NSError **)error {
    NSDictionary *query = [self queryForAccount:account];
    OSStatus status = SecItemUpdate((__bridge CFDictionaryRef)query, (__bridge CFDictionaryRef)@{(__bridge id)kSecValueData: payload});
    if (status == errSecItemNotFound) {
        NSMutableDictionary *insert = [query mutableCopy];
        insert[(__bridge id)kSecValueData] = payload;
        // AfterFirstUnlock, not WhenUnlocked: the widget must read this while the phone is locked.
        insert[(__bridge id)kSecAttrAccessible] = (__bridge id)kSecAttrAccessibleAfterFirstUnlock;
        status = SecItemAdd((__bridge CFDictionaryRef)insert, NULL);
    }
    if (status != errSecSuccess) {
        if (error) *error = StoreError(4, [NSString stringWithFormat:@"keychain write of %@ failed (OSStatus %d, group %@)", account, (int)status, kAccessGroup]);
        return NO;
    }
    return YES;
}

// The parsed JSON of an item, nil with *error nil when the item does not exist yet.
- (id)readKeychainJSONAccount:(NSString *)account error:(NSError **)error {
    NSMutableDictionary *query = [[self queryForAccount:account] mutableCopy];
    query[(__bridge id)kSecReturnData] = @YES;
    query[(__bridge id)kSecMatchLimit] = (__bridge id)kSecMatchLimitOne;
    CFTypeRef result = NULL;
    OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &result);
    if (status == errSecItemNotFound) return nil;
    if (status != errSecSuccess) {
        if (error) *error = StoreError(5, [NSString stringWithFormat:@"keychain read of %@ failed (OSStatus %d)", account, (int)status]);
        return nil;
    }
    NSData *data = CFBridgingRelease(result);
    return [NSJSONSerialization JSONObjectWithData:data options:0 error:error];
}

- (BOOL)writeKeychainJSON:(id)object account:(NSString *)account error:(NSError **)error {
    NSData *data = [NSJSONSerialization dataWithJSONObject:object options:0 error:error];
    if (!data) return NO;
    return [self writeKeychain:data account:account error:error];
}

// The widget's queue of edits: [{opId, ts, type, id, sent}], oldest first. Empty when none yet.
- (NSArray<NSDictionary *> *)widgetOpsError:(NSError **)error {
    id ops = [self readKeychainJSONAccount:kAccountWidgetOps error:error];
    if (!ops) return error && *error ? nil : @[];
    if (![ops isKindOfClass:NSArray.class]) {
        if (error) *error = StoreError(6, [NSString stringWithFormat:@"widgetops holds a %@, not an array", [ops class]]);
        return nil;
    }
    return ops;
}

// ---- snapshot ----

+ (NSDictionary *)widgetSnapshotFromPageSnapshot:(NSDictionary *)snapshot hiddenTaskIds:(NSSet<NSString *> *)hidden error:(NSError **)error {
    for (NSString *key in @[@"lists", @"tasks"]) {
        if (![snapshot[key] isKindOfClass:NSArray.class]) {
            if (error) *error = StoreError(3, [NSString stringWithFormat:@"snapshot.%@ is a %@, not an array", key, [snapshot[key] class]]);
            return nil;
        }
    }
    NSMutableArray *tasks = [NSMutableArray array];
    for (NSDictionary *task in snapshot[@"tasks"]) {
        if (![task isKindOfClass:NSDictionary.class] || ![task[@"id"] isKindOfClass:NSString.class]) {
            if (error) *error = StoreError(3, @"snapshot.tasks holds an entry without a string id");
            return nil;
        }
        if (![hidden containsObject:task[@"id"]]) [tasks addObject:task];
    }
    return @{@"lists": snapshot[@"lists"], @"tasks": tasks};
}

- (BOOL)saveSnapshot:(NSDictionary *)snapshot error:(NSError **)error {
    NSArray *ops = [self widgetOpsError:error];
    if (!ops) return NO;
    NSMutableSet *openIds = [NSMutableSet set];
    for (NSDictionary *task in snapshot[@"tasks"]) if ([task[@"id"] isKindOfClass:NSString.class]) [openIds addObject:task[@"id"]];
    // A widget edit that has been sent (by the widget or the outbox) and no longer shows as open on the
    // page has been caught up with: forget it. Until then the task stays hidden from the widget, so a
    // page that has not synced yet cannot bring a task back that the user just checked off.
    NSMutableArray *remaining = [NSMutableArray array];
    NSMutableSet *hidden = [NSMutableSet set];
    for (NSDictionary *op in ops) {
        if ([op[@"sent"] boolValue] && ![openIds containsObject:op[@"id"]]) continue;
        [remaining addObject:op];
        [hidden addObject:op[@"id"]];
    }
    if (remaining.count != ops.count && ![self writeKeychainJSON:remaining account:kAccountWidgetOps error:error]) return NO;

    NSDictionary *widget = [TasksCloneStateStore widgetSnapshotFromPageSnapshot:snapshot hiddenTaskIds:hidden error:error];
    if (!widget) return NO;
    if (![self writeKeychainJSON:widget account:kAccountSnapshot error:error]) return NO;
    // The widget sends its own edits, so it needs the server URL and token (the keychain is the only
    // thing the two processes share).
    NSDictionary *config = @{@"baseUrl": [NSString stringWithFormat:@"https://%@:%ld", GL_BAKED_HOST, (long)kTasksServerPort], @"token": GL_BAKED_TOKEN};
    if (![self writeKeychainJSON:config account:kAccountConfig error:error]) return NO;
    [GLTasksCloneWidgetReload reloadAllTimelines];
    return YES;
}

// ---- outbox ----

- (BOOL)queueOp:(NSDictionary *)op error:(NSError **)error {
    NSString *opId = op[@"opId"];
    if (![opId isKindOfClass:NSString.class] || !opId.length) {
        if (error) *error = StoreError(7, @"op without a string opId");
        return NO;
    }
    for (NSDictionary *item in self.outbox.items) {
        if ([item[@"meta"][@"opId"] isEqualToString:opId]) return YES; // already queued
    }
    NSData *body = [NSJSONSerialization dataWithJSONObject:@{@"since": @(kSinceNothing), @"ops": @[op]} options:0 error:error];
    if (!body) return NO;
    // retryTransient: a 5xx/429 from the box means "try again", not "refused", so the op stays queued.
    // Any other non-2xx rejects the item (the server never produces one for a valid op: a rejected
    // op is a 200 with results[].status = rejected, which the page shows when it sends the same op).
    return [self.outbox enqueueKind:@"tasks-sync" path:@"/api/sync"
                            headers:@{@"Content-Type": @"application/json"}
                               body:body meta:@{@"opId": opId} keepResult:NO acceptedStatuses:nil
                     retryTransient:YES error:error] != nil;
}

- (BOOL)handoffOps:(NSArray<NSDictionary *> *)ops error:(NSError **)error done:(void (^)(void))done {
    for (NSDictionary *op in ops) {
        if (![self queueOp:op error:error]) return NO;
    }
    [self.outbox flushWithCompletion:done];
    return YES;
}

- (BOOL)drainWidgetOpsError:(NSError **)error done:(void (^)(void))done {
    NSArray *ops = [self widgetOpsError:error];
    if (!ops) return NO;
    NSMutableArray *updated = [NSMutableArray array];
    BOOL changed = NO;
    for (NSDictionary *op in ops) {
        if ([op[@"sent"] boolValue]) { [updated addObject:op]; continue; }
        NSMutableDictionary *wire = [op mutableCopy];
        [wire removeObjectForKey:@"sent"];
        if (![self queueOp:wire error:error]) return NO;
        NSMutableDictionary *marked = [op mutableCopy];
        marked[@"sent"] = @YES;
        [updated addObject:marked];
        changed = YES;
    }
    if (changed && ![self writeKeychainJSON:updated account:kAccountWidgetOps error:error]) return NO;
    [self.outbox flushWithCompletion:done];
    return YES;
}

@end
