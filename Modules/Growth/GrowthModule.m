#import "GrowthModule.h"

#import "GLGrowthQuietWindow.h"
#import "GrowthViewController.h"
#import "GLModuleRegistry.h"

@implementation GrowthModule

// Registers this module with GLModuleRegistry as the runtime loads this
// class, before main() runs. See GLModuleRegistry.m and MODULES.md — every
// GLModule conformer needs this exact +load or it silently never gets a tab.
+ (void)load {
    [GLModuleRegistry registerModule:self];
}

+ (NSString *)moduleTitle { return @"Growth"; }

+ (UIImage *)moduleIcon { return [UIImage systemImageNamed:@"leaf"]; }

// 660: Growth lives in the More grid now (New Session took the first tab
// slot at 50) -- see MODULES.md's order list, which this must stay in sync
// with.
+ (NSInteger)moduleOrder { return 660; }

+ (UIViewController *)makeViewController {
    return [[GrowthViewController alloc] init];
}

// Not the default tab (2026-11-30, Oliver: "I would want to land on the to do
// section"). Todos is, always; see TodosModule.m. The quiet window below is
// still recorded but no longer picks the start tab.

+ (void)noteReviewCompletedWithQuietSeconds:(NSNumber *)quietSeconds {
    [GLGrowthQuietWindow noteReviewWithQuietSeconds:quietSeconds
                                           defaults:[NSUserDefaults standardUserDefaults]
                                                now:[NSDate timeIntervalSinceReferenceDate]];
}

+ (BOOL)isWithinQuietWindow {
    // Test hook (same spirit as SceneDelegate's UITEST_RESUME_THRESHOLD_SECONDS):
    // lets sim-test.yml seed "a review completed N seconds ago" (against the
    // default 30-minute window) without driving a real swipe through the
    // growth web app, so the quiet window's OTHER branch (NO -> Todos opens)
    // is provable in CI the same way the resume-threshold branches already
    // are. Read lazily HERE rather than written into NSUserDefaults from a
    // +moduleDidFinishLaunchingWithOptions: hook: that hook would add Growth
    // to the registry's launch-hook fan-out roster (which sim-test.yml pins
    // exactly, deliberately) and would leave real test state behind in the
    // simulator's defaults, for a value only ever read right here.
    NSString *secondsAgoOverride = [[NSProcessInfo processInfo] environment][@"UITEST_GROWTH_REVIEWED_SECONDS_AGO"];
    if (secondsAgoOverride.length > 0) {
        return [secondsAgoOverride doubleValue] < GLGrowthDefaultQuietSeconds;
    }
    return [GLGrowthQuietWindow isQuietInDefaults:[NSUserDefaults standardUserDefaults]
                                              now:[NSDate timeIntervalSinceReferenceDate]];
}

@end
