import Foundation
import UserNotifications

/// Prunes local alerts the server says are over. Compiled into the app, DueNSE (every alert push runs it) and DueTests, so the
/// app and the extension apply one rule. Only Foundation + UserNotifications + Keychain/Baked, nothing app-only (no Registration,
/// no UIKit), because the extension target has none of that.
///
/// Why this exists: backups are local notifications scheduled ahead of time, and iOS gives no guarantee that the silent dismiss
/// push (or any app wake) arrives. A reminder completed on another device kept firing backups for hours. Every other alert push
/// reaching the NSE, the app coming forward and a background refresh are extra chances to prune.
enum Sweep {
    /// What the server currently says: `live` maps open reminders to their dueAt, `closed` holds completed or deleted ones.
    struct ServerState: Equatable {
        var live: [String: Double]
        var closed: Set<String>
    }

    /// The /api/state body -> ServerState. nil when the body is not the expected shape (the caller reports it, never guesses).
    static func parse(_ data: Data) -> ServerState? {
        guard let state = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let reminders = state["reminders"] as? [String: [String: Any]] else { return nil }
        var live: [String: Double] = [:], closed = Set<String>()
        for (id, r) in reminders {
            if r["completedAt"] is NSNull, r["deletedAt"] is NSNull, let dueAt = (r["dueAt"] as? NSNumber)?.doubleValue { live[id] = dueAt } else { closed.insert(id) }
        }
        return ServerState(live: live, closed: closed)
    }

    /// A delivered alert is stale when its reminder is gone from `live` or sits at another dueAt (repeat advanced, snoozed).
    /// Alerts delivered before pushes carried dueAt have none: they never match, so they count as stale.
    static func isStaleDelivered(_ info: [AnyHashable: Any], live: [String: Double]) -> Bool {
        guard let id = info["reminderId"] as? String else { return false }
        return live[id] != (info["dueAt"] as? NSNumber)?.doubleValue
    }

    /// A pending backup is pruned when its reminder is closed, or the server's dueAt has moved PAST the backup's (snoozed or
    /// rescheduled elsewhere, so the backup would fire for a time that no longer applies).
    /// Kept: a backup dueAt GREATER than the server's (a local offline snooze the server has not seen yet), one for a reminder the
    /// server does not know (created offline), and one without a dueAt (cannot be compared).
    static func shouldPruneBackup(_ info: [AnyHashable: Any], state: ServerState) -> Bool {
        guard let id = info["reminderId"] as? String else { return false }
        if state.closed.contains(id) { return true }
        guard let serverDueAt = state.live[id], let backupDueAt = (info["dueAt"] as? NSNumber)?.doubleValue else { return false }
        return backupDueAt < serverDueAt
    }

    /// GET /api/state with the shared-keychain token. `done` gets nil state plus the reason when unavailable (no token, HTTP error,
    /// unexpected body); the reason is for logs only.
    static func fetchState(timeout: TimeInterval, done: @escaping (ServerState?, String) -> Void) {
        guard let token = Keychain.token else { return done(nil, "keychain token unavailable") }
        var req = URLRequest(url: URL(string: Baked.server + "/api/state")!)
        req.timeoutInterval = timeout
        req.setValue("Bearer \(token)", forHTTPHeaderField: "authorization")
        URLSession.shared.dataTask(with: req) { data, resp, err in
            let status = (resp as? HTTPURLResponse)?.statusCode ?? -1
            guard status == 200, let data = data else { return done(nil, "HTTP \(status) \(String(describing: err))") }
            guard let state = parse(data) else { return done(nil, "unexpected /api/state shape") }
            done(state, "ok")
        }.resume()
    }

    /// Removes the delivered alerts and pending backups `state` says are over; `done` gets the removed counts.
    /// Blocks its calling thread on the notification center, so call it off the main thread.
    static func prune(_ state: ServerState, done: (_ delivered: Int, _ pending: Int) -> Void) {
        let center = UNUserNotificationCenter.current()
        let sem = DispatchSemaphore(value: 0)
        var delivered: [UNNotification] = [], pending: [UNNotificationRequest] = []
        center.getDeliveredNotifications { delivered = $0; sem.signal() }
        center.getPendingNotificationRequests { pending = $0; sem.signal() }
        sem.wait(); sem.wait()
        let staleDelivered = delivered.filter { isStaleDelivered($0.request.content.userInfo, live: state.live) }.map(\.request.identifier)
        let stalePending = pending.filter { shouldPruneBackup($0.content.userInfo, state: state) }.map(\.identifier)
        center.removeDeliveredNotifications(withIdentifiers: staleDelivered)
        center.removePendingNotificationRequests(withIdentifiers: stalePending)
        done(staleDelivered.count, stalePending.count)
    }

    private static let queue = DispatchQueue(label: "due.sweep")

    /// Fetch then prune. `done` gets a one-line outcome for the log and is always called, failure included.
    static func run(timeout: TimeInterval, done: @escaping (_ ok: Bool, _ summary: String) -> Void) {
        fetchState(timeout: timeout) { state, why in
            guard let state = state else { return done(false, why) }
            queue.async { prune(state) { d, p in done(true, "removed \(d) delivered, \(p) pending") } }
        }
    }
}

/// What he has already resolved on this phone but the server may not know yet, shared with DueNSE through the keychain (the only
/// storage both can read). Why: with a poor connection a push still arrives while the app's own requests time out, so the server
/// keeps alerting for a reminder marked done an hour ago. The extension silences those pushes.
enum Resolved {
    /// A Done / snooze / todo tap on the alert of `reminderId` that was due at `dueAt`. Times are epoch ms.
    struct Tap: Codable, Equatable { let reminderId: String; let dueAt: Double; let tappedAt: Double }

    /// A tap or unsent change stops hiding alerts after this long. If it still has not gone through by then something is broken, and a reminder
    /// that alerts once too often is better than one that is silent forever. A guess, not measured.
    static let maxAge: Double = 24 * 3_600_000

    /// An unsent change made in the app at `at`: moved to `dueAt`, or closed when that is nil.
    struct Unsent: Codable, Equatable { let dueAt: Double?; let at: Double }

    /// Is the alert of `reminderId` due at `dueAt` over? `updatedAt` is the reminder's last edit as known by whoever made the alert:
    /// an edit newer than what was done here (reopened or rescheduled on the Mac) always alerts. A tap covers its own due time
    /// only, so a repeating reminder's next alert still sounds; an unsent change covers everything (closed) or earlier times (moved).
    static func covers(reminderId: String, dueAt: Double, updatedAt: Double, taps: [Tap], settled: [String: Unsent], now: Double) -> Bool {
        func holds(_ at: Double) -> Bool { updatedAt <= at && now - at < maxAge }
        if taps.contains(where: { $0.reminderId == reminderId && $0.dueAt == dueAt && holds($0.tappedAt) }) { return true }
        guard let change = settled[reminderId], holds(change.at) else { return false }
        return change.dueAt.map { dueAt < $0 } ?? true
    }

    /// The same question about a notification's userInfo. An alert from before `updatedAt` was sent counts as never edited.
    static func covers(_ info: [AnyHashable: Any]) -> Bool {
        guard let id = info["reminderId"] as? String, let dueAt = (info["dueAt"] as? NSNumber)?.doubleValue else { return false }
        return covers(reminderId: id, dueAt: dueAt, updatedAt: (info["updatedAt"] as? NSNumber)?.doubleValue ?? 0,
                      taps: load("resolvedTaps") ?? [], settled: settled, now: Date().timeIntervalSince1970 * 1000)
    }

    static var settled: [String: Unsent] { load("resolvedUnsent") ?? [:] }
    static func save(taps: [Tap]) throws { try store("resolvedTaps", taps, empty: taps.isEmpty) }
    static func save(settled: [String: Unsent]) throws { try store("resolvedUnsent", settled, empty: settled.isEmpty) }
    static func clear() throws { try save(taps: []); try save(settled: [:]) }

    static func decode<T: Decodable>(_ text: String) -> T? { try? JSONDecoder().decode(T.self, from: Data(text.utf8)) }
    static func encode<T: Encodable>(_ value: T) throws -> String {
        let e = JSONEncoder()
        e.outputFormatting = .sortedKeys // equal values give equal text, so an unchanged one is not rewritten
        return String(data: try e.encode(value), encoding: .utf8)!
    }
    private static func load<T: Decodable>(_ account: String) -> T? { Keychain.get(account).flatMap { decode($0) } }
    private static func store<T: Encodable>(_ account: String, _ value: T, empty: Bool) throws {
        let old = Keychain.get(account)
        if empty { if old != nil { try Keychain.remove(account) }; return }
        let text = try encode(value)
        if text != old { try Keychain.set(account, text) }
    }
}
