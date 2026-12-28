import XCTest

// Journal recorder live transcript preview. The simulator has no microphone, so the app is launched with
// UITEST_JOURNAL_LIVE_TEXT / UITEST_JOURNAL_LIVE_PT (see -startLiveTranscript in AutoJournalViewController.m):
// the display shows that text while the real AVAudioEngine + SFSpeechRecognizer path still starts next to the
// AVAudioRecorder and logs whether it coexists ("live transcript probe" lines in app.log).
//
// Proves the layout: the English and PT captions fill the space above Cancel / Save, stay on the newest words,
// scroll back to the start, and short text leaves everything exactly where long text does. Screenshots land
// in /tmp/journal-live-shots for the workflow to upload.
final class JournalLiveTextUITest: XCTestCase {

    private let longEN = "so this morning I walked to the market and bought bread and some tomatoes for lunch, then I called my sister about the trip"
    private let longPT = "então esta manhã eu fui andando até o mercado e comprei pão e alguns tomates para o almoço, depois liguei para minha irmã sobre a viagem"

    private func shot(_ name: String) throws {
        let png = XCUIScreen.main.screenshot()
        let dir = "/tmp/journal-live-shots"
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        try png.pngRepresentation.write(to: URL(fileURLWithPath: dir + "/" + name + ".png"))
        let attachment = XCTAttachment(screenshot: png)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    // Launches on the journal recorder with the injected text, answers the permission alerts, and waits until recording is under way.
    private func launchRecording(en: String, pt: String?) -> XCUIApplication {
        let app = XCUIApplication()
        // Skips the launcher's full-photo-library alert, which otherwise covers the header (see GLWebBridge withPhotoLibraryAccess).
        app.launchArguments += ["-UITestSkipPhotoPrompt", "YES"]
        // The Control's real link: UITEST_JOURNAL_AUTOSTART's bare notification loses to the last-tab restore.
        app.launchEnvironment["UITEST_OPEN_URL"] = "overland://journal/voice"
        app.launchEnvironment["UITEST_JOURNAL_LIVE_TEXT"] = en
        if let pt { app.launchEnvironment["UITEST_JOURNAL_LIVE_PT"] = pt }
        // The toggle's saved state would otherwise leak between tests when no PT is injected.
        app.launchArguments += ["-AutoJournalLivePT", "NO"]
        // The sim mic is silent; this looped dB list drives the level meter (see -sampleLevel).
        app.launchEnvironment["UITEST_JOURNAL_LEVELS"] = "-50,-38,-25,-12,-6,-20,-34,-45,-15,-8,-30,-42"

        // No UI-interruption monitor: its handler raced alert teardown ("no matches found for Alert", run
        // 45211956554). The springboard loop below taps any alert that exists and tolerates none.
        app.launch()

        sleep(3)
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        for _ in 0..<3 {
            for label in ["OK", "Allow", "Allow While Using App", "Keep Only While Using"] {
                let btn = springboard.buttons[label]
                if btn.waitForExistence(timeout: 3) { btn.tap(); break }
            }
        }

        let statusLabel = app.staticTexts["AutoJournalStatusLabel"]
        XCTAssertTrue(statusLabel.waitForExistence(timeout: 10), "journal tab never selected")

        let recordingDeadline = Date().addingTimeInterval(15)
        while Date() < recordingDeadline && statusLabel.label == "Tap to record" { usleep(500_000) }
        XCTAssertNotEqual(statusLabel.label, "Tap to record", "recording never started")
        return app
    }

    // The recorder keeps an unsaved draft across launches (run 44980544247: tests 2 and 3 came up on a paused
    // "Unsaved recording" instead of autostarting). Every test discards its draft so the next starts clean.
    private func discardDraft(_ app: XCUIApplication) {
        let cancel = app.buttons["AutoJournalCancelButton"]
        if cancel.exists { cancel.tap() }
    }

    func testLiveAndPTLinesShowWhileRecording() throws {
        let app = launchRecording(en: longEN, pt: longPT)
        defer { discardDraft(app) }
        let statusLabel = app.staticTexts["AutoJournalStatusLabel"]

        let live = app.textViews["AutoJournalLiveLabel"]
        XCTAssertTrue(live.waitForExistence(timeout: 5), "live transcript should show while recording")
        let pt = app.textViews["AutoJournalLivePTLabel"]
        XCTAssertTrue(pt.waitForExistence(timeout: 5), "PT should show under the English")
        // The whole text is in the views, not a tail, and each half has room for several lines.
        XCTAssertEqual(live.value as? String, longEN)
        XCTAssertEqual(pt.value as? String, longPT)
        XCTAssertGreaterThanOrEqual(live.frame.height, 4 * 22, "EN half shows several lines: \(live.frame.height)")
        XCTAssertGreaterThanOrEqual(pt.frame.height, 4 * 21, "PT half shows several lines: \(pt.frame.height)")

        // Option E layout: record button centred, photo icon left and PT chip right of it, captions below,
        // Cancel / Save pinned at the bottom above the tab bar. Shots are taken BEFORE the assertions so a
        // failing layout still leaves a picture.
        try shot("journal-e-recording-pt")

        let record = app.buttons["AutoJournalRecordButton"]
        let photo = app.buttons["AutoJournalPhotoButton"]
        let toggle = app.buttons["AutoJournalPTToggle"]
        let cancel = app.buttons["AutoJournalCancelButton"]
        let save = app.buttons["AutoJournalSaveButton"]
        XCTAssertTrue(photo.exists && toggle.exists && cancel.exists && save.exists)
        XCTAssertLessThanOrEqual(photo.frame.maxX, record.frame.minX, "photo icon is left of the record button")
        XCTAssertGreaterThanOrEqual(toggle.frame.minX, record.frame.maxX - 1, "PT chip is right of the record button")
        XCTAssertGreaterThanOrEqual(photo.frame.width, 44, "photo icon is at least a 44pt target")
        XCTAssertGreaterThanOrEqual(photo.frame.height, 44)
        XCTAssertGreaterThanOrEqual(toggle.frame.width, 44, "PT chip is at least a 44pt target: \(toggle.frame)")
        XCTAssertGreaterThanOrEqual(toggle.frame.height, 44, "PT chip is at least a 44pt target: \(toggle.frame)")
        // Cancel's text edge lines up with the "Journal" title, Save's with the header's right margin.
        let header = app.staticTexts["AutoJournalHeaderTitle"]
        XCTAssertEqual(cancel.frame.minX, header.frame.minX, accuracy: 2, "Cancel aligns with the Journal title")
        XCTAssertEqual(save.frame.maxX, app.windows.firstMatch.frame.width - 22, accuracy: 2, "Save aligns with the right page margin")
        XCTAssertGreaterThanOrEqual(cancel.frame.height, 44, "Cancel is at least a 44pt target")
        XCTAssertGreaterThanOrEqual(save.frame.height, 44, "Save is at least a 44pt target")

        let summary = app.buttons["AutoJournalSummaryLine"]
        XCTAssertTrue(summary.exists, "summary line replaces the title/switch block while recording")
        XCTAssertEqual(summary.label, "Title (optional)")
        XCTAssertFalse(app.switches["AutoJournalTweetSwitch"].exists, "switches are collapsed into the sheet while recording")

        // Nothing collides: captions are below the record button, Cancel / Save below the captions.
        XCTAssertGreaterThanOrEqual(live.frame.minY, record.frame.maxY - 1, "captions start below the record button")
        XCTAssertLessThanOrEqual(live.frame.maxY, pt.frame.minY + 1, "PT line starts below the live line")
        XCTAssertLessThanOrEqual(pt.frame.maxY, cancel.frame.minY + 1, "Cancel starts below the PT line")
        XCTAssertLessThanOrEqual(pt.frame.maxY, save.frame.minY + 1, "Save starts below the PT line")
        let tabBar = app.tabBars.firstMatch
        XCTAssertTrue(tabBar.exists)
        XCTAssertLessThanOrEqual(save.frame.maxY, tabBar.frame.minY, "Save is not hidden behind the tab bar")
        XCTAssertLessThanOrEqual(cancel.frame.maxY, tabBar.frame.minY, "Cancel is not hidden behind the tab bar")

        // Level meter: beside the timer (above the record button), small.
        let meter = app.descendants(matching: .any)["AutoJournalLevelMeter"]
        XCTAssertTrue(meter.waitForExistence(timeout: 5), "level meter should show while recording")
        XCTAssertLessThanOrEqual(meter.frame.maxY, record.frame.minY, "meter sits above the record button, beside the timer")
        XCTAssertEqual(meter.frame.height, 28, accuracy: 1, "meter is ~28pt tall")
        XCTAssertLessThanOrEqual(meter.frame.width, 60, "meter is small now")

        // Paused: the record button and Cancel / Save must not move or resize.
        let recordFrame = record.frame
        let cancelFrame = cancel.frame
        record.tap()
        let pausedDeadline = Date().addingTimeInterval(8)
        while Date() < pausedDeadline && statusLabel.label != "Paused" { usleep(300_000) }
        XCTAssertEqual(statusLabel.label, "Paused")
        try shot("journal-e-paused")
        XCTAssertEqual(record.frame, recordFrame, "record button does not move or resize on pause")
        XCTAssertEqual(cancel.frame, cancelFrame, "Cancel does not move on pause")
        XCTAssertTrue(summary.exists, "summary line stays while paused")

        // Settings sheet: opens from the summary line, edits flow back into it.
        summary.tap()
        let tweet = app.switches["AutoJournalTweetSwitch"]
        XCTAssertTrue(tweet.waitForExistence(timeout: 5), "settings sheet shows Save as tweet")
        XCTAssertTrue(app.switches["AutoJournalEsmeSwitch"].exists, "settings sheet shows About Esme")
        XCTAssertTrue(app.textFields["AutoJournalTitleField"].exists, "settings sheet shows the title field")
        try shot("journal-e-settings-sheet")
        // Two 50pt rows in one card: switch centres are one row apart (a stretched card pushed them ~100pt apart).
        XCTAssertEqual(app.switches["AutoJournalEsmeSwitch"].frame.midY - tweet.frame.midY, 50.5, accuracy: 3, "sheet rows are tight")
        tweet.tap()
        // Names the failing link: switch not toggled (tap missed) vs summary not refreshed (app bug).
        XCTAssertEqual(tweet.value as? String, "1", "tapping Save as tweet in the sheet turns it on")
        let titleField = app.textFields["AutoJournalTitleField"]
        titleField.tap()
        titleField.typeText("Walk to the market\n") // "\n" is the Done key: dismisses the keyboard
        app.buttons["AutoJournalSettingsDone"].tap()
        // The sheet is still animating away right after Done; poll rather than read once.
        let expected = "Walk to the market \u{00B7} Tweet"
        let summaryDeadline = Date().addingTimeInterval(5)
        while Date() < summaryDeadline && summary.label != expected { usleep(200_000) }
        XCTAssertEqual(summary.label, expected, "summary line reflects the title and the switch")
        sleep(1)
        try shot("journal-e-summary-title")

        // A long title must truncate inside the summary line (one tail ellipsis, never wrapping or overflowing).
        summary.tap()
        XCTAssertTrue(titleField.waitForExistence(timeout: 5))
        titleField.tap()
        titleField.typeText(" and then I kept walking all the way down to the old harbour at sunset\n")
        app.buttons["AutoJournalSettingsDone"].tap()
        let longDeadline = Date().addingTimeInterval(5)
        while Date() < longDeadline && !summary.label.contains("harbour") { usleep(200_000) }
        XCTAssertTrue(summary.label.contains("harbour"), "long title reached the summary: \(summary.label)")
        sleep(1)
        try shot("journal-e-summary-long")
        XCTAssertLessThanOrEqual(summary.frame.height, 44.5, "long summary stays on one line")
        XCTAssertLessThanOrEqual(summary.frame.width, app.windows.firstMatch.frame.width - 40 + 1, "long summary stays inside the margins")
    }

    // Enough words to overflow the caption area many times over.
    private var veryLongEN: String {
        "first words of the entry " + Array(repeating: longEN, count: 12).joined(separator: " ") + " last words of the entry"
    }

    func testLongTextFillsTheScreenAndScrollsBackToTheStart() throws {
        let app = launchRecording(en: veryLongEN, pt: nil)
        defer { discardDraft(app) }
        let live = app.textViews["AutoJournalLiveLabel"]
        XCTAssertTrue(live.waitForExistence(timeout: 5))
        XCTAssertFalse(app.textViews["AutoJournalLivePTLabel"].exists, "no PT half when PT is off")
        XCTAssertGreaterThanOrEqual(live.frame.height, 8 * 22, "at least 8 English lines: \(live.frame.height)")
        XCTAssertLessThanOrEqual(live.frame.maxY, app.buttons["AutoJournalCancelButton"].frame.minY, "text stays above Cancel / Save")
        XCTAssertEqual(live.label, "Transcript, newest", "a long transcript opens on its newest words")
        try shot("journal-live-long-newest")

        live.swipeDown()
        sleep(2)
        XCTAssertEqual(live.label, "Transcript, earlier", "swiping back reaches earlier text")
        for _ in 0..<8 { live.swipeDown(velocity: .fast) }
        sleep(2)
        try shot("journal-live-long-start")

        for _ in 0..<10 { live.swipeUp(velocity: .fast) }
        sleep(2)
        XCTAssertEqual(live.label, "Transcript, newest", "back at the bottom it follows the newest words again")
    }

    // Idle screen of Option E: title field + both switches as before, the 96pt record button with the photo
    // icon and PT chip beside it, no Cancel / Save.
    func testIdleShot() throws {
        // The app opens on another tab and Journal is reachable in CI only through the autostart hook, so start a
        // recording and Cancel it: that lands on the idle screen with the Journal tab already selected.
        let app = launchRecording(en: longEN, pt: longPT)
        let cancel = app.buttons["AutoJournalCancelButton"]
        XCTAssertTrue(cancel.waitForExistence(timeout: 10), "recording did not start")
        let recordWhileRecording = app.buttons["AutoJournalRecordButton"].frame
        cancel.tap()
        let header = app.staticTexts["AutoJournalHeaderTitle"]
        XCTAssertTrue(header.waitForExistence(timeout: 10), "journal tab not shown")
        sleep(3) // let the idle layout settle after Cancel before shooting and measuring
        try shot("journal-e-idle")
        // No hidden draft banner may reserve height between the title field and the first switch row.
        let titleFrame = app.textFields["AutoJournalTitleField"].frame
        let tweetFrame = app.otherElements["AutoJournalTweetSwitchRow"].frame
        let esmeFrame = app.otherElements["AutoJournalEsmeSwitchRow"].frame
        // Inset-grouped like the settings sheet: one 8pt gap under the title, rows of one height >= 44, flush rows.
        XCTAssertEqual(tweetFrame.minY - titleFrame.maxY, 8, accuracy: 1, "gap between Title and Save as tweet: \(tweetFrame.minY - titleFrame.maxY)")
        XCTAssertEqual(esmeFrame.minY, tweetFrame.maxY, accuracy: 1, "the two switch rows are one grouped card")
        XCTAssertGreaterThanOrEqual(titleFrame.height, 44, "title row height \(titleFrame.height)")
        XCTAssertGreaterThanOrEqual(tweetFrame.height, 44)
        XCTAssertEqual(titleFrame.height, tweetFrame.height, accuracy: 3, "title and toggle rows share one height")
        // The control row does not move between idle and recording (and recording == paused is asserted above).
        XCTAssertEqual(app.buttons["AutoJournalRecordButton"].frame, recordWhileRecording, "record button is at the same place in idle and recording")
        XCTAssertTrue(app.buttons["AutoJournalPhotoButton"].exists)
        XCTAssertTrue(app.buttons["AutoJournalPTToggle"].exists)
        XCTAssertFalse(app.buttons["AutoJournalSummaryLine"].exists, "summary line only while recording")
        XCTAssertFalse(app.buttons["AutoJournalRetryButton"].exists)
    }

    // Dark appearance while recording (only changes the shot when the app theme follows the system).
    func testDarkRecordingShot() throws {
        let app = launchRecording(en: longEN, pt: longPT)
        defer { XCUIDevice.shared.appearance = .light; discardDraft(app) }
        XCUIDevice.shared.appearance = .dark
        sleep(1)
        try shot("journal-e-dark-recording")
        XCTAssertTrue(app.buttons["AutoJournalSummaryLine"].exists)
    }

    func testPTOffShowsOnlyEnglish() throws {
        let app = launchRecording(en: longEN, pt: longPT)
        defer { discardDraft(app) }
        let toggle = app.buttons["AutoJournalPTToggle"]
        XCTAssertTrue(toggle.waitForExistence(timeout: 5))
        toggle.tap()
        sleep(1)
        XCTAssertEqual(toggle.value as? String, "off")
        XCTAssertFalse(app.textViews["AutoJournalLivePTLabel"].exists, "PT hidden when PT is off")
        XCTAssertTrue(app.textViews["AutoJournalLiveLabel"].exists)
        XCTAssertGreaterThanOrEqual(app.textViews["AutoJournalLiveLabel"].frame.height, 8 * 22, "English takes the whole area")
        try shot("journal-live-ptoff")
    }

    // Stability: a short and a long preview leave Cancel / Save / the record button / the status line and
    // the top of the PT line exactly where they are (the PT label's own height legitimately differs).
    func testShortAndLongTextLeaveLayoutIdentical() throws {
        var frames: [[CGRect]] = []
        var ptTops: [CGFloat] = []
        for (en, pt) in [("so this morning", "então esta manhã"), (veryLongEN, longPT)] {
            let app = launchRecording(en: en, pt: pt)
            frames.append([app.buttons["AutoJournalCancelButton"].frame,
                           app.buttons["AutoJournalSaveButton"].frame,
                           app.buttons["AutoJournalRecordButton"].frame,
                           app.staticTexts["AutoJournalStatusLabel"].frame,
                           app.buttons["AutoJournalPhotoButton"].frame,
                           app.buttons["AutoJournalPTToggle"].frame,
                           app.descendants(matching: .any)["AutoJournalLevelMeter"].frame,
                           app.textViews["AutoJournalLiveLabel"].frame])
            ptTops.append(app.textViews["AutoJournalLivePTLabel"].frame.minY)
            try shot(frames.count == 1 ? "journal-live-short" : "journal-live-long")
            discardDraft(app)
            app.terminate()
        }
        // Rounded: the same layout reported frames 1e-13pt apart (run 52319065581).
        let rounded = frames.map { $0.map { [$0.minX, $0.minY, $0.width, $0.height].map { ($0 * 100).rounded() } } }
        XCTAssertEqual(rounded[0], rounded[1], "Cancel/Save/record/status (incl. the level meter) and the caption area do not move between short and long text")
        XCTAssertEqual(ptTops[0], ptTops[1], "PT starts at the same y for short and long text")
    }
}
