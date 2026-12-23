// Lock Screen accessory widgets (the widget-stack area below the clock — a
// different WidgetKit surface from the Control Center Controls in
// JournalControlBundle.swift/JournalControl). Let you start a voice or text
// journal entry without opening the app, via the same in-process
// URL-opening mechanism the Controls use (see
// JournalIntent.swift). Both intents are compiled into this extension
// target already, so no new target or pbxproj change is needed — these
// Widgets are simply added alongside the existing ControlWidgets in the same
// WidgetBundle (see @main JournalControlBundle below).
//
// Split into two .accessoryCircular widgets (Voice, Text) instead of one
// .accessoryRectangular row: on the Lock Screen, iOS renders ALL accessory
// widgets in a forced "vibrant" mode (monochrome, no custom background/
// blur/color — this is a hard platform restriction, not something this file
// can override). AccessoryWidgetBackground() is the one system-provided
// escape hatch: a filled circular backing shape designed for accessoryCircular
// /accessoryInline that reads with more visual weight than a bare icon, even
// under vibrant rendering. Two circular widgets also let iOS lay them out
// side by side in the widget-stack slot, similar to the corner Controls'
// two-button look.

import AppIntents
import SwiftUI
import WidgetKit

struct JournalEntry: TimelineEntry {
    let date: Date
}

struct JournalTimelineProvider: TimelineProvider {
    func placeholder(in context: Context) -> JournalEntry {
        JournalEntry(date: Date())
    }

    func getSnapshot(in context: Context, completion: @escaping (JournalEntry) -> Void) {
        completion(JournalEntry(date: Date()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<JournalEntry>) -> Void) {
        // Nothing to fetch yet — static content, never refreshes. Once a
        // backend endpoint exists to serve the day's journal prompts, this
        // can poll and refresh on a schedule instead of .never.
        completion(Timeline(entries: [JournalEntry(date: Date())], policy: .never))
    }
}

struct JournalVoiceCircularView: View {
    var entry: JournalEntry

    var body: some View {
        // widgetURL, not Button(intent:) — the whole-widget tap opens the
        // URL through the OS's standard widget deep-link path, which
        // supports custom schemes and never involves AppIntents. This is
        // the mechanism most likely to just work; the Controls (which can't
        // use widgetURL) are where the intent experiments live.
        ZStack {
            AccessoryWidgetBackground()
            Image(systemName: "mic.fill")
                .font(.title2)
        }
        .widgetURL(JournalDeepLink.voice)
        .widgetAccentable()
    }
}

struct AddTodoCircularView: View {
    var entry: JournalEntry

    var body: some View {
        ZStack {
            AccessoryWidgetBackground()
            Image(systemName: "plus")
                .font(.title2)
        }
        .widgetURL(TodoDeepLink.add)
        .widgetAccentable()
    }
}

struct NewSessionCircularView: View {
    var entry: JournalEntry

    var body: some View {
        ZStack {
            AccessoryWidgetBackground()
            Image(systemName: "terminal")
                .font(.title2)
        }
        .widgetURL(SessionDeepLink.text)
        .widgetAccentable()
    }
}

struct JournalVoiceLockScreenWidget: Widget {
    let kind: String = "com.oliverullman.assistantlocation.journalvoicecircle"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: JournalTimelineProvider()) { entry in
            JournalVoiceCircularView(entry: entry)
        }
        .configurationDisplayName("Voice Journal")
        .description("Start a voice journal entry from the Lock Screen.")
        .supportedFamilies([.accessoryCircular])
    }
}

struct AddTodoLockScreenWidget: Widget {
    let kind: String = "com.oliverullman.assistantlocation.addtodocircle"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: JournalTimelineProvider()) { entry in
            AddTodoCircularView(entry: entry)
        }
        .configurationDisplayName("Add Todo")
        .description("Add a todo from the Lock Screen.")
        .supportedFamilies([.accessoryCircular])
    }
}

struct NewSessionLockScreenWidget: Widget {
    let kind: String = "com.oliverullman.assistantlocation.newsessioncircle"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: JournalTimelineProvider()) { entry in
            NewSessionCircularView(entry: entry)
        }
        .configurationDisplayName("New Session")
        .description("Start a new Claude Code session from the Lock Screen.")
        .supportedFamilies([.accessoryCircular])
    }
}

// "Work On": today's item from the Growth "Things To Work On" list, as the single text line above the clock
// (.accessoryInline). The server (growth/server.mjs GET /wallpaper.json) picks one item per day, the same picker
// as the lock-screen wallpaper. The timeline holds one entry per day switching at midnight New York time, and the
// last good response is kept in the extension's UserDefaults so the line survives being offline.

// Rewritten by ota.yml's bake step (sed on the exact text); same host the Subway client uses, Growth is on port 8312.
private let workOnHost = "NO_HOST_BAKED_IN"

struct WorkOnPick: Codable {
    let date: String   // YYYY-MM-DD, New York
    let text: String
}

struct WorkOnEntry: TimelineEntry {
    let date: Date
    let text: String
}

struct WorkOnProvider: TimelineProvider {
    private static let cacheKey = "workon.picks"
    private static let placeholderText = "Work On"
    private static let newYork = TimeZone(identifier: "America/New_York")!

    func placeholder(in context: Context) -> WorkOnEntry {
        WorkOnEntry(date: Date(), text: Self.placeholderText)
    }

    func getSnapshot(in context: Context, completion: @escaping (WorkOnEntry) -> Void) {
        completion(WorkOnEntry(date: Date(), text: Self.entries(from: UserDefaults.standard.data(forKey: Self.cacheKey), now: Date()).first!.text))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<WorkOnEntry>) -> Void) {
        Task {
            let now = Date()
            var data = UserDefaults.standard.data(forKey: Self.cacheKey)
            if let fresh = try? await Self.fetch() {
                UserDefaults.standard.set(fresh, forKey: Self.cacheKey)
                data = fresh
            }
            completion(Timeline(entries: Self.entries(from: data, now: now), policy: .after(now.addingTimeInterval(3 * 3600))))
        }
    }

    private static func fetch() async throws -> Data {
        var comps = URLComponents()
        comps.scheme = "http"
        comps.host = workOnHost
        comps.port = 8312
        comps.path = "/wallpaper.json"
        comps.queryItems = [URLQueryItem(name: "exclude", value: "esme")]
        var req = URLRequest(url: comps.url!)
        req.timeoutInterval = 10
        let (data, resp) = try await URLSession.shared.data(for: req)
        guard (resp as! HTTPURLResponse).statusCode == 200 else { throw URLError(.badServerResponse) }
        _ = try JSONDecoder().decode([WorkOnPick].self, from: data)
        return data
    }

    /// One entry per remaining day in the response; the placeholder alone when there is nothing usable.
    private static func entries(from data: Data?, now: Date) -> [WorkOnEntry] {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = newYork
        let fmt = DateFormatter()
        fmt.locale = Locale(identifier: "en_US_POSIX")
        fmt.timeZone = newYork
        fmt.dateFormat = "yyyy-MM-dd"
        let picks = data.flatMap { try? JSONDecoder().decode([WorkOnPick].self, from: $0) } ?? []
        let entries = picks.compactMap { pick -> WorkOnEntry? in
            guard let start = fmt.date(from: pick.date), let end = cal.date(byAdding: .day, value: 1, to: start), end > now else { return nil }
            return WorkOnEntry(date: start, text: pick.text)
        }
        return entries.isEmpty ? [WorkOnEntry(date: now, text: placeholderText)] : entries
    }
}

struct WorkOnInlineView: View {
    var entry: WorkOnEntry

    var body: some View {
        Text(entry.text)
    }
}

struct WorkOnLockScreenWidget: Widget {
    let kind: String = "com.oliverullman.assistantlocation.workoninline"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: WorkOnProvider()) { entry in
            WorkOnInlineView(entry: entry)
        }
        .configurationDisplayName("Work On")
        .description("Today's item from Things To Work On.")
        .supportedFamilies([.accessoryInline])
    }
}
