#import <UIKit/UIKit.h>

// "Import to Listen": the share sheet extension. Posts the shared link to the Listen server's /api/items, the same
// call the page's add-link flow makes, and shows Added or the error with Retry.
@interface ListenShareViewController : UIViewController
@end
