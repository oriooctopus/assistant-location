#import "ListenShareCore.h"

NSString *const ListenShareErrorDomain = @"ListenShare";

@implementation ListenShareCore

+ (NSURL *)webURLFromURL:(NSURL *)url {
    NSString *scheme = url.scheme.lowercaseString;
    BOOL http = [scheme isEqualToString:@"http"] || [scheme isEqualToString:@"https"];
    return (http && url.host.length) ? url : nil;
}

+ (NSURL *)firstWebURLInText:(NSString *)text {
    if (!text.length) return nil;
    NSRegularExpression *re = [NSRegularExpression regularExpressionWithPattern:@"https?://[^\\s<>\"]+"
                                                                        options:NSRegularExpressionCaseInsensitive error:nil];
    for (NSTextCheckingResult *m in [re matchesInString:text options:0 range:NSMakeRange(0, text.length)]) {
        NSString *raw = [text substringWithRange:m.range];
        raw = [raw stringByTrimmingCharactersInSet:[NSCharacterSet characterSetWithCharactersInString:@".,;:!?)]}'"]];
        NSURL *u = [self webURLFromURL:[NSURL URLWithString:raw]];
        if (u) return u;
    }
    return nil;
}

+ (NSURL *)baseURLWithBakedBaseURL:(NSString *)bakedBaseURL bakedHost:(NSString *)bakedHost port:(NSInteger)port {
    NSString *s = bakedBaseURL;
    if (!s.length) {
        if (!bakedHost.length || [bakedHost isEqualToString:@"NO_HOST_BAKED_IN"]) return nil;
        s = [NSString stringWithFormat:@"https://%@:%ld/", bakedHost, (long)port];
    }
    if (![s hasSuffix:@"/"]) s = [s stringByAppendingString:@"/"];
    return [NSURL URLWithString:s];
}

+ (NSURLRequest *)importRequestForURL:(NSURL *)url opId:(NSString *)opId bakedBaseURL:(NSString *)bakedBaseURL
                            bakedHost:(NSString *)bakedHost port:(NSInteger)port guestCookie:(NSString *)guestCookie
                                error:(NSError **)error {
    NSURL *base = [self baseURLWithBakedBaseURL:bakedBaseURL bakedHost:bakedHost port:port];
    if (!base) {
        if (error) *error = [NSError errorWithDomain:ListenShareErrorDomain code:1
                                            userInfo:@{NSLocalizedDescriptionKey: @"This build has no server address."}];
        return nil;
    }
    NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:[NSURL URLWithString:@"api/items" relativeToURL:base]];
    req.HTTPMethod = @"POST";
    req.timeoutInterval = 30;
    [req setValue:@"application/json" forHTTPHeaderField:@"Content-Type"];
    if (guestCookie.length) [req setValue:[@"listen_guest=" stringByAppendingString:guestCookie] forHTTPHeaderField:@"Cookie"];
    req.HTTPBody = [NSJSONSerialization dataWithJSONObject:@{@"url": url.absoluteString, @"opId": opId} options:0 error:nil];
    return req;
}

+ (NSString *)failureForResponse:(NSHTTPURLResponse *)response data:(NSData *)data error:(NSError *)error {
    if (error) return error.localizedDescription;
    id body = data.length ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
    NSDictionary *json = [body isKindOfClass:NSDictionary.class] ? body : nil;
    if (response.statusCode >= 200 && response.statusCode < 300) {
        return [json[@"id"] isKindOfClass:NSString.class] ? nil : @"The server did not return an item.";
    }
    NSString *msg = [json[@"error"] isKindOfClass:NSString.class] ? json[@"error"] : nil;
    return msg ?: [NSString stringWithFormat:@"The server answered %ld.", (long)response.statusCode];
}

@end
