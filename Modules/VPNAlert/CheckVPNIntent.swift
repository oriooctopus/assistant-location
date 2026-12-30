// The Shortcuts action behind Oliver's two automations (joined WiFi, closed Windscribe).
// Runs in the app's process without opening it.
import AppIntents

@available(iOS 16.0, *)
struct CheckVPNIntent: AppIntent {
    static let title: LocalizedStringResource = "Check VPN on WiFi"
    static let description = IntentDescription("Notifies if Windscribe is on while on WiFi.")
    static let openAppWhenRun: Bool = false

    func perform() async throws -> some IntentResult & ReturnsValue<String> {
        let result = await withCheckedContinuation { (continuation: CheckedContinuation<String, Never>) in
            GLVPNWifiAlert.check { continuation.resume(returning: $0) }
        }
        return .result(value: result)
    }
}
