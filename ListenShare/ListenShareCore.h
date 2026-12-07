// ListenShareCore: the share extension's pure logic (which URL was shared, what request imports it), kept free of
// UIKit and of ListenBakedConfig.h so the host-less SharedTests bundle can compile and test it. The extension's view
// controller passes the baked values in.

#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

extern NSString *const ListenShareErrorDomain;

@interface ListenShareCore : NSObject

/// `url` when it is an http(s) URL with a host, else nil (file URLs and other schemes are rejected).
+ (nullable NSURL *)webURLFromURL:(nullable NSURL *)url;

/// The first http(s) URL inside shared text ("Check this out https://youtu.be/x"), trailing punctuation trimmed, else nil.
+ (nullable NSURL *)firstWebURLInText:(nullable NSString *)text;

/// The page base URL, trailing slash included: `bakedBaseURL` when non-empty, else https://<host>:<port>/. Mirrors
/// ListenViewController's ListenBaseURL(). Nil when the host is still the unbaked placeholder.
+ (nullable NSURL *)baseURLWithBakedBaseURL:(NSString *)bakedBaseURL bakedHost:(NSString *)bakedHost port:(NSInteger)port;

/// POST <base>/api/items with {url, opId, notifyWhenReady:true}; the guest cookie (when non-empty) goes out as listen_guest=<value>.
+ (nullable NSURLRequest *)importRequestForURL:(NSURL *)url
                                          opId:(NSString *)opId
                                  bakedBaseURL:(NSString *)bakedBaseURL
                                     bakedHost:(NSString *)bakedHost
                                          port:(NSInteger)port
                                   guestCookie:(NSString *)guestCookie
                                         error:(NSError **)error;

/// GET <base>/api/items/<id>?watching=1 (the server skips its "Ready" push while these polls keep arriving); same cookie rule.
+ (nullable NSURLRequest *)statusRequestForItemId:(NSString *)itemId
                                     bakedBaseURL:(NSString *)bakedBaseURL
                                        bakedHost:(NSString *)bakedHost
                                             port:(NSInteger)port
                                      guestCookie:(NSString *)guestCookie;

/// The id out of a successful create reply, else nil.
+ (nullable NSString *)itemIdFromCreateReply:(nullable NSData *)data;

/// What the sheet shows for an item's server status: "Queued", "Transcribing", "Writing clear versions", "Generating audio",
/// "Ready", "Failed". An unknown status is shown as is.
+ (NSString *)labelForItemStatus:(NSString *)status;

/// The host app's bundle id from the extension's (com.x.listen.share -> com.x.listen).
+ (NSString *)hostBundleIdForExtensionBundleId:(NSString *)extensionBundleId;

/// <host bundle id>://item/<id>, which ListenAppDelegate opens. Nil when `itemId` is not a plain item id.
+ (nullable NSURL *)deepLinkForItemId:(NSString *)itemId extensionBundleId:(NSString *)extensionBundleId;

/// Nil when the reply is a success (2xx with an item id); otherwise a one-sentence reason for the sheet.
+ (nullable NSString *)failureForResponse:(nullable NSHTTPURLResponse *)response data:(nullable NSData *)data error:(nullable NSError *)error;

@end

NS_ASSUME_NONNULL_END
