// Keychain access, snapshot decoding and row selection for the Tasks widget. No SwiftUI here.
// The page (TasksCloneApp/web) owns the data; the app copies the open tasks into shared keychain items
// (TasksCloneApp/TasksCloneStateStore.m) and this file reads them:
//   "snapshot"  {lists: [{id,title,position}], tasks: [{id,listId,title,dueDate,starred,position}]}
//   "config"    {baseUrl, token}, so a check-off from the widget can reach the server by itself
//   "widgetops" [{opId, ts, type, id, sent}], edits made from the widget (written here, drained by the app)
// Decoding throws on a wrong type, and the widget shows that error rather than guessing.
import Foundation
import Security

// Must equal the constants in TasksCloneStateStore.m and the keychain-access-groups entry in both
// .entitlements files (TasksCloneConfigTests pins this). Team-ID-prefixed because SecItem needs the
// resolved value at runtime, not the $(AppIdentifierPrefix) macro.
let tasksKeychainService = "com.oliverullman.tasksclone"
let tasksKeychainAccessGroup = "J66WVM2DTX.com.oliverullman.tasksclone"
enum TasksAccount {
    static let snapshot = "snapshot"
    static let config = "config"
    static let widgetOps = "widgetops"
}

struct TasksKeychainError: Error, CustomStringConvertible {
    let description: String
}

enum TasksKeychain {
    private static func query(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: tasksKeychainService,
         kSecAttrAccount as String: account,
         kSecAttrAccessGroup as String: tasksKeychainAccessGroup]
    }

    /// The item's bytes; nil when it does not exist yet (the normal fresh-install state).
    static func read(_ account: String) throws -> Data? {
        var q = query(account)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        // errSecMissingEntitlement: the keychain-access-groups entitlement is not applied in this process
        // (unsigned build or a provisioning mismatch): the store is unreachable, not empty.
        guard status == errSecSuccess, let data = result as? Data else {
            throw TasksKeychainError(description: "keychain read of \(account) failed (OSStatus \(status))")
        }
        return data
    }

    static func write(_ account: String, _ data: Data) throws {
        var status = SecItemUpdate(query(account) as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if status == errSecItemNotFound {
            var insert = query(account)
            insert[kSecValueData as String] = data
            // AfterFirstUnlock: the widget must read this while the phone is locked.
            insert[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
            status = SecItemAdd(insert as CFDictionary, nil)
        }
        guard status == errSecSuccess else {
            throw TasksKeychainError(description: "keychain write of \(account) failed (OSStatus \(status))")
        }
    }
}

struct TasksSnapshot: Decodable {
    struct ListInfo: Decodable {
        let id: String
        let title: String
        let position: Double
    }
    struct Task: Decodable {
        let id: String
        let listId: String
        let title: String
        /// "YYYY-MM-DD" or nil
        let dueDate: String?
        let starred: Bool
        let position: Double
    }
    let lists: [ListInfo]
    let tasks: [Task]
}

/// One edit made from the widget; the app sends it to the server (TasksCloneStateStore.m).
struct WidgetOp: Codable {
    let opId: String
    let ts: Double
    let type: String
    let id: String
    var sent: Bool
}

struct TasksConfig: Decodable {
    let baseUrl: String
    let token: String
}

struct TasksRows {
    let listId: String?
    let listTitle: String?
    let openCount: Int
    let tasks: [TasksSnapshot.Task]
}

enum TasksWidgetModel {
    static func loadSnapshot() throws -> TasksSnapshot? {
        guard let data = try TasksKeychain.read(TasksAccount.snapshot) else { return nil }
        return try JSONDecoder().decode(TasksSnapshot.self, from: data)
    }

    static func loadWidgetOps() throws -> [WidgetOp] {
        guard let data = try TasksKeychain.read(TasksAccount.widgetOps) else { return [] }
        return try JSONDecoder().decode([WidgetOp].self, from: data)
    }

    static func saveWidgetOps(_ ops: [WidgetOp]) throws {
        try TasksKeychain.write(TasksAccount.widgetOps, JSONEncoder().encode(ops))
    }

    static func loadConfig() throws -> TasksConfig? {
        guard let data = try TasksKeychain.read(TasksAccount.config) else { return nil }
        return try JSONDecoder().decode(TasksConfig.self, from: data)
    }

    /// The list shown: `wanted` when it names a list in the snapshot, else the first list by position.
    static func chosenList(in snapshot: TasksSnapshot, wanted: String?) -> TasksSnapshot.ListInfo? {
        if let wanted, let match = snapshot.lists.first(where: { $0.id == wanted }) { return match }
        return snapshot.lists.sorted { $0.position < $1.position }.first
    }

    /// Open tasks of the chosen list in the page's "My order" (position), minus tasks completed from the
    /// widget that the page has not caught up with yet.
    static func rows(from snapshot: TasksSnapshot, wanted: String?, completedFromWidget: Set<String>) -> TasksRows {
        guard let list = chosenList(in: snapshot, wanted: wanted) else {
            return TasksRows(listId: nil, listTitle: nil, openCount: 0, tasks: [])
        }
        let open = snapshot.tasks
            .filter { $0.listId == list.id && !completedFromWidget.contains($0.id) }
            .sorted { a, b in
                if a.position != b.position { return a.position < b.position }
                return a.id < b.id // total order, so the widget never reshuffles between reloads
            }
        return TasksRows(listId: list.id, listTitle: list.title, openCount: open.count, tasks: open)
    }
}
