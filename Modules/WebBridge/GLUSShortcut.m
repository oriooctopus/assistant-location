#import "GLUSShortcut.h"

@implementation GLUSShortcut

+ (NSURL *)runURLForOn:(BOOL)on {
    NSURLComponents *components = [[NSURLComponents alloc] init];
    components.scheme = @"shortcuts";
    components.host = @"x-callback-url";
    components.path = @"/run-shortcut";
    // The callbacks only need to bring Superapp back. No module claims the
    // host "us-shortcut" (see +[GLModuleRegistry routeURL:]), so opening one
    // foregrounds the app on whatever screen it was on. Claiming it, or
    // reusing a claimed host, would navigate away from Settings.
    // Outcome is judged by the page from the exit country, not from which
    // callback fired.
    components.queryItems = @[
        [NSURLQueryItem queryItemWithName:@"name" value:on ? @"US on" : @"US off"],
        [NSURLQueryItem queryItemWithName:@"x-success" value:@"overland://us-shortcut/success"],
        [NSURLQueryItem queryItemWithName:@"x-cancel" value:@"overland://us-shortcut/cancel"],
        [NSURLQueryItem queryItemWithName:@"x-error" value:@"overland://us-shortcut/error"],
    ];
    return components.URL;
}

@end
