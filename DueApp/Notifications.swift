import UIKit
import UserNotifications

/// Local backup alerts: one per upcoming nag, firing `grace` after the nag time. If the server's push for the nag arrives,
/// the Notification Service Extension cancels the matching backup (same identifier), so the phone alerts once.
enum Notifications {
    static let category = "DUE_NAG"
    /// Check-in reminders (type 'checkin', e.g. "Still overstimmed?") alert under this category so they get Yes / No buttons.
    static let checkinCategory = "DUE_CHECKIN"
    static let grace: TimeInterval = 120
    static let maxPending = 60 // iOS keeps the 64 soonest
    private static let queue = DispatchQueue(label: "due.schedule")

    /// Removes the delivered and pending notifications of one reminder for one dueAt (the server's silent `dismissReminderId` push).
    static func dismiss(reminderId: String, dueAt: Double, done: @escaping () -> Void) {
        func matches(_ info: [AnyHashable: Any]) -> Bool { info["reminderId"] as? String == reminderId && (info["dueAt"] as? NSNumber)?.doubleValue == dueAt }
        queue.async {
            let center = UNUserNotificationCenter.current()
            let sem = DispatchSemaphore(value: 0)
            var delivered: [UNNotification] = [], pending: [UNNotificationRequest] = []
            center.getDeliveredNotifications { delivered = $0; sem.signal() }
            center.getPendingNotificationRequests { pending = $0; sem.signal() }
            sem.wait(); sem.wait()
            let hitDelivered = delivered.filter { matches($0.request.content.userInfo) }.map(\.request.identifier)
            let hitPending = pending.filter { matches($0.content.userInfo) }.map(\.identifier)
            center.removeDeliveredNotifications(withIdentifiers: hitDelivered)
            center.removePendingNotificationRequests(withIdentifiers: hitPending)
            Registration.report("dismiss", "\(reminderId): removed \(hitDelivered.count) of \(delivered.count) delivered, \(hitPending.count) pending")
            done()
        }
    }

    /// Clears what the server says is over (rules in Sweep: delivered alerts of any closed or moved reminder, pending backups of
    /// closed reminders or ones the server has moved past). A pending backup of a reminder the server has not heard about, or one
    /// whose dueAt is greater than the server's, may be an offline edit, so it stays.
    static func sweep(done: @escaping () -> Void) {
        Sweep.run(timeout: 15) { ok, summary in
            Registration.report(ok ? "sweep" : "sweepFailed", summary)
            done()
        }
    }

    private static let actionsKey = "due.notificationActions"
    private static let checkinActionsKey = "due.checkinActions"

    /// The notification buttons are the web layer's REMINDER_ACTIONS (due-clone packages/core/src/actions.ts, the one list
    /// shared with the Mac alert and the right-click menu), sent as [{id, title}] by the `notificationActions` bridge call on
    /// every page load. Cached so launch registers them before the page loads; with no cache yet (first launch), alerts have
    /// no buttons until the page sends them, a second later. The same call carries CHECKIN_ACTIONS for the check-in category.
    static func registerCategories(_ actions: [[String: String]]? = nil, checkin: [[String: String]]? = nil) {
        if let actions = actions { UserDefaults.standard.set(actions, forKey: actionsKey) }
        if let checkin = checkin { UserDefaults.standard.set(checkin, forKey: checkinActionsKey) }
        func cat(_ id: String, _ key: String) -> UNNotificationCategory {
            UNNotificationCategory(identifier: id,
                                   actions: cached(key).map { UNNotificationAction(identifier: $0["id"]!, title: $0["title"]!, options: []) },
                                   intentIdentifiers: [], options: [])
        }
        UNUserNotificationCenter.current().setNotificationCategories([cat(category, actionsKey), cat(checkinCategory, checkinActionsKey)])
    }

    private static func cached(_ key: String) -> [[String: String]] { UserDefaults.standard.array(forKey: key) as? [[String: String]] ?? [] }
    /// Identifiers a notification tap can come back with that are ours (not the default tap or dismiss), from either category.
    static var actionIds: Set<String> { Set((cached(actionsKey) + cached(checkinActionsKey)).map { $0["id"]! }) }

    struct Nag { let id: String; let reminderId: String; let at: Date; let dueAt: Double; let occ: Int; let updatedAt: Double; let title: String; let timeSensitive: Bool; let link: String?; let category: String }

    /// Make the pending set equal the given nags (nearest first). Existing alerts for still-wanted nags are kept untouched;
    /// a nag whose time has passed never gets a new alert (only its already-pending one survives).
    /// Delivered alerts (pushes and local backups) whose reminder is not in `live` (completed or deleted anywhere) or whose dueAt
    /// differs from `live[reminder]` (repeat advanced, snoozed) are removed.
    static func replace(with raw: [[String: Any]], live: [String: Double]) {
        // The page schedules from its own snapshot, which may not have applied the latest taps: those alerts must not come back.
        let taps = Intents.undrainedTaps(), nowMs = Date().timeIntervalSince1970 * 1000
        let nags: [Nag] = raw.map {
            Nag(id: $0["id"] as! String, reminderId: $0["reminderId"] as! String,
                at: Date(timeIntervalSince1970: ($0["at"] as! Double) / 1000), dueAt: $0["dueAt"] as! Double, occ: $0["occ"] as! Int, updatedAt: $0["updatedAt"] as! Double, title: $0["title"] as! String,
                timeSensitive: ($0["level"] as? String) == "timeSensitive", link: $0["link"] as? String, category: $0["category"] as! String)
        }.filter { !Resolved.covers(reminderId: $0.reminderId, dueAt: $0.dueAt, updatedAt: $0.updatedAt, taps: taps, settled: [:], now: nowMs) }
        let wanted = Array(nags.sorted { $0.at < $1.at }.prefix(maxPending))
        queue.async {
            let center = UNUserNotificationCenter.current()
            let sem = DispatchSemaphore(value: 0)
            var pending: [UNNotificationRequest] = []
            center.getPendingNotificationRequests { pending = $0; sem.signal() }
            sem.wait()
            var delivered: [UNNotification] = []
            center.getDeliveredNotifications { delivered = $0; sem.signal() }
            sem.wait()
            let closed = delivered.filter { Sweep.isStaleDelivered($0.request.content.userInfo, live: live) }.map(\.request.identifier)
            if !closed.isEmpty { center.removeDeliveredNotifications(withIdentifiers: closed) }
            let wantedIds = Set(wanted.map(\.id))
            let have = Dictionary(uniqueKeysWithValues: pending.map { ($0.identifier, $0) })
            let stale = pending.map(\.identifier).filter { !wantedIds.contains($0) }
            if !stale.isEmpty { center.removePendingNotificationRequests(withIdentifiers: stale) }
            let now = Date()
            for n in wanted {
                let fire = n.at.addingTimeInterval(grace)
                // the link is compared too: one added or changed after scheduling must reach the pending backup
                // and the occurrence: two repeats can share a nag time, and Done on an alert with the old number would be ignored
                if let existing = have[n.id], existing.content.body == n.title, existing.content.userInfo["link"] as? String == n.link,
                   (existing.content.userInfo["occ"] as? NSNumber)?.intValue == n.occ { continue }
                if n.at <= now { continue }
                let c = UNMutableNotificationContent()
                c.title = "Due"
                c.body = n.title
                c.sound = .default
                c.categoryIdentifier = n.category
                c.threadIdentifier = n.reminderId
                c.userInfo = ["reminderId": n.reminderId, "nagId": n.id, "dueAt": n.dueAt, "occ": n.occ, "updatedAt": n.updatedAt]
                if let link = n.link { c.userInfo["link"] = link }
                if n.timeSensitive { c.interruptionLevel = .timeSensitive }
                let req = UNNotificationRequest(identifier: n.id, content: c,
                                                trigger: UNTimeIntervalNotificationTrigger(timeInterval: max(1, fire.timeIntervalSince(now)), repeats: false))
                center.add(req) { if let e = $0 { NSLog("due: schedule \(n.id) failed: \(e)") } }
            }
        }
    }
}
