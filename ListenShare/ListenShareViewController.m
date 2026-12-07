#import "ListenShareViewController.h"
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import "ListenBakedConfig.h"
#import "ListenShareCore.h"

// Same port ListenViewController uses: the tailnet-only HTTPS front for the server on 8315.
static NSInteger const kListenPort = 9315;

@implementation ListenShareViewController {
    UIActivityIndicatorView *_spinner;
    UILabel *_title;
    UILabel *_detail;
    UIButton *_retry;
    UIButton *_view;
    UIButton *_close;
    NSURL *_url;
    NSString *_itemId;
    NSTimer *_poll;
    BOOL _pollInFlight;
    BOOL _posting;
    // Close tapped while the create POST is still out: dismissal waits for its answer (~1 s) so the share is never lost.
    BOOL _closeWhenPosted;
    // One opId per share: a Retry after a lost response replays the same add, which the server dedupes.
    NSString *_opId;
}

- (void)viewDidLoad {
    [super viewDidLoad];
    self.view.backgroundColor = UIColor.systemBackgroundColor;
    _opId = NSUUID.UUID.UUIDString;

    _title = [UILabel new];
    _title.font = [UIFont preferredFontForTextStyle:UIFontTextStyleHeadline];
    _title.textAlignment = NSTextAlignmentCenter;
    _detail = [UILabel new];
    _detail.font = [UIFont preferredFontForTextStyle:UIFontTextStyleSubheadline];
    _detail.textColor = UIColor.secondaryLabelColor;
    _detail.textAlignment = NSTextAlignmentCenter;
    _detail.numberOfLines = 3;
    _detail.lineBreakMode = NSLineBreakByTruncatingMiddle;
    _spinner = [[UIActivityIndicatorView alloc] initWithActivityIndicatorStyle:UIActivityIndicatorViewStyleLarge];
    _retry = [UIButton buttonWithType:UIButtonTypeSystem];
    [_retry setTitle:@"Retry" forState:UIControlStateNormal];
    [_retry addTarget:self action:@selector(post) forControlEvents:UIControlEventTouchUpInside];
    _view = [UIButton buttonWithType:UIButtonTypeSystem];
    [_view setTitle:@"View" forState:UIControlStateNormal];
    _view.titleLabel.font = [UIFont preferredFontForTextStyle:UIFontTextStyleHeadline];
    [_view addTarget:self action:@selector(viewItem) forControlEvents:UIControlEventTouchUpInside];
    _close = [UIButton buttonWithType:UIButtonTypeSystem];
    [_close setTitle:@"Close" forState:UIControlStateNormal];
    [_close setTitle:@"Closing" forState:UIControlStateDisabled];
    [_close addTarget:self action:@selector(close) forControlEvents:UIControlEventTouchUpInside];

    UIStackView *stack = [[UIStackView alloc] initWithArrangedSubviews:@[_spinner, _title, _detail, _retry, _view, _close]];
    stack.axis = UILayoutConstraintAxisVertical;
    stack.spacing = 14;
    stack.alignment = UIStackViewAlignmentCenter;
    stack.translatesAutoresizingMaskIntoConstraints = NO;
    [self.view addSubview:stack];
    [NSLayoutConstraint activateConstraints:@[
        [stack.centerYAnchor constraintEqualToAnchor:self.view.centerYAnchor],
        [stack.leadingAnchor constraintEqualToAnchor:self.view.layoutMarginsGuide.leadingAnchor],
        [stack.trailingAnchor constraintEqualToAnchor:self.view.layoutMarginsGuide.trailingAnchor],
    ]];
    [self showWorking];
    [self findURLThen:^(NSURL *url) {
        self->_url = url;
        if (url) [self post];
        else [self showFailure:@"No link found in this share."];
    }];
}

#pragma mark - State

// Close is visible in every state. The server pushes "Ready" when the sheet is closed before the import finishes.
- (void)showWorking {
    _title.text = @"Importing";
    _detail.text = _url.absoluteString;
    [_spinner startAnimating];
    _retry.hidden = YES;
    _view.hidden = YES;
}

- (void)showStatus:(NSString *)status itemTitle:(NSString *)itemTitle {
    _title.text = [ListenShareCore labelForItemStatus:status];
    _detail.text = itemTitle.length ? itemTitle : _url.absoluteString;
}

- (void)showFailure:(NSString *)message {
    [_spinner stopAnimating];
    _title.text = @"Could not import";
    _detail.text = message;
    // No URL means nothing to retry.
    _retry.hidden = _url == nil || _itemId != nil;
    _view.hidden = YES;
}

- (void)showReady:(NSString *)itemTitle {
    [_spinner stopAnimating];
    _title.text = @"Ready";
    _detail.text = itemTitle.length ? itemTitle : _url.absoluteString;
    _retry.hidden = YES;
    _view.hidden = NO;
}

- (void)close {
    [_poll invalidate];
    if (_posting) {
        _closeWhenPosted = YES;
        _close.enabled = NO;
        return;
    }
    [self.extensionContext completeRequestReturningItems:@[] completionHandler:nil];
}

#pragma mark - Network

- (void)post {
    _posting = YES;
    [self showWorking];
    NSError *err = nil;
    NSURLRequest *req = [ListenShareCore importRequestForURL:_url opId:_opId bakedBaseURL:GL_BAKED_BASE_URL
                                                  bakedHost:GL_BAKED_HOST port:kListenPort
                                                guestCookie:GL_BAKED_GUEST_COOKIE error:&err];
    if (!req) { _posting = NO; [self showFailure:err.localizedDescription]; return; }
    [[NSURLSession.sharedSession dataTaskWithRequest:req completionHandler:^(NSData *data, NSURLResponse *resp, NSError *error) {
        NSString *failure = [ListenShareCore failureForResponse:(NSHTTPURLResponse *)resp data:data error:error];
        NSString *itemId = failure ? nil : [ListenShareCore itemIdFromCreateReply:data];
        dispatch_async(dispatch_get_main_queue(), ^{
            self->_posting = NO;
            if (failure) { self->_closeWhenPosted = NO; self->_close.enabled = YES; [self showFailure:failure]; return; }
            if (self->_closeWhenPosted) { [self.extensionContext completeRequestReturningItems:@[] completionHandler:nil]; return; }
            self->_itemId = itemId;
            [self showStatus:@"queued" itemTitle:nil];
            [self startPolling];
        });
    }] resume];
}

- (void)startPolling {
    [_poll invalidate];
    _poll = [NSTimer scheduledTimerWithTimeInterval:2 target:self selector:@selector(pollOnce) userInfo:nil repeats:YES];
    [self pollOnce];
}

- (void)pollOnce {
    if (_pollInFlight) return;
    NSURLRequest *req = [ListenShareCore statusRequestForItemId:_itemId bakedBaseURL:GL_BAKED_BASE_URL bakedHost:GL_BAKED_HOST
                                                           port:kListenPort guestCookie:GL_BAKED_GUEST_COOKIE];
    _pollInFlight = YES;
    [[NSURLSession.sharedSession dataTaskWithRequest:req completionHandler:^(NSData *data, NSURLResponse *resp, NSError *error) {
        NSString *failure = [ListenShareCore failureForResponse:(NSHTTPURLResponse *)resp data:data error:error];
        id body = failure ? nil : [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
        NSDictionary *item = [body isKindOfClass:NSDictionary.class] ? body : nil;
        dispatch_async(dispatch_get_main_queue(), ^{
            self->_pollInFlight = NO;
            if (!self->_poll.valid) return; // closed while this poll was out
            if (failure) { self->_detail.text = failure; return; } // keep polling: a dropped connection recovers
            NSString *status = [item[@"status"] isKindOfClass:NSString.class] ? item[@"status"] : @"";
            NSString *title = [item[@"title"] isKindOfClass:NSString.class] ? item[@"title"] : nil;
            if ([status isEqualToString:@"ready"]) { [self->_poll invalidate]; [self showReady:title]; }
            else if ([status isEqualToString:@"failed"]) {
                [self->_poll invalidate];
                [self showFailure:[item[@"error"] isKindOfClass:NSString.class] ? item[@"error"] : @"The import failed."];
            } else [self showStatus:status itemTitle:title];
        });
    }] resume];
}

#pragma mark - Open the app

// Extensions cannot call UIApplication directly; the responder chain reaches the host UIApplication, which does open URLs.
// Only UIApplication will do: the extension's UIWindowScene answers the same selector with a different signature and
// cannot open another app (see ShareToDesktop/ShareViewController.m).
- (void)viewItem {
    NSURL *link = [ListenShareCore deepLinkForItemId:_itemId extensionBundleId:NSBundle.mainBundle.bundleIdentifier];
    Class applicationClass = NSClassFromString(@"UIApplication");
    SEL openSelector = NSSelectorFromString(@"openURL:options:completionHandler:");
    UIResponder *responder = self;
    while ((responder = responder.nextResponder) != nil) {
        if (![responder isKindOfClass:applicationClass] || ![responder respondsToSelector:openSelector]) continue;
        NSInvocation *inv = [NSInvocation invocationWithMethodSignature:[responder methodSignatureForSelector:openSelector]];
        inv.selector = openSelector;
        inv.target = responder;
        [inv retainArguments];
        NSDictionary *options = @{};
        NSExtensionContext *context = self.extensionContext;
        UILabel *detail = _detail;
        void (^completion)(BOOL) = ^(BOOL success) {
            dispatch_async(dispatch_get_main_queue(), ^{
                if (success) [context completeRequestReturningItems:@[] completionHandler:nil];
                else detail.text = @"Could not open Listen.";
            });
        };
        [inv setArgument:&link atIndex:2];
        [inv setArgument:&options atIndex:3];
        [inv setArgument:&completion atIndex:4];
        [inv invoke];
        return;
    }
    _detail.text = @"Could not open Listen.";
}

#pragma mark - Shared item

// The first web URL among the attachments: a public.url item, or plain text containing a link (the YouTube app shares text).
- (void)findURLThen:(void (^)(NSURL *))done {
    NSMutableArray<NSItemProvider *> *providers = [NSMutableArray array];
    for (NSExtensionItem *item in self.extensionContext.inputItems) [providers addObjectsFromArray:item.attachments];
    [self scan:providers index:0 done:done];
}

- (void)scan:(NSArray<NSItemProvider *> *)providers index:(NSUInteger)i done:(void (^)(NSURL *))done {
    if (i >= providers.count) { dispatch_async(dispatch_get_main_queue(), ^{ done(nil); }); return; }
    NSItemProvider *p = providers[i];
    NSString *type = [p hasItemConformingToTypeIdentifier:UTTypeURL.identifier] ? UTTypeURL.identifier
                   : [p hasItemConformingToTypeIdentifier:UTTypePlainText.identifier] ? UTTypePlainText.identifier : nil;
    if (!type) { [self scan:providers index:i + 1 done:done]; return; }
    [p loadItemForTypeIdentifier:type options:nil completionHandler:^(id item, NSError *error) {
        NSURL *url = nil;
        if ([item isKindOfClass:NSURL.class]) url = [ListenShareCore webURLFromURL:item];
        else if ([item isKindOfClass:NSString.class]) url = [ListenShareCore firstWebURLInText:item];
        if (url) { dispatch_async(dispatch_get_main_queue(), ^{ done(url); }); return; }
        [self scan:providers index:i + 1 done:done];
    }];
}

@end
