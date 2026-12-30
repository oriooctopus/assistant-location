import UIKit
import UserNotifications
import BackgroundTasks

@main
final class AppDelegate: UIResponder, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    var window: UIWindow?
    private var live: WebViewController?

    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        Notifications.registerCategories()
        center.requestAuthorization(options: [.alert, .sound, .badge]) { granted, err in
            Registration.report("authorization", "granted=\(granted) err=\(String(describing: err))")
            DispatchQueue.main.async { application.registerForRemoteNotifications() }
        }
        // Also register at launch regardless of the prompt: the token callback is what we need, and it is cheap.
        application.registerForRemoteNotifications()
        Registration.watchLaunch(application: application)
        registerRefreshTask()
        // Warm path: the lock-screen Control's intent posts this when iOS runs perform() in the app process.
        NotificationCenter.default.addObserver(forName: .dueCompose, object: nil, queue: .main) { [weak self] _ in self?.requestCompose() }
        // Launched in the background by a notification action: no UI (a second web context next to the headless one
        // would race on the same storage). The UI is built when the app becomes active.
        if application.applicationState != .background { buildUI() }
        return true
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
        Registration.retryIfNeeded()
        // Coming forward is the cheapest guaranteed chance to drop backups the server has made obsolete: pushes and wakes that
        // would have pruned them are best-effort, this is not. Waiting taps go first, so the sweep sees their result.
        Intents.post { _ in Notifications.sweep {} }
        scheduleRefresh()
        // Stopping a headless run builds the UI (runHeadless); waiting for it could mean 20 s of black on a bad connection.
        if live == nil { if HeadlessRunner.active { HeadlessRunner.stop() } else { buildUI() } }
    }

    // MARK: applying taps

    private var webWaiting: [() -> Void] = []

    /// Lets the web layer apply recorded taps and send its queue: through the live page if there is one (even a backgrounded one),
    /// else an invisible headless run. Never both, and never two headless runs at once: each context writes the whole queue from
    /// memory, so a second one erases what the first added, and a Done was lost that way. If the page does not answer in time the
    /// tap stays on disk for the next wake. Main thread only.
    private func drainWeb(_ done: @escaping () -> Void) {
        if let vc = live { return vc.drainIntents { _ in done() } }
        webWaiting.append(done)
        if !HeadlessRunner.active { runHeadless() }
    }

    private func runHeadless() {
        let batch = webWaiting
        webWaiting = []
        HeadlessRunner().run {
            batch.forEach { $0() }
            if self.live == nil, UIApplication.shared.applicationState == .active { self.buildUI() }
            if self.webWaiting.isEmpty { return }
            if self.live == nil { return self.runHeadless() } // a tap recorded after this run had read the list
            let rest = self.webWaiting
            self.webWaiting = []
            rest.forEach { self.drainWeb($0) }
        }
    }

    /// Any wake is a chance to deliver what is still waiting: taps the server never got, and changes made in the app while offline.
    /// `done` is called once, after 25 s at the latest: iOS allows a push wake about 30 s and wakes an app that overruns less often.
    /// Work still going then may finish or be cut off; what it did not send stays on disk.
    private func sendWaiting(then sweep: Bool, done: @escaping () -> Void) {
        var called = false
        let once = { if !called { called = true; done() } } // main thread only
        DispatchQueue.main.asyncAfter(deadline: .now() + 25, execute: once)
        let group = DispatchGroup()
        group.enter()
        Intents.post { reached in
            // Unreachable: the sweep would only time out too, and a push wake has about 30 s in total.
            if sweep && reached { Notifications.sweep { group.leave() } } else { group.leave() }
        }
        if !Intents.undrained().isEmpty || !Resolved.settled.isEmpty {
            group.enter()
            DispatchQueue.main.async { self.drainWeb { group.leave() } }
        }
        group.notify(queue: .main, execute: once)
    }

    // MARK: background refresh

    static let refreshId = "com.oliverullman.due.refresh"

    /// Must run before didFinishLaunching returns (BGTaskScheduler rejects late registration).
    private func registerRefreshTask() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: Self.refreshId, using: nil) { [weak self] task in
            self?.runRefresh(task as! BGAppRefreshTask)
        }
        scheduleRefresh()
    }

    /// iOS decides when (and whether) to run this; ~1 h is the earliest, usually it is much later on an idle phone.
    private func scheduleRefresh() {
        let req = BGAppRefreshTaskRequest(identifier: Self.refreshId)
        req.earliestBeginDate = Date(timeIntervalSinceNow: 3600)
        do { try BGTaskScheduler.shared.submit(req) } catch { Registration.report("refreshScheduleFailed", "\(error)") }
    }

    /// Sends waiting taps, prunes stale alerts, then runs the web layer: it syncs with the server and its scheduling pass refills
    /// the backups for nags that came up since the last run.
    private func runRefresh(_ task: BGAppRefreshTask) {
        scheduleRefresh()
        var finished = false
        let finish = { (ok: Bool) in
            DispatchQueue.main.async {
                guard !finished else { return }
                finished = true
                task.setTaskCompleted(success: ok)
            }
        }
        task.expirationHandler = { Registration.report("refreshExpired", ""); finish(false) }
        Registration.report("refresh", "start state=\(UIApplication.shared.applicationState.rawValue)")
        Intents.post { _ in
            Notifications.sweep { DispatchQueue.main.async { self.drainWeb { finish(true) } } }
        }
    }

    /// dueclone://new from the lock-screen widget or the Control's openURL, or dueclone://new?title=... from another app (the
    /// todo app's bell), which opens the sheet prefilled; on a cold launch this runs after
    /// didFinishLaunching, when buildUI has already made `live` (or will on activation, hence the pending flag).
    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        guard url.scheme == "dueclone", url.host == "new" else { return false }
        let title = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "title" }?.value
        requestCompose(title: title)
        return true
    }

    /// No UI yet (background launch): remember it and hand it to the view controller as soon as buildUI creates one.
    private var composePending = false
    private var composePendingTitle: String?
    private func requestCompose(title: String? = nil) {
        if let vc = live { vc.compose(title: title) } else { composePending = true; composePendingTitle = title }
    }

    private func buildUI() {
        let w = UIWindow(frame: UIScreen.main.bounds)
        let vc = WebViewController()
        w.rootViewController = vc
        w.makeKeyAndVisible()
        window = w
        live = vc
        if composePending { composePending = false; vc.compose(title: composePendingTitle); composePendingTitle = nil }
    }

    // MARK: push token

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        Registration.didRegister(token: deviceToken.map { String(format: "%02x", $0) }.joined())
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        let e = error as NSError
        Registration.report("didFailToRegister", "\(e.domain) \(e.code): \(e.localizedDescription)")
    }

    /// Silent dismiss push (the reminder was completed, deleted or moved elsewhere) or a nag push's wake: clear that occurrence's alerts,
    /// then every other stale one, since iOS throttles these wakes and an earlier dismiss may never have run.
    func application(_ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any],
                     fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void) {
        let sweep = { self.sendWaiting(then: true) { completionHandler(.newData) } }
        Registration.report("pushWake", "state=\(application.applicationState.rawValue) dismiss=\(userInfo["dismissReminderId"] != nil)")
        guard let id = userInfo["dismissReminderId"] as? String, let dueAt = (userInfo["dismissDueAt"] as? NSNumber)?.doubleValue else { return sweep() }
        Notifications.dismiss(reminderId: id, dueAt: dueAt, done: sweep)
    }

    // MARK: notifications

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound, .list])
    }

    /// Done / snooze taps. The tap is on disk first, then every alert of that occurrence goes (iOS only removes the one tapped),
    /// with or without a connection. Sending it to the server and applying it to the web layer's snapshot follow side by side;
    /// whichever fails is retried on every later wake.
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        let info = response.notification.request.content.userInfo
        let action = response.actionIdentifier
        // Body tap on a reminder with a link: go to the link's target. The reminder stays open, so it keeps nagging until marked done.
        if action == UNNotificationDefaultActionIdentifier, let link = info["link"] as? String, let url = URL(string: link) {
            UIApplication.shared.open(url) { opened in
                if !opened { Registration.report("linkFailed", link) } // e.g. target app not installed: Due is left open
                completionHandler()
            }
            return
        }
        guard let reminderId = info["reminderId"] as? String, Notifications.actionIds.contains(action) else { return completionHandler() }
        let dueAt = (info["dueAt"] as? NSNumber)?.doubleValue
        Intents.append(action: action, reminderId: reminderId, dueAt: dueAt, occ: (info["occ"] as? NSNumber)?.intValue)
        var bg = UIBackgroundTaskIdentifier.invalid
        var finished = false
        let finish = { // main thread: from the group below, or when iOS is about to suspend the app
            guard !finished else { return }
            finished = true
            completionHandler()
            if bg != .invalid { UIApplication.shared.endBackgroundTask(bg) }
        }
        bg = UIApplication.shared.beginBackgroundTask(expirationHandler: finish)
        let send = { DispatchQueue.main.async { self.sendWaiting(then: false, done: finish) } }
        if let dueAt = dueAt { Notifications.dismiss(reminderId: reminderId, dueAt: dueAt, done: send) } else { send() }
    }
}
