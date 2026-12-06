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
    UIButton *_cancel;
    NSURL *_url;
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
    _cancel = [UIButton buttonWithType:UIButtonTypeSystem];
    [_cancel setTitle:@"Cancel" forState:UIControlStateNormal];
    [_cancel addTarget:self action:@selector(cancel) forControlEvents:UIControlEventTouchUpInside];

    UIStackView *stack = [[UIStackView alloc] initWithArrangedSubviews:@[_spinner, _title, _detail, _retry, _cancel]];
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

- (void)showWorking {
    _title.text = @"Importing";
    _detail.text = _url.absoluteString;
    [_spinner startAnimating];
    _retry.hidden = YES;
    _cancel.hidden = YES;
}

- (void)showFailure:(NSString *)message {
    [_spinner stopAnimating];
    _title.text = @"Could not import";
    _detail.text = message;
    // No URL means nothing to retry; Cancel is the only way out.
    _retry.hidden = _url == nil;
    _cancel.hidden = NO;
}

- (void)showAdded {
    [_spinner stopAnimating];
    _title.text = @"Added";
    _detail.text = _url.absoluteString;
    _retry.hidden = YES;
    _cancel.hidden = YES;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(1.0 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        [self.extensionContext completeRequestReturningItems:@[] completionHandler:nil];
    });
}

- (void)cancel {
    [self.extensionContext cancelRequestWithError:[NSError errorWithDomain:ListenShareErrorDomain code:2 userInfo:nil]];
}

#pragma mark - Network

- (void)post {
    [self showWorking];
    NSError *err = nil;
    NSURLRequest *req = [ListenShareCore importRequestForURL:_url opId:_opId bakedBaseURL:GL_BAKED_BASE_URL
                                                  bakedHost:GL_BAKED_HOST port:kListenPort
                                                guestCookie:GL_BAKED_GUEST_COOKIE error:&err];
    if (!req) { [self showFailure:err.localizedDescription]; return; }
    [[NSURLSession.sharedSession dataTaskWithRequest:req completionHandler:^(NSData *data, NSURLResponse *resp, NSError *error) {
        NSString *failure = [ListenShareCore failureForResponse:(NSHTTPURLResponse *)resp data:data error:error];
        dispatch_async(dispatch_get_main_queue(), ^{
            if (failure) [self showFailure:failure]; else [self showAdded];
        });
    }] resume];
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
