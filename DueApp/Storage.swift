import UIKit
import UserNotifications
import Foundation

/// Durable native storage under Application Support/due. The web layer keeps its snapshot, op queue and clock here
/// (one file per key) instead of IndexedDB, which iOS may purge, and the notification-action intents live here too.
enum Storage {
    static let dir: URL = {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("due", isDirectory: true)
        try! FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
        return base
    }()
    private static let queue = DispatchQueue(label: "due.storage")

    enum Failure: Error, LocalizedError {
        case badKey(String)
        var errorDescription: String? { if case .badKey(let k) = self { return "invalid kv key \(k)" }; return nil }
    }

    private static func url(_ key: String) throws -> URL {
        guard key.range(of: "^[A-Za-z0-9._-]+$", options: .regularExpression) != nil, !key.hasPrefix(".") else { throw Failure.badKey(key) }
        return dir.appendingPathComponent("kv-\(key).json")
    }

    static func get(_ key: String) throws -> String? {
        let u = try url(key)
        return try queue.sync { try? String(contentsOf: u, encoding: .utf8) }
    }

    static func set(_ key: String, _ value: String) throws {
        let u = try url(key)
        try queue.sync { try value.write(to: u, atomically: true, encoding: .utf8) }
    }
}

/// Taps on our notification buttons (Done, snooze, todo). Each is written here the instant it happens, before any network, and then
/// goes two ways: `post` sends it to the server, and the web layer applies it to its own snapshot (`takeIntents` / `ackIntents`).
/// Both compute from `tappedAt`, so the order and any repeat do not matter. An entry leaves the file only when BOTH are done:
/// dropping it after one let the other bring the alert back (a stale snapshot re-scheduled its backups; a lost op left the server nagging).
/// Entries from builds before this one have no `dueAt`, `occ`, `posted` or `drained`; they are still posted and drained.
enum Intents {
    private static let file = Storage.dir.appendingPathComponent("intents.json")
    private static let queue = DispatchQueue(label: "due.intents")

    private static func read() -> [[String: Any]] {
        guard let data = try? Data(contentsOf: file) else { return [] }
        return (try! JSONSerialization.jsonObject(with: data)) as! [[String: Any]]
    }
    private static func write(_ list: [[String: Any]]) {
        try! JSONSerialization.data(withJSONObject: list).write(to: file, options: .atomic)
        // Only taps neither side has taken yet: once drained, the web layer's own unsent list covers it; once posted, the server knows.
        do { try Resolved.save(taps: list.filter { !flag($0, "posted") && !flag($0, "drained") }.compactMap(tap)) }
        catch { Registration.report("resolvedSaveFailed", error.localizedDescription) }
    }
    private static func flag(_ i: [String: Any], _ key: String) -> Bool { i[key] as? Bool == true }
    private static func tap(_ i: [String: Any]) -> Resolved.Tap? {
        guard let dueAt = (i["dueAt"] as? NSNumber)?.doubleValue else { return nil }
        return Resolved.Tap(reminderId: i["reminderId"] as! String, dueAt: dueAt, tappedAt: (i["tappedAt"] as! NSNumber).doubleValue)
    }
    /// The web layer converts a todo itself (it needs the todo app's answer), so there is nothing to post for one.
    private static func needsPost(_ i: [String: Any]) -> Bool { !flag(i, "posted") && i["action"] as? String != "todo" }

    /// The action id is stored as is: the web layer looks it up in the same REMINDER_ACTIONS list the buttons were registered from.
    static func append(action: String, reminderId: String, dueAt: Double?, occ: Int?, now: Date = Date()) {
        var intent: [String: Any] = ["id": UUID().uuidString, "reminderId": reminderId, "action": action, "tappedAt": Int(now.timeIntervalSince1970 * 1000)]
        if let dueAt = dueAt { intent["dueAt"] = dueAt }
        if let occ = occ { intent["occ"] = occ } // which repeat the alert was for, so a late tap cannot finish the next one
        queue.sync { write(read() + [intent]) }
    }

    private static func mark(_ ids: [String], _ key: String) {
        queue.sync {
            write(read().compactMap { i in
                guard ids.contains(i["id"] as! String) else { return i }
                var n = i
                n[key] = true
                return flag(n, "drained") && !needsPost(n) ? nil : n
            })
        }
    }

    /// Taps the web layer has not applied yet.
    static func undrained() -> [[String: Any]] { queue.sync { read().filter { !flag($0, "drained") } } }
    static func undrainedTaps() -> [Resolved.Tap] { undrained().compactMap(tap) }
    static func ack(_ ids: [String]) { mark(ids, "drained") }
    /// Logout: the next account must not send this one's taps.
    static func clear() { queue.sync { write([]) } }

    /// Send every tap the server has not confirmed, oldest first. Called at the tap and again on every wake until it works.
    /// `done(false)` = the server could not be reached. A 4xx keeps the tap but moves on, so one bad tap cannot block the rest.
    static func post(done: @escaping (Bool) -> Void) { post(queue.sync { read().filter(needsPost) }[...], done: done) }

    private static func post(_ rest: ArraySlice<[String: Any]>, done: @escaping (Bool) -> Void) {
        guard let i = rest.first else { return done(true) }
        let id = i["reminderId"] as! String, action = i["action"] as! String
        let path = "/api/reminders/\(id.addingPercentEncoding(withAllowedCharacters: .alphanumerics)!)/tap"
        var body: [String: Any] = ["action": action, "tappedAt": i["tappedAt"]!]
        if let occ = i["occ"] { body["occ"] = occ }
        Registration.send(Registration.request(path, body)) { err in
            if let err = err {
                Registration.report("tapWaiting", "\(action) \(id): \(err)")
                return err.hasPrefix("HTTP 4") ? post(rest.dropFirst(), done: done) : done(false)
            }
            Registration.report("tapSent", "\(action) \(id)")
            mark([i["id"] as! String], "posted")
            post(rest.dropFirst(), done: done)
        }
    }
}

// MARK: - Registration (kept in this file so the Xcode project needs no new source entry)

/// APNs device-token registration with the Due server, built so a failed attempt is retried and observable without the phone:
/// every step is reported to POST /api/devices/error (shown as `deviceLog` in GET /api/push), and reports that cannot be
/// delivered are queued and sent later.
enum Registration {
    private static let tokenKey = "due.apnsToken"
    private static let postedKey = "due.apnsTokenPosted"
    private static let queueKey = "due.pendingReports"
    private static let d = UserDefaults.standard
    private static let lock = NSLock()

    /// nil when nobody is logged in: there is no token to authorize the call with.
    static func request(_ path: String, _ body: [String: Any]) -> URLRequest? {
        guard let token = Keychain.token else { return nil }
        var req = URLRequest(url: URL(string: Baked.server + path)!)
        req.httpMethod = "POST"
        req.timeoutInterval = 15
        req.setValue("application/json", forHTTPHeaderField: "content-type")
        req.setValue("Bearer \(token)", forHTTPHeaderField: "authorization")
        req.httpBody = try! JSONSerialization.data(withJSONObject: body)
        return req
    }

    static func send(_ maybeReq: URLRequest?, done: @escaping (String?) -> Void) {
        guard let req = maybeReq else { return done("not logged in") }
        URLSession.shared.dataTask(with: req) { _, resp, err in
            if let err = err { return done(err.localizedDescription) }
            let status = (resp as? HTTPURLResponse)?.statusCode ?? -1
            done(status == 200 ? nil : "HTTP \(status)")
        }.resume()
    }

    /// Report a registration step. Queued first, then flushed, so nothing is lost if the network is down.
    static func report(_ stage: String, _ message: String) {
        NSLog("due: \(stage): \(message)")
        lock.lock()
        var q = d.array(forKey: queueKey) as? [[String: String]] ?? []
        q.append(["stage": stage, "message": "\(ISO8601DateFormatter().string(from: Date())) \(message)"])
        d.set(Array(q.suffix(50)), forKey: queueKey)
        lock.unlock()
        flushReports()
    }

    static func flushReports() {
        guard Keychain.token != nil else { return } // reports stay queued until a login exists
        lock.lock()
        let q = d.array(forKey: queueKey) as? [[String: String]] ?? []
        d.removeObject(forKey: queueKey)
        lock.unlock()
        for item in q {
            send(request("/api/devices/error", item)) { err in
                guard err != nil else { return }
                lock.lock()
                d.set((d.array(forKey: queueKey) as? [[String: String]] ?? []) + [item], forKey: queueKey)
                lock.unlock()
            }
        }
    }

    static func didRegister(token: String) {
        d.set(token, forKey: tokenKey)
        d.set(false, forKey: postedKey)
        report("didRegister", "token \(token.prefix(8))...")
        post(token)
    }

    /// A new login: the stored APNs token must be registered again under the new bearer.
    static func repost() {
        d.set(false, forKey: postedKey)
        retryIfNeeded()
    }

    /// Logout: forget that the APNs token was registered, so the next login registers it again.
    static func reset() {
        d.set(false, forKey: postedKey)
    }

    private static func post(_ token: String) {
        guard Keychain.token != nil else { return } // no login yet; retryIfNeeded posts it after setToken
        send(request("/api/devices", ["token": token, "platform": "ios"])) { err in
            if let err = err {
                d.set(false, forKey: postedKey)
                report("postDeviceFailed", err)
            } else {
                d.set(true, forKey: postedKey)
                report("postDeviceOk", "registered \(token.prefix(8))...")
            }
        }
    }

    /// Called on launch and every time the app becomes active: re-post a token whose last POST failed, and flush queued reports.
    static func retryIfNeeded() {
        if let token = d.string(forKey: tokenKey), !d.bool(forKey: postedKey) { post(token) }
        flushReports()
    }

    static var hasToken: Bool { d.string(forKey: tokenKey) != nil }

    /// Launch diagnostics: the authorization state, and a check that a token callback actually arrived.
    static func watchLaunch(application: UIApplication) {
        UNUserNotificationCenter.current().getNotificationSettings { s in
            report("launch", "authorization=\(s.authorizationStatus.rawValue) alert=\(s.alertSetting.rawValue) hasToken=\(hasToken)")
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 20) {
            if !hasToken {
                report("noTokenAfter20s", "no didRegister/didFail callback yet; calling registerForRemoteNotifications again")
                application.registerForRemoteNotifications()
            }
        }
    }
}
