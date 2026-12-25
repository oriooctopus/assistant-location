// Home Screen widget for the Tasks app: the open tasks of one list. Tap a row to open that task in the
// app, tap its circle to complete it (CompleteTaskIntent, no app launch). It reads the snapshot the app
// writes to a shared keychain item (see TasksCloneApp/TasksCloneStateStore.m); the app calls
// WidgetCenter.reloadAllTimelines after every save and WidgetKit reloads after each intent, so the
// timeline is a single entry with policy .never and no polling.
import WidgetKit
import SwiftUI
import AppIntents

struct TasksEntry: TimelineEntry {
    enum Content {
        /// No keychain item yet (the app never saved): just the app name.
        case noState
        case list(TasksRows)
        /// The item could not be read or decoded; shown instead of a blank tile.
        case failed(String)
    }
    let date: Date
    let content: Content
}

struct TasksTimelineProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> TasksEntry {
        TasksEntry(date: Date(), content: .list(TasksRows(listId: nil, listTitle: "My Tasks", openCount: 3, tasks: [
            .init(id: "1", listId: "l", title: "Task", dueDate: nil, starred: false, position: 1),
            .init(id: "2", listId: "l", title: "Task", dueDate: nil, starred: false, position: 2),
            .init(id: "3", listId: "l", title: "Task", dueDate: nil, starred: false, position: 3)])))
    }

    func snapshot(for configuration: SelectTaskListIntent, in context: Context) async -> TasksEntry {
        load(configuration)
    }

    func timeline(for configuration: SelectTaskListIntent, in context: Context) async -> Timeline<TasksEntry> {
        Timeline(entries: [load(configuration)], policy: .never)
    }

    // The ONE place a read failure is turned into a value; everything else treats "could not read" as an
    // ordinary TasksEntry.Content.failed, never as control flow.
    private func load(_ configuration: SelectTaskListIntent) -> TasksEntry {
        let now = Date()
        do {
            guard let snapshot = try TasksWidgetModel.loadSnapshot() else { return TasksEntry(date: now, content: .noState) }
            // Tasks completed from the widget stay hidden until the app's snapshot drops them.
            let hidden = Set(try TasksWidgetModel.loadWidgetOps().map { $0.id })
            return TasksEntry(date: now, content: .list(
                TasksWidgetModel.rows(from: snapshot, wanted: configuration.list?.id, completedFromWidget: hidden)))
        } catch {
            return TasksEntry(date: now, content: .failed("\(error)"))
        }
    }
}

struct TasksWidgetView: View {
    var entry: TasksEntry
    @Environment(\.widgetFamily) private var family

    // Row metrics are fixed (not Dynamic Type scaled) so the "how many rows fit" arithmetic below holds.
    // Sizes are estimated (never measured on a device) so that a medium widget, about 125pt inside its margins,
    // draws 4 rows plus the "+N" line: 22 + 4 * 21 + 13 = 119.
    private let rowHeight: CGFloat = 21
    private let headerHeight: CGFloat = 22
    private let moreHeight: CGFloat = 13

    var body: some View {
        content
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .containerBackground(.background, for: .widget)
    }

    @ViewBuilder private var content: some View {
        switch entry.content {
        case .noState:
            Text("Tasks").font(.system(size: 15, weight: .semibold)).widgetURL(URL(string: "tasksclone://"))
        case .failed(let message):
            Text(message).font(.caption2).foregroundStyle(.red).lineLimit(6)
        case .list(let rows):
            listBody(rows)
        }
    }

    private func taskURL(_ id: String) -> URL? {
        guard let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) else { return nil }
        return URL(string: "tasksclone://task/\(encoded)")
    }

    private func listURL(_ id: String?) -> URL? {
        guard let id, let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) else { return URL(string: "tasksclone://") }
        return URL(string: "tasksclone://list/\(encoded)")
    }

    private func dueText(_ iso: String) -> String? {
        let parser = DateFormatter()
        parser.dateFormat = "yyyy-MM-dd"
        parser.locale = Locale(identifier: "en_US_POSIX")
        guard let date = parser.date(from: iso) else { return nil }
        let out = DateFormatter()
        out.setLocalizedDateFormatFromTemplate("EEEMMMd")
        return out.string(from: date)
    }

    private func listBody(_ rows: TasksRows) -> some View {
        GeometryReader { geo in
            // Rows that fit under the header. When the list is longer, room is kept for the short "+N"
            // line, so N counts every row not drawn.
            let overflow = rows.tasks.count > Int((geo.size.height - headerHeight) / rowHeight)
            let shown = overflow ? max(0, Int((geo.size.height - headerHeight - moreHeight) / rowHeight)) : rows.tasks.count
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .firstTextBaseline) {
                    Text(rows.listTitle ?? "Tasks").font(.system(size: 15, weight: .semibold)).lineLimit(1)
                    Spacer(minLength: 4)
                    Text("\(rows.openCount)").font(.system(size: 15, weight: .semibold)).foregroundStyle(.secondary)
                }
                .frame(height: headerHeight, alignment: .top)
                ForEach(Array(rows.tasks.prefix(shown)), id: \.id) { task in
                    HStack(spacing: 8) {
                        Button(intent: CompleteTaskIntent(taskId: task.id)) {
                            Image(systemName: "circle").font(.system(size: 16)).foregroundStyle(.secondary)
                        }
                        .buttonStyle(.plain)
                        // The row opens the task (Link; a small widget only supports widgetURL, below).
                        if family == .systemSmall {
                            rowText(task)
                        } else if let url = taskURL(task.id) {
                            Link(destination: url) { rowText(task) }
                        } else {
                            rowText(task)
                        }
                    }
                    .frame(height: rowHeight, alignment: .leading)
                }
                if overflow {
                    Text("+\(rows.tasks.count - shown)").font(.system(size: 12)).foregroundStyle(.secondary)
                        .frame(height: moreHeight, alignment: .leading)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
        .widgetURL(family == .systemSmall ? listURL(rows.listId) : nil)
    }

    private func rowText(_ task: TasksSnapshot.Task) -> some View {
        HStack(spacing: 6) {
            Text(task.title.isEmpty ? " " : task.title).font(.system(size: 13)).lineLimit(1)
            Spacer(minLength: 0)
            if let due = task.dueDate.flatMap(dueText) {
                Text(due).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct TasksCloneWidget: Widget {
    let kind: String = "com.oliverullman.tasksclone.taskswidget"

    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: kind, intent: SelectTaskListIntent.self, provider: TasksTimelineProvider()) { entry in
            TasksWidgetView(entry: entry)
        }
        .configurationDisplayName("Tasks")
        .description("The open tasks of one list.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}
