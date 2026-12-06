// App Intents behind the Tasks widget: which list it shows, and the check button on each row.
import AppIntents
import WidgetKit
import Foundation

struct TaskListEntity: AppEntity {
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "List"
    static var defaultQuery = TaskListQuery()
    let id: String
    let title: String
    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(title)") }
}

struct TaskListQuery: EntityQuery {
    // The lists in the last snapshot the app wrote, in the page's order. An unreadable snapshot
    // throws, which the widget picker shows, instead of an empty list.
    private func all() throws -> [TaskListEntity] {
        guard let snapshot = try TasksWidgetModel.loadSnapshot() else { return [] }
        return snapshot.lists.sorted { $0.position < $1.position }.map { TaskListEntity(id: $0.id, title: $0.title) }
    }
    func entities(for identifiers: [String]) async throws -> [TaskListEntity] {
        try all().filter { identifiers.contains($0.id) }
    }
    func suggestedEntities() async throws -> [TaskListEntity] { try all() }
    func defaultResult() async -> TaskListEntity? { try? all().first }
}

struct SelectTaskListIntent: WidgetConfigurationIntent {
    static var title: LocalizedStringResource = "List"
    static var description = IntentDescription("The list to show.")
    @Parameter(title: "List") var list: TaskListEntity?
}

/// The check button on a row. Records the completion in the shared keychain (the durable queue the
/// app drains), tries to send it to the server right away, and returns; WidgetKit reloads the
/// timeline after an intent runs, which hides the task via the queue. Runs in the widget process, so
/// there is no app to open and no JavaScript.
struct CompleteTaskIntent: AppIntent {
    static var title: LocalizedStringResource = "Complete task"
    // Without this the system would launch the app to run the intent; false keeps it in the extension.
    static var openAppWhenRun: Bool = false

    @Parameter(title: "Task") var taskId: String

    init() {}
    init(taskId: String) { self.taskId = taskId }

    func perform() async throws -> some IntentResult {
        var ops = try TasksWidgetModel.loadWidgetOps()
        // Wire shape of the server's `task.complete` op (server README): opId makes it idempotent forever.
        var op = WidgetOp(opId: UUID().uuidString, ts: (Date().timeIntervalSince1970 * 1000).rounded(),
                          type: "task.complete", id: taskId, sent: false)
        ops.append(op)
        try TasksWidgetModel.saveWidgetOps(ops) // durable first: a failed send below loses nothing
        if try await send(op) {
            op.sent = true
            // Re-read: another intent may have appended since.
            var latest = try TasksWidgetModel.loadWidgetOps()
            if let i = latest.firstIndex(where: { $0.opId == op.opId }) { latest[i].sent = true }
            try TasksWidgetModel.saveWidgetOps(latest)
        }
        return .result()
    }

    /// One send attempt. false (op stays unsent; the app's outbox sends it later) for no config yet,
    /// no network, or a 5xx/429. A 4xx is a real error and throws.
    private func send(_ op: WidgetOp) async throws -> Bool {
        guard let config = try TasksWidgetModel.loadConfig(), let url = URL(string: config.baseUrl + "/api/sync") else { return false }
        var request = URLRequest(url: url, timeoutInterval: 8)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(config.token)", forHTTPHeaderField: "Authorization")
        // `since` past every row: the response carries no rows, only the op results.
        let body: [String: Any] = ["since": 9007199254740991,
                                   "ops": [["opId": op.opId, "ts": op.ts, "type": op.type, "id": op.id]]]
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        let response: URLResponse
        do {
            (_, response) = try await URLSession.shared.data(for: request)
        } catch let error as URLError where [.notConnectedToInternet, .timedOut, .cannotConnectToHost, .networkConnectionLost, .cannotFindHost].contains(error.code) {
            return false
        }
        let status = (response as! HTTPURLResponse).statusCode
        if (200..<300).contains(status) { return true }
        if status >= 500 || status == 429 { return false }
        throw TasksKeychainError(description: "sync refused with HTTP \(status)")
    }
}
