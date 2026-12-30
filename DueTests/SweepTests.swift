import XCTest

/// Pure prune decisions in Sweep (DueApp/Sweep.swift, compiled straight into this bundle, no host app). The notification-center
/// and network halves of Sweep are not covered here; they need a device.
final class SweepTests: XCTestCase {
    private let state = Sweep.ServerState(live: ["open": 2000, "moved": 3000], closed: ["done"])
    private func backup(_ id: String, _ dueAt: Double?) -> [AnyHashable: Any] {
        var i: [AnyHashable: Any] = ["reminderId": id, "nagId": "\(id):1"]
        if let d = dueAt { i["dueAt"] = NSNumber(value: d) }
        return i
    }

    func testClosedReminderBackupIsPruned() { XCTAssertTrue(Sweep.shouldPruneBackup(backup("done", 1000), state: state)) }
    func testServerMovedPastBackupIsPruned() { XCTAssertTrue(Sweep.shouldPruneBackup(backup("moved", 2000), state: state)) }
    func testBackupAtServerDueAtIsKept() { XCTAssertFalse(Sweep.shouldPruneBackup(backup("open", 2000), state: state)) }
    func testBackupLaterThanServerIsKeptAsOfflineSnooze() { XCTAssertFalse(Sweep.shouldPruneBackup(backup("open", 5000), state: state)) }
    func testUnknownReminderIsKept() { XCTAssertFalse(Sweep.shouldPruneBackup(backup("offline-new", 1000), state: state)) }
    func testBackupWithoutDueAtIsKept() { XCTAssertFalse(Sweep.shouldPruneBackup(backup("open", nil), state: state)) }
    func testBackupWithoutReminderIdIsKept() { XCTAssertFalse(Sweep.shouldPruneBackup(["dueAt": NSNumber(value: 1)], state: state)) }

    func testDeliveredAlertStaleWhenClosedMovedOrUndated() {
        XCTAssertTrue(Sweep.isStaleDelivered(backup("done", 1000), live: state.live))
        XCTAssertTrue(Sweep.isStaleDelivered(backup("open", 1000), live: state.live))
        XCTAssertTrue(Sweep.isStaleDelivered(backup("open", nil), live: state.live))
        XCTAssertFalse(Sweep.isStaleDelivered(backup("open", 2000), live: state.live))
    }

    func testParseSplitsLiveAndClosed() {
        let body = #"{"reminders":{"a":{"completedAt":null,"deletedAt":null,"dueAt":10},"b":{"completedAt":5,"deletedAt":null,"dueAt":10},"c":{"completedAt":null,"deletedAt":7,"dueAt":10}}}"#
        XCTAssertEqual(Sweep.parse(Data(body.utf8)), Sweep.ServerState(live: ["a": 10], closed: ["b", "c"]))
    }

    func testParseRejectsUnexpectedShape() { XCTAssertNil(Sweep.parse(Data(#"{"nope":1}"#.utf8))) }
}

/// Which pushes the extension silences because he already resolved the reminder on this phone.
final class ResolvedTests: XCTestCase {
    private let now: Double = 1_800_000_000_000
    private func covers(_ id: String, _ dueAt: Double, updatedAt: Double = 0, taps: [Resolved.Tap] = [], settled: [String: Resolved.Unsent] = [:]) -> Bool {
        Resolved.covers(reminderId: id, dueAt: dueAt, updatedAt: updatedAt, taps: taps, settled: settled, now: now)
    }
    private var taps: [Resolved.Tap] { [Resolved.Tap(reminderId: "a", dueAt: 1000, tappedAt: now - 60_000)] }
    private var settled: [String: Resolved.Unsent] {
        ["closed": Resolved.Unsent(dueAt: nil, at: now - 60_000), "moved": Resolved.Unsent(dueAt: 5000, at: now - 60_000)]
    }

    func testTapCoversOnlyThatOccurrence() {
        XCTAssertTrue(covers("a", 1000, taps: taps))
        XCTAssertFalse(covers("a", 2000, taps: taps)) // the next day of a repeating reminder must sound
        XCTAssertFalse(covers("b", 1000, taps: taps))
    }
    func testUnsentChanges() {
        XCTAssertTrue(covers("closed", 1000, settled: settled))
        XCTAssertTrue(covers("moved", 4000, settled: settled))
        XCTAssertFalse(covers("moved", 5000, settled: settled)) // the alert for the new time
        XCTAssertFalse(covers("other", 1000, settled: settled))
    }
    func testAnEditMadeLaterElsewhereStillAlerts() {
        XCTAssertFalse(covers("a", 1000, updatedAt: now - 1000, taps: taps))
        XCTAssertFalse(covers("closed", 1000, updatedAt: now - 1000, settled: settled))
        XCTAssertFalse(covers("moved", 4000, updatedAt: now - 1000, settled: settled))
    }
    func testStopsCoveringAfterADay() {
        let old = now - Resolved.maxAge
        XCTAssertFalse(covers("a", 1000, taps: [Resolved.Tap(reminderId: "a", dueAt: 1000, tappedAt: old)]))
        XCTAssertFalse(covers("closed", 1000, settled: ["closed": Resolved.Unsent(dueAt: nil, at: old)]))
    }
    func testClosedSurvivesStorage() throws {
        let back: [String: Resolved.Unsent] = try XCTUnwrap(Resolved.decode(Resolved.encode(settled)))
        XCTAssertEqual(back, settled)
        XCTAssertTrue(covers("closed", 1, settled: back))
    }
}
