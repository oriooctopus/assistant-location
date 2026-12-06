// Bridges WidgetCenter.reloadAllTimelines() (Swift-only, WidgetKit ships no Objective-C header) so
// TasksCloneStateStore.m can trigger it after every snapshot write. Same shape as ListsWidgetReload.swift.
// Compiled into the Tasks app only; the widget extension reloads its own timelines.
import WidgetKit

// `public` is load-bearing: this target has no bridging header, and Swift only writes
// internal @objc declarations into the generated "TasksClone-Swift.h" for targets that have one.
// Without it the ObjC caller fails with "use of undeclared identifier".
@objc public final class GLTasksCloneWidgetReload: NSObject {
    @objc public static func reloadAllTimelines() {
        WidgetCenter.shared.reloadAllTimelines()
    }
}
