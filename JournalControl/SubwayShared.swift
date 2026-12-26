// Subway times, the half compiled into BOTH the Superapp and the JournalControl widget extension: the state shape the
// server (location-server/lib/subway.mjs) sends, the HTTP client, one-shot location, and the intent behind the
// widget's button.
//
// Why both targets: a LiveActivityStartingIntent's perform() runs in the APP process (that is what lets it start a
// Live Activity without opening the app), but Button(intent:) in the widget needs the type visible to the extension.
//
// The two `private let` lines below are rewritten by ota.yml's bake step (sed on the exact text; the placeholders must
// not appear anywhere else in this file, or the post-bake guard fails). Host and token never live in git.

import ActivityKit
import AppIntents
import CoreLocation
import Foundation

private let subwayHost = "NO_HOST_BAKED_IN"
private let subwayToken = "NO_TOKEN_BAKED_IN"

/// Mirrors buildState() in lib/subway.mjs; also the Live Activity's ContentState, so the server's APNs
/// `content-state` JSON must keep these exact keys.
struct SubwayState: Codable, Hashable {
    struct Row: Codable, Hashable {
        var line: String      // bullet letter/number, e.g. "A", "6"
        var dest: String      // terminal station
        var mins: Int         // whole minutes to arrival
        var verdict: String   // "N min spare" | "run" | "miss", vs the walk to the station
        var sched: Bool       // no vehicle position yet: schedule guess, shown as "~N"
        var arrive: Double    // epoch seconds the train reaches the station; the UI derives minutes and leave-by from it
        /// The platform's MTA direction sign ("Uptown", "Brooklyn", "Manhattan"...). Subway screen states only: the
        /// server leaves it out of widget/Live Activity states (APNs 4096-byte cap), and older servers never send it.
        var toward: String? = nil
    }
    var station: String
    var walkMin: Int
    var walkSec: Double   // walk to the station in seconds (walkMin is this, rounded)
    var rows: [Row]
    var alerts: [Alert] = []   // recent service problems on the lines in `rows`, worst first (absent from older servers)
    /// Every line at the station, hidden ones included, so a UI can offer to show them again (absent from older servers).
    var lines: [LineEntry] = []
    /// Where he is going (set manually, shared from Google Maps or taken from the calendar); the server then keeps only
    /// trains that reach it directly. Absent when none is set.
    var destination: Destination?
    /// Subway screen only: the other stations in walking range with their soonest trains (with a destination, only
    /// those with a direct train). Empty in widget/Live Activity states and from older servers.
    var nearby: [NearbyStation] = []
    var ts: Double

    struct NearbyStation: Codable, Hashable {
        var station: String
        var walkMin: Int
        var walkSec: Double
        var rows: [Row]
    }

    struct LineEntry: Codable, Hashable {
        var line: String
        var hidden: Bool      // the per-station filter (server-side) hides this line's trains
    }

    struct Destination: Codable, Hashable {
        var name: String
        var source: String          // "manual" | "share" | "calendar"
        var noDirect: Bool?         // no direct train reaches it: the rows are the unfiltered ones
    }

    /// A recent service problem on one line: active now, or ended within the last hour.
    struct Alert: Codable, Hashable {
        var line: String
        var kind: String      // "delays" | "suspended" | "reroute" | "skipped"
        var severe: Bool
        var since: Double     // epoch seconds the alert started
        var active: Bool
        var ended: Double?    // epoch seconds it ended, when no longer active
        var text: String      // short MTA header
    }

    enum CodingKeys: String, CodingKey { case station, walkMin, walkSec, rows, alerts, lines, destination, nearby, ts }
}

extension SubwayState {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        station = try c.decode(String.self, forKey: .station)
        walkMin = try c.decode(Int.self, forKey: .walkMin)
        walkSec = try c.decode(Double.self, forKey: .walkSec)
        rows = try c.decode([Row].self, forKey: .rows)
        alerts = try c.decodeIfPresent([Alert].self, forKey: .alerts) ?? []
        lines = try c.decodeIfPresent([LineEntry].self, forKey: .lines) ?? []
        destination = try c.decodeIfPresent(Destination.self, forKey: .destination)
        nearby = try c.decodeIfPresent([NearbyStation].self, forKey: .nearby) ?? []
        ts = try c.decode(Double.self, forKey: .ts)
    }
}

struct SubwayAttributes: ActivityAttributes {
    typealias ContentState = SubwayState
}

/// What the Work On card can do with its line: check it off in the Lists app, swap it for another one, or hide it for a while.
enum WorkOnButton: String, Codable, Hashable { case done, next, snooze }

/// What is open on the card: the three actions, or the Snooze grid.
enum WorkOnMenu: String, Codable, Hashable {
    case actions, snooze

    /// The actions open where the ••• was, so the second half of a double tap hits one of them: a pick this soon is not one.
    static func pickCounts(openedAt: Date?, now: Date) -> Bool { openedAt.map { now.timeIntervalSince($0) >= 0.5 } ?? true }
}

/// The "Work On" card the server push-to-starts five times a day (location-server/lib/workon.mjs). The server sends this
/// type name as `attributes-type`, so it must stay `WorkOnAttributes`.
struct WorkOnAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var text: String
        // Set only by the card's button intents (never by the server's push), so optional: {"text":"..."} must keep
        // decoding. Each names its button, so only the tapped one shows the spinner or the error mark.
        var loading: WorkOnButton?
        var failed: WorkOnButton?
        /// Done or Snooze was tapped and is saved on the phone, but the server has not answered yet.
        var queued: Bool?
        var menu: WorkOnMenu?
        /// Epoch seconds: the time picked in the Snooze grid, kept while that snooze is being sent or is queued.
        var until: Double?
    }
}

struct SubwayError: Error, CustomStringConvertible {
    let description: String
    var status: Int? = nil
}

enum SubwayAPI {
    private static func request(_ path: String, query: [URLQueryItem] = [], method: String = "GET", body: Data? = nil) -> URLRequest {
        var comps = URLComponents()
        comps.scheme = "http"
        comps.host = subwayHost
        comps.port = 8302
        comps.path = path
        comps.queryItems = query.isEmpty ? nil : query
        var req = URLRequest(url: comps.url!)
        req.httpMethod = method
        req.httpBody = body
        req.timeoutInterval = 10
        req.setValue("Bearer \(subwayToken)", forHTTPHeaderField: "Authorization")
        return req
    }

    private static func send(_ req: URLRequest) async throws -> Data {
        let (data, resp) = try await URLSession.shared.data(for: req)
        let status = (resp as! HTTPURLResponse).statusCode
        guard status == 200 else {
            throw SubwayError(description: "\(req.url!.path) HTTP \(status): \(String(decoding: data.prefix(200), as: UTF8.self))", status: status)
        }
        return data
    }

    /// `all`: every catchable train and untrimmed alert text (the Subway screen), not the widget's soonest-per-line.
    static func nearby(_ loc: CLLocation, all: Bool = false) async throws -> SubwayState {
        let data = try await send(request("/subway/nearby", query: (all ? [URLQueryItem(name: "all", value: "1")] : []) + [
            URLQueryItem(name: "lat", value: String(loc.coordinate.latitude)),
            URLQueryItem(name: "lon", value: String(loc.coordinate.longitude)),
        ]))
        return try JSONDecoder().decode(SubwayState.self, from: data)
    }

    /// Shows or hides one line at a station. The server persists it and pushes a Live Activity update straight away.
    static func setLine(station: String, line: String, hide: Bool) async throws {
        let body = try JSONSerialization.data(withJSONObject: ["station": station, "line": line, "hidden": hide])
        _ = try await send(request("/subway/filter", method: "PUT", body: body))
    }

    /// The stored destination as the server keeps it (the state only carries name/source).
    struct StoredDestination: Codable, Equatable {
        var lat: Double
        var lon: Double
        var name: String
        var source: String
        var expiresAt: Double
    }
    struct Place: Codable, Hashable {
        var name: String?
        var lat: Double?
        var lon: Double?
    }
    /// A destination search result: a subway station or a Google Places hit (`kind` "station" | "place").
    struct StationHit: Codable, Hashable { var name: String; var lat: Double; var lon: Double; var kind: String; var address: String? }

    static func destination() async throws -> StoredDestination? {
        struct Reply: Decodable { var destination: StoredDestination? }
        let data = try await send(request("/subway/destination"))
        return try JSONDecoder().decode(Reply.self, from: data).destination
    }

    /// Sets the destination (the server pushes a Live Activity update at once). A calendar one never replaces an active
    /// manual/share one, so the reply is whichever destination is now active.
    @discardableResult
    static func setDestination(lat: Double, lon: Double, name: String, source: String, expiresAt: Double? = nil) async throws -> StoredDestination? {
        struct Reply: Decodable { var destination: StoredDestination? }
        var obj: [String: Any] = ["lat": lat, "lon": lon, "name": name, "source": source]
        if let expiresAt { obj["expiresAt"] = expiresAt }
        let data = try await send(request("/subway/destination", method: "PUT", body: JSONSerialization.data(withJSONObject: obj)))
        return try JSONDecoder().decode(Reply.self, from: data).destination
    }

    static func clearDestination() async throws {
        _ = try await send(request("/subway/destination", method: "DELETE"))
    }

    /// A shared Google Maps link/text -> coordinates, or just a name for the app to geocode.
    static func parseShare(text: String) async throws -> Place {
        let body = try JSONSerialization.data(withJSONObject: ["text": text])
        let data = try await send(request("/subway/destination/parse", method: "POST", body: body))
        return try JSONDecoder().decode(Place.self, from: data)
    }

    static func stations(matching q: String, near: CLLocation?) async throws -> [StationHit] {
        var query = [URLQueryItem(name: "q", value: q)]
        if let c = near?.coordinate {
            query += [URLQueryItem(name: "lat", value: String(c.latitude)), URLQueryItem(name: "lon", value: String(c.longitude))]
        }
        let data = try await send(request("/subway/stations", query: query))
        return try JSONDecoder().decode([StationHit].self, from: data)
    }

    /// Tells the server this Live Activity's push token and where he is, which starts the 20s push loop.
    static func register(pushToken: Data, _ loc: CLLocation) async throws {
        let body = try JSONSerialization.data(withJSONObject: [
            "token": pushToken.map { String(format: "%02x", $0) }.joined(),
            "lat": loc.coordinate.latitude,
            "lon": loc.coordinate.longitude,
        ])
        _ = try await send(request("/subway/activity", method: "POST", body: body))
    }
}

extension SubwayAPI {
    /// Tells the server this device's Work On push-to-start token (it rotates; the server keeps the latest).
    static func register(workOnToken: Data) async throws {
        let body = try JSONSerialization.data(withJSONObject: ["token": workOnToken.map { String(format: "%02x", $0) }.joined()])
        _ = try await send(request("/workon/token", method: "POST", body: body))
    }

    /// A fresh Work On line from the server's engine (recorded there as last-shown; no push is sent).
    static func workOnNext() async throws -> String { try await workOnLine("/workon/next") }

    /// POSTs a card action; the reply is the next line.
    static func workOnLine(_ path: String, body: Data? = nil) async throws -> String {
        struct Reply: Decodable { let ok: Bool; let text: String?; let error: String? }
        let reply = try JSONDecoder().decode(Reply.self, from: try await send(request(path, method: "POST", body: body)))
        guard reply.ok, let text = reply.text else { throw SubwayError(description: "\(path): \(reply.error ?? "no text")") }
        return text
    }
}

/// App-process side of the Work On card: reports the push-to-start token and keeps at most one card on screen.
@objc public final class GLWorkOn: NSObject {
    private static var started = false

    // The app's durable outbox (GLDurableOutbox), wired in AppDelegate: this file also compiles into the widget extension,
    // which has no outbox. Button intents always run in the app process.
    /// Writes a POST (path, body) to disk and returns its id; nil if the write failed.
    @objc public static var save: ((String, Data) -> String?)?
    @objc public static var discard: ((String) -> Void)?
    @objc public static var flush: (() -> Void)?

    /// Called from SceneDelegate on every scene connect; the observers start once per process.
    @objc public static func start() {
        guard #available(iOS 17.2, *), !started else { return }
        started = true
        Task {
            for await token in Activity<WorkOnAttributes>.pushToStartTokenUpdates {
                do { try await SubwayAPI.register(workOnToken: token) } catch { print("workon: token register failed: \(error)") }
            }
        }
        Task {
            for await activity in Activity<WorkOnAttributes>.activityUpdates {
                // The loop is serial, so an activity ended here is already gone from `activities` when its own turn comes.
                guard Activity<WorkOnAttributes>.activities.contains(where: { $0.id == activity.id }) else { continue }
                for other in Activity<WorkOnAttributes>.activities where other.id != activity.id {
                    await other.end(nil, dismissalPolicy: .immediate)
                }
            }
        }
    }
}

/// The Snooze grid's arithmetic, the same as todo-sorter's Due sheet: taps stack on the time already picked (now, before
/// the first tap), and a time pulled back to now or earlier is no pick at all.
enum WorkOnSnooze {
    struct Step: Hashable {
        let amount: Int
        let unit: Calendar.Component
        var label: String {
            let sign = amount > 0 ? "+" : "−"
            let suffix = unit == .day ? "d" : "h"
            return sign + String(abs(amount)) + suffix
        }
    }
    private static let later: [Step] = [
        Step(amount: 1, unit: .hour), Step(amount: 3, unit: .hour),
        Step(amount: 1, unit: .day), Step(amount: 3, unit: .day), Step(amount: 7, unit: .day),
    ]
    static let rows: [[Step]] = [later, later.map { Step(amount: -$0.amount, unit: $0.unit) }]

    static func pick(_ picked: Double?, adding step: Step, now: Date, calendar: Calendar = .current) -> Double? {
        let base = max(picked.map(Date.init(timeIntervalSince1970:)) ?? now, now)
        let to = calendar.date(byAdding: step.unit, value: step.amount, to: base)!
        return to > now ? to.timeIntervalSince1970 : nil
    }

    /// "3:42 PM" today, "Tue 3:42 PM" within the week, "Jan 9, 3:42 PM" beyond it.
    static func label(_ until: Double, now: Date, calendar: Calendar = .current) -> String {
        let date = Date(timeIntervalSince1970: until)
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: date)).day!
        let fmt = DateFormatter()
        fmt.locale = Locale(identifier: "en_US_POSIX")
        fmt.calendar = calendar
        fmt.timeZone = calendar.timeZone
        fmt.dateFormat = days == 0 ? "h:mm a" : days < 7 ? "EEE h:mm a" : "MMM d, h:mm a"
        return fmt.string(from: date)
    }
}

/// ✓ and Snooze: saved to disk before the network is tried, because the first request after the phone wakes can find the
/// VPN still down. No answer leaves it saved, and the outbox resends it until the server replies. Only a refusal drops it.
/// `until` is set for a snooze. Returns what the card shows next.
func sendWorkOn(_ button: WorkOnButton, _ text: String, until: Double? = nil, save: () throws -> String, discard: (String) -> Void,
                flush: () -> Void, send: () async throws -> String) async -> WorkOnAttributes.ContentState {
    let id: String
    do { id = try save() } catch {
        print("workon: \(button.rawValue) not saved: \(error)")
        return .init(text: text, failed: button)
    }
    do {
        let next = try await send()
        discard(id)
        return .init(text: next)
    } catch {
        print("workon: \(button.rawValue) failed: \(error)")
        if error is URLError || ((error as? SubwayError)?.status ?? 0) >= 500 {
            flush()
            return .init(text: text, queued: true, until: until)
        }
        discard(id)
        return .init(text: text, failed: button)
    }
}

/// What the card's buttons do. On the main actor and going through `latest`, so quick taps (+1h three times) each build on
/// the one before, not on a state the system has yet to store.
@available(iOS 17.0, *)
@MainActor
enum WorkOnTap {
    private static var latest: (activity: String, state: WorkOnAttributes.ContentState)?
    private static var actionsOpenedAt: Date?

    private static func pickCounts(_ s: WorkOnAttributes.ContentState) -> Bool {
        s.menu != .actions || WorkOnMenu.pickCounts(openedAt: actionsOpenedAt, now: Date())
    }

    /// Changes the card. `tapped` is the line the button was drawn with: on a double tap the card may already show the next
    /// line, and without this check the second tap would act on that one unseen. False when the tap no longer applies.
    @discardableResult
    private static func change(_ tapped: String, _ edit: (inout WorkOnAttributes.ContentState) -> Bool) async throws -> Bool {
        guard let activity = Activity<WorkOnAttributes>.activities.first else { throw SubwayError(description: "no Work On activity") }
        var state = latest?.activity == activity.id ? latest!.state : activity.content.state
        guard state.text == tapped, edit(&state) else { return false }
        latest = (activity.id, state)
        await activity.update(ActivityContent(state: state, staleDate: nil))
        return true
    }

    static func menu(_ text: String, _ menu: WorkOnMenu?) async throws {
        try await change(text) { s in
            guard s.loading == nil, s.queued != true, menu != .snooze || pickCounts(s) else { return false }
            if menu == .actions, s.menu != .actions { actionsOpenedAt = Date() }
            s = .init(text: text, failed: menu == .actions ? s.failed : nil, menu: menu)
            return true
        }
    }

    static func adjust(_ text: String, _ step: WorkOnSnooze.Step) async throws {
        try await change(text) { s in
            guard s.menu == .snooze else { return false }
            s.until = WorkOnSnooze.pick(s.until, adding: step, now: Date())
            return true
        }
    }

    static func next(_ text: String) async throws {
        var before = WorkOnAttributes.ContentState(text: text)
        guard try await change(text, { s in
            guard s.loading == nil, pickCounts(s) else { return false }
            s.menu = nil
            s.failed = nil
            before = s
            s.loading = .next
            return true
        }) else { return }
        var after: WorkOnAttributes.ContentState
        do { after = .init(text: try await SubwayAPI.workOnNext()) } catch {
            print("workon: next failed: \(error)")
            after = before
            after.failed = .next
        }
        try await change(text) { $0 = after; return true }
    }

    static func done(_ text: String) async throws {
        try await commit(.done, text, path: "/workon/done") { _ in ["text": text] }
    }

    static func snooze(_ text: String) async throws {
        try await commit(.snooze, text, path: "/workon/snooze") { until in
            guard let until else { return nil }
            return ["text": text, "until": (until * 1000).rounded()]
        }
    }

    /// `body` gets the picked snooze time and returns nil when there is nothing to send.
    private static func commit(_ button: WorkOnButton, _ text: String, path: String, body: (Double?) -> [String: Any]?) async throws {
        guard let save = GLWorkOn.save, let discard = GLWorkOn.discard, let flush = GLWorkOn.flush else {
            throw SubwayError(description: "Work On outbox not wired")
        }
        var json: [String: Any]?
        var until: Double?
        guard try await change(text, { s in
            guard s.loading == nil, s.queued != true, pickCounts(s) else { return false }
            until = button == .snooze ? s.until : nil
            json = body(until)
            guard json != nil else { return false }
            s = .init(text: text, loading: button, until: until)
            return true
        }) else { return }
        let data = try JSONSerialization.data(withJSONObject: json!)
        let state = await sendWorkOn(button, text, until: until, save: {
            guard let id = save(path, data) else { throw SubwayError(description: "outbox write failed") }
            return id
        }, discard: discard, flush: flush) { try await SubwayAPI.workOnLine(path, body: data) }
        try await change(text) { $0 = state; return true }
    }
}

// The card's buttons. A LiveActivityIntent runs in the APP process (not the widget extension) without opening the app, so it
// authenticates with the host/token baked into this file for the app target.

/// Opens a menu on the card, or closes it (`menu` empty). iOS gives a Live Activity no popup menus, so the card draws them.
@available(iOS 17.0, *)
struct WorkOnMenuIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Work On Menu"

    @Parameter(title: "Line") var text: String
    @Parameter(title: "Menu") var menu: String

    init() {}
    init(text: String, menu: WorkOnMenu?) { self.text = text; self.menu = menu?.rawValue ?? "" }

    func perform() async throws -> some IntentResult {
        try await WorkOnTap.menu(text, WorkOnMenu(rawValue: menu))
        return .result()
    }
}

/// One cell of the Snooze grid.
@available(iOS 17.0, *)
struct WorkOnAdjustIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Change Work On Snooze"

    @Parameter(title: "Line") var text: String
    @Parameter(title: "Amount") var amount: Int
    @Parameter(title: "Days") var days: Bool

    init() {}
    init(text: String, step: WorkOnSnooze.Step) { self.text = text; amount = step.amount; days = step.unit == .day }

    func perform() async throws -> some IntentResult {
        try await WorkOnTap.adjust(text, .init(amount: amount, unit: days ? .day : .hour))
        return .result()
    }
}

/// Hides the line until the picked time; the server then puts it back on a card.
@available(iOS 17.0, *)
struct WorkOnSnoozeIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Snooze Work On"

    @Parameter(title: "Line") var text: String

    init() {}
    init(text: String) { self.text = text }

    func perform() async throws -> some IntentResult {
        try await WorkOnTap.snooze(text)
        return .result()
    }
}

@available(iOS 17.0, *)
struct WorkOnNextIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Next Work On"

    @Parameter(title: "Line") var text: String

    init() {}
    init(text: String) { self.text = text }

    func perform() async throws -> some IntentResult {
        try await WorkOnTap.next(text)
        return .result()
    }
}

/// The shown line is checked off in the Lists app, so it never comes back unless unchecked there.
@available(iOS 17.0, *)
struct WorkOnDoneIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Complete Work On"

    @Parameter(title: "Line") var text: String

    init() {}
    init(text: String) { self.text = text }

    func perform() async throws -> some IntentResult {
        try await WorkOnTap.done(text)
        return .result()
    }
}

/// One location fix via requestLocation(). Works in the app and, with NSWidgetWantsLocation in its Info.plist, in the
/// widget extension (which borrows the app's authorization). Must be created on the main actor: CLLocationManager
/// delivers delegate callbacks on the run loop of the thread that created it.
@MainActor
final class OneShotLocation: NSObject, CLLocationManagerDelegate {
    private let manager = CLLocationManager()
    private var continuation: CheckedContinuation<CLLocation, Error>?

    static func current() async throws -> CLLocation {
        try await OneShotLocation().fetch()
    }

    private func fetch() async throws -> CLLocation {
        try await withCheckedThrowingContinuation { cont in
            continuation = cont
            manager.delegate = self
            manager.requestLocation()
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        Task { @MainActor in
            self.continuation?.resume(returning: locations.last!)
            self.continuation = nil
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        Task { @MainActor in
            self.continuation?.resume(throwing: error)
            self.continuation = nil
        }
    }
}

/// Ends any running subway activity and requests a fresh one, so a second tap never stacks two on the lock screen.
/// Shared by the widget button's intent and the UI-test hook below.
@available(iOS 17.0, *)
enum SubwayActivity {
    static func start(state: SubwayState, pushType: PushType? = .token) async throws -> Activity<SubwayAttributes> {
        for old in Activity<SubwayAttributes>.activities {
            await old.end(nil, dismissalPolicy: .immediate)
        }
        return try Activity.request(
            attributes: SubwayAttributes(),
            // The server pushes every 20 s, so two minutes without one means the pushes stopped: iOS then flags the
            // activity stale and the UI shows the age instead of passing old rows off as current.
            content: .init(state: state, staleDate: SubwayActivity.staleDate(for: state)),
            pushType: pushType
        )
    }

    static let staleAfterSec: Double = SubwayState.staleAfterSec
    static let endStaleAfterSec: Double = 600

    static func staleDate(for state: SubwayState) -> Date { Date(timeIntervalSince1970: state.ts + staleAfterSec) }

    /// A stale activity this old is dead weight on the lock screen; ended the next time the app runs.
    static func shouldEnd(stateTs: Double, now: Double) -> Bool { now - stateTs > endStaleAfterSec }

    /// Re-registers every push token the activity ever gets (ActivityKit rotates them), not just the first: the server
    /// only pushes to tokens it knows.
    static func keepRegistered(_ activity: Activity<SubwayAttributes>, _ loc: CLLocation) -> Task<Void, Never> {
        Task {
            for await token in activity.pushTokenUpdates {
                try? await SubwayAPI.register(pushToken: token, loc)
            }
        }
    }

    /// Location, a small (non-`all`) state, the activity and its push-token registration: the one start sequence behind the
    /// widget button and the Subway screen's toggle. Throws when Live Activities are switched off.
    static func startTracking() async throws {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { throw SubwayError(description: "Live Activities are off") }
        let loc = try await OneShotLocation.current()
        let state = try await SubwayAPI.nearby(loc)
        let activity = try await start(state: state)
        // The first token arrives within a second or two; the server needs it before it can push anything.
        var first = activity.pushTokenUpdates.makeAsyncIterator()
        if let token = await first.next() { try await SubwayAPI.register(pushToken: token, loc) }
        _ = keepRegistered(activity, loc)   // later token rotations, as long as this process lives
    }

    static func endAll() async {
        for activity in Activity<SubwayAttributes>.activities { await activity.end(nil, dismissalPolicy: .immediate) }
    }

    /// Runs when the Subway screen opens: ends activities whose data is over 10 min old and re-registers the others
    /// (which also re-teaches a restarted server about them).
    static func reconcile(_ loc: CLLocation, now: Double = Date().timeIntervalSince1970) async {
        for activity in Activity<SubwayAttributes>.activities {
            if shouldEnd(stateTs: activity.content.state.ts, now: now) {
                await activity.end(nil, dismissalPolicy: .immediate)
            } else {
                _ = keepRegistered(activity, loc)
            }
        }
    }
}

extension SubwayState {
    /// Data older than this is stale: the Live Activity flags it, and the Subway screen dims its rows.
    static let staleAfterSec: Double = 120
    func isStale(now: Double) -> Bool { now - ts > Self.staleAfterSec }

    /// "updated 9:41", shown in place of the walk time once the data is stale.
    func updatedLabel(timeZone: TimeZone = .current) -> String { "updated \(subwayClock(ts, timeZone))" }
}

/// A Live Activity chip tap: hides or shows one line. A LiveActivityIntent runs in the app process without opening the
/// app; the refreshed state arrives as the server's immediate push, so perform() only has to reach the server.
@available(iOS 17.0, *)
struct ToggleSubwayLineIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Show or hide a subway line"
    @Parameter(title: "Station") var station: String
    @Parameter(title: "Line") var line: String
    @Parameter(title: "Hide") var hide: Bool

    init() {}
    init(station: String, line: String, hide: Bool) {
        self.station = station
        self.line = line
        self.hide = hide
    }

    func perform() async throws -> some IntentResult {
        try await SubwayAPI.setLine(station: station, line: line, hide: hide)
        return .result()
    }
}

/// The widget button: starts the Live Activity without opening the app.
@available(iOS 26.0, *)
struct StartSubwayActivityIntent: LiveActivityStartingIntent {
    static let title: LocalizedStringResource = "Track subway times"

    func perform() async throws -> some IntentResult {
        try await SubwayActivity.startTracking()
        return .result()
    }
}

/// CI hook (UITests/SubwayLiveActivityUITest.swift): starts the Live Activity from a saved server response instead of
/// location + HTTP, logs every state the activity ends up in to UITEST_SUBWAY_OUT/activity.log, and also applies a
/// saved APNs payload dropped at UITEST_SUBWAY_PAYLOAD, decoding `aps.content-state` strictly into SubwayState (the
/// same decode ActivityKit does), so a server/Swift key mismatch shows up as DECODE-FAIL.
@objc public final class GLSubwayUITestHook: NSObject {
    private static var started = false

    private struct Envelope: Decodable {
        struct APS: Decodable {
            let state: SubwayState
            enum CodingKeys: String, CodingKey { case state = "content-state" }
        }
        let aps: APS
    }

    @objc public static func startIfRequested() {
        let env = ProcessInfo.processInfo.environment
        guard !started, let statePath = env["UITEST_SUBWAY_STATE"], let out = env["UITEST_SUBWAY_OUT"],
              let payloadPath = env["UITEST_SUBWAY_PAYLOAD"] else { return }
        started = true
        guard #available(iOS 17.0, *) else { return }
        Task { @MainActor in
            do {
                try await run(statePath: statePath, out: out, payloadPath: payloadPath)
            } catch {
                log(out, "ERROR \(error)")
            }
        }
    }

    private static func log(_ out: String, _ line: String) {
        let url = URL(fileURLWithPath: out).appendingPathComponent("activity.log")
        let data = Data((line + "\n").utf8)
        if let h = try? FileHandle(forWritingTo: url) {
            h.seekToEndOfFile()
            h.write(data)
            h.closeFile()
        } else {
            try? data.write(to: url)
        }
    }

    private static func summary(_ s: SubwayState) -> String {
        "rows=" + s.rows.map { "\($0.line):\($0.mins)" }.joined(separator: ",")
    }

    @available(iOS 17.0, *)
    @MainActor
    private static func run(statePath: String, out: String, payloadPath: String) async throws {
        // The saved response is old by the time CI runs; shift its absolute times so the board shows live-looking rows.
        let state = try JSONDecoder().decode(SubwayState.self, from: Data(contentsOf: URL(fileURLWithPath: statePath))).rebased(to: Date().timeIntervalSince1970)
        log(out, "enabled=\(ActivityAuthorizationInfo().areActivitiesEnabled)")
        // No push type: `.token` needs the aps-environment entitlement, which the unsigned simulator build lacks.
        let activity = try await SubwayActivity.start(state: state, pushType: nil)
        log(out, "started \(summary(state))")
        Task {
            for await content in activity.contentUpdates { log(out, "update \(summary(content.state))") }
        }
        var applied: Date?
        while true {
            try await Task.sleep(nanoseconds: 1_000_000_000)
            guard let mtime = (try? FileManager.default.attributesOfItem(atPath: payloadPath))?[.modificationDate] as? Date,
                  mtime != applied else { continue }
            applied = mtime
            do {
                let env = try JSONDecoder().decode(Envelope.self, from: Data(contentsOf: URL(fileURLWithPath: payloadPath)))
                log(out, "payload-decoded \(summary(env.aps.state))")
                await activity.update(.init(state: env.aps.state.rebased(to: Date().timeIntervalSince1970), staleDate: nil))
            } catch {
                log(out, "DECODE-FAIL \(error)")
            }
        }
    }
}

extension SubwayState.Row {
    /// Minutes as shown: a schedule guess (no vehicle position yet) gets a "~".
    var minsLabel: String { sched ? "~\(mins)" : "\(mins)" }
}

/// How urgent leaving for a train is. Drives the colour of the leave-by text, the ring and the row tint.
enum SubwayUrgency: Equatable {
    case now    // leave-by is now or past: red
    case soon   // within 2 min: orange
    case ok     // more than 2 min to spare: green
}

/// Everything the redesigned rows show, computed from absolute times so it stays right between server pushes.
struct SubwayTiming: Equatable {
    let minsToTrain: Int       // number inside the ring: whole minutes until the train arrives
    let leaveInSec: Double     // seconds until you must leave (negative = already late)
    let fraction: Double       // ring fill: share of the walk time still available, 0 (leave now) ... 1 (>= walk to spare)
    let urgency: SubwayUrgency
    var leaveNow: Bool { leaveInSec <= 0 }
    /// Past leave-by by more than the grace: walking won't make it.
    var missed: Bool { leaveInSec < -Self.lateGraceSec }

    static let soonThresholdSec: Double = 120
    /// Server verdict() treats up to 60 s late as "run"; later than that is a miss and the row is dropped.
    static let lateGraceSec: Double = 60

    init(arrive: Double, walkSec: Double, now: Double) {
        minsToTrain = max(0, Int(((arrive - now) / 60).rounded(.down)))
        leaveInSec = arrive - walkSec - now
        fraction = walkSec > 0 ? min(max(leaveInSec / walkSec, 0), 1) : (leaveInSec > 0 ? 1 : 0)
        urgency = leaveInSec <= 0 ? .now : (leaveInSec <= Self.soonThresholdSec ? .soon : .ok)
    }
}

extension SubwayState.Row {
    func timing(walkSec: Double, now: Double) -> SubwayTiming {
        SubwayTiming(arrive: arrive, walkSec: walkSec, now: now)
    }
    /// Departure time as a clock string ("4:46", no am/pm like the design).
    func clock(timeZone: TimeZone = .current) -> String { subwayClock(arrive, timeZone) }
    /// Leave-by clock string, "Now" once it is due, and the past leave-by again once walking can't make it.
    func leaveLabel(walkSec: Double, now: Double, timeZone: TimeZone = .current) -> String {
        let t = timing(walkSec: walkSec, now: now)
        return t.leaveNow && !t.missed ? "Now" : subwayClock(arrive - walkSec, timeZone)
    }
}

func subwayClock(_ epoch: Double, _ timeZone: TimeZone = .current) -> String {
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.timeZone = timeZone
    f.dateFormat = "h:mm"
    return f.string(from: Date(timeIntervalSince1970: epoch))
}

/// Short destination for the small widget: the part before the first "-" (terminal complex suffix), abbreviated
/// ("Jamaica Center-Parsons/Archer" -> "Jamaica Ctr").
func subwayShortDest(_ dest: String) -> String {
    var d = String(dest.split(separator: "-", maxSplits: 1).first ?? Substring(dest))
    for (long, short) in [("Center", "Ctr"), ("Village", "Vlg"), ("Street", "St"), ("Avenue", "Av"), ("Boulevard", "Blvd")] {
        d = d.replacingOccurrences(of: long, with: short)
    }
    return d
}

/// How a line's alert is drawn: red for severe, orange for other problems, grey once it has ended.
enum SubwayAlertTone: Equatable { case severe, warning, ended }

extension SubwayState.Alert {
    var tone: SubwayAlertTone { !active ? .ended : (severe || kind == "suspended" ? .severe : .warning) }

    var kindLabel: String {
        switch kind {
        case "delays": return "Delays"
        case "suspended": return "Suspended"
        case "reroute": return "Rerouted"
        case "skipped": return "Stops skipped"
        default: return kind.capitalized
        }
    }

    /// "12 min ago", "now" under a minute, "1 hr ago" from 60 min.
    static func relative(_ seconds: Double) -> String {
        let m = Int((max(seconds, 0) / 60).rounded(.down))
        if m < 1 { return "now" }
        if m < 60 { return "\(m) min ago" }
        return "\(m / 60) hr ago"
    }

    /// Footer text after the line letter: "Delays · 12 min ago", or "Delays ended 8 min ago" once over.
    func footer(now: Double) -> String {
        if active { return "\(kindLabel) · \(Self.relative(now - since))" }
        return "\(kindLabel) ended \(Self.relative(now - (ended ?? since)))"
    }

    /// Worse sorts first: severe, then active, then newest.
    func worse(than o: SubwayState.Alert) -> Bool {
        let a = (tone == .severe ? 1 : 0, active ? 1 : 0, since), b = (o.tone == .severe ? 1 : 0, o.active ? 1 : 0, o.since)
        return a > b
    }
}

extension SubwayState {
    /// The alert for `line`, if any.
    func alert(for line: String) -> Alert? { alerts.first { $0.line == line } }

    /// The worst alert among `lines` (the ones on show).
    func worstAlert(among lines: [String]) -> Alert? {
        alerts.filter { lines.contains($0.line) }.reduce(nil) { best, a in
            guard let b = best else { return a }
            return a.worse(than: b) ? a : b
        }
    }

    /// Same state with every absolute time shifted so `ts` becomes `now` (CI replays saved server responses).
    func rebased(to now: Double) -> SubwayState {
        var s = self
        let d = now - ts
        s.ts = now
        s.rows = rows.map { var r = $0; r.arrive += d; return r }
        return s
    }

    /// Rows still catchable at `now`: soonest per line+destination, minus trains you can no longer reach (more than
    /// the server's 60 s of grace past leave-by), soonest leave-by first.
    func catchable(now: Double) -> [Row] {
        var seen = Set<String>()
        return rows
            .filter { $0.arrive - walkSec - now >= -SubwayTiming.lateGraceSec }
            .sorted { $0.arrive < $1.arrive }
            .filter { seen.insert($0.line + $0.dest).inserted }
    }

    /// Every train not yet departed at `now` (no per-line dedupe), soonest first: the Subway screen's list, fed by
    /// /subway/nearby?all=1. Trains the walk can't make stay listed (a bike can); the row dims them.
    func allUpcoming(now: Double) -> [Row] {
        rows.filter { $0.arrive >= now }.sorted { $0.arrive < $1.arrive }
    }

    /// Soonest train per line+destination (the server sends the next two of each), so one busy line cannot crowd
    /// the others out of a small UI.
    var topPerLine: [Row] {
        var seen = Set<String>()
        return rows.filter { seen.insert($0.line + $0.dest).inserted }
    }
}
