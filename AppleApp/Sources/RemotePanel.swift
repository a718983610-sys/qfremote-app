import SwiftUI
import UIKit
import Combine
import Network
import WebKit
import AppleClientServices
import QFRemoteAppleCore

/// Keep the identity distinct from the cookie. Revalidation or a same-user sign-in
/// invalidates an old list and its modal, even if the timestamps happen to match.
private struct RemoteOwner: Equatable {
    let accountID: String
    let generation: UUID
    let expiresAt: Date

    @MainActor static func current(_ account: AccountPresentation) -> Self? {
        let now = Date()
        guard !account.busy, let verified = account.account,
              case let .authenticated(user, expiry) = verified.session.evaluated(at: now),
              let credential = account.coordinator.currentCredential(),
              verified.serverDeviceID == credential.deviceID, credential.isUsable(at: now) else { return nil }
        return Self(accountID: user, generation: account.coordinator.sessionGeneration,
                    expiresAt: min(expiry, credential.expiresAt))
    }
}

private struct RemoteSelection: Identifiable {
    let id = UUID()
    let owner: RemoteOwner
    let device: LiveDevice
    let title: String
}

/// Both navigation paths use this live list. The offline assembly is not a grant.
@MainActor struct RemotePanel: View {
    let assembly: LiveRemoteAssembly?
    @EnvironmentObject private var account: AccountPresentation
    @State private var devices: [LiveDevice] = []
    @State private var loadingID: UUID?
    @State private var listError: String?
    @State private var listOwner: RemoteOwner?
    @State private var selected: RemoteSelection?

    var body: some View {
        let owner = RemoteOwner.current(account)
        ScrollView {
            deviceListView
                .frame(maxWidth: 580, alignment: .leading)
                .padding(16)
                .frame(maxWidth: .infinity)
        }
        .task(id: owner) {
            if listOwner != owner {
                selected = nil
                loadingID = nil
                devices = []
                listError = nil
                listOwner = nil
            }
            guard let owner else { return }
            await loadDevices()
            let remaining = owner.expiresAt.timeIntervalSinceNow
            if remaining > 0 {
                do { try await Task.sleep(for: .seconds(remaining)) } catch { return }
            }
            if !Task.isCancelled && owner != RemoteOwner.current(account) && owner == listOwner {
                selected = nil
                devices = []
                listOwner = nil
            }
        }
        .fullScreenCover(item: $selected) { choice in
            RemoteSessionPage(selection: choice).id(choice.id)
        }
    }

    // MARK: - 设备列表

    private var deviceListView: some View {
        VStack(alignment: .leading, spacing: 12) {
            PanelHeading("选择设备") {
                Button("刷新") { Task { await loadDevices() } }
                    .panelButtonStyle()
                    .disabled(loadingID != nil || RemoteOwner.current(account) == nil)
            }
            if RemoteOwner.current(account) == nil {
                Text("请先在「登录」页登录，登录后这里显示你账号下的真实设备。")
                    .font(.footnote).foregroundStyle(.secondary)
            } else if loadingID != nil || listOwner != RemoteOwner.current(account) {
                HStack(spacing: 8) { ProgressView(); Text("正在拉取设备列表…") }
                    .font(.footnote).foregroundStyle(.secondary)
            } else if let listError {
                Text(listError).font(.footnote).foregroundStyle(.red)
                Button("重试") { Task { await loadDevices() } }
                    .panelButtonStyle()
            } else if devices.isEmpty {
                Text("账号下暂无设备。先在电脑上安装并登录 QFRemote，设备上线后点「刷新」。")
                    .font(.footnote).foregroundStyle(.secondary)
            } else {
                ForEach(devices) { device in
                    Button { connect(device) } label: { deviceRow(device) }
                        .buttonStyle(.plain)
                        .disabled(!device.canConnect)
                }
                Text("选择在线设备后，将重新核对账号权限和设备状态。状态待确认时，请先刷新。")
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
    }

    private func title(for device: LiveDevice) -> String {
        guard let node = device.nodeID,
              devices.contains(where: { $0.id != device.id && $0.name == device.name }) else { return device.name }
        return "\(device.name) · \(node.suffix(6))"
    }

    private func deviceRow(_ device: LiveDevice) -> some View {
        let state = device.availabilityText
        let detail = [device.os, device.group].filter { !$0.isEmpty }.joined(separator: " · ")
        return VStack(alignment: .leading, spacing: 6) {
            PanelHeading(title(for: device)) {
                HStack(spacing: 6) {
                    Image(systemName: "circle.fill")
                        .font(.system(size: 9))
                        .foregroundStyle(device.canConnect ? Color.green : Color.gray)
                    Text(state).font(.footnote)
                    if device.canConnect {
                        Image(systemName: "chevron.right").font(.footnote).foregroundStyle(.secondary)
                    }
                }
            }
            if !detail.isEmpty {
                Text(detail).font(.caption).foregroundStyle(.secondary)
            }
        }
        .panelCard()
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text(title(for: device)))
        .accessibilityValue(Text(detail.isEmpty ? state : "\(state)，\(detail)"))
    }

    // MARK: - 动作

    private func loadDevices() async {
        guard loadingID == nil, !Task.isCancelled, let owner = RemoteOwner.current(account),
              let credential = account.coordinator.currentCredential() else { return }
        let ticket = UUID()
        loadingID = ticket
        defer { if loadingID == ticket { loadingID = nil } }
        do {
            let incoming = try await LiveDeviceAPI().fetchDevices(cookie: credential.bearer,
                                                                  expectedUser: owner.accountID)
            guard !Task.isCancelled, loadingID == ticket, owner == RemoteOwner.current(account) else { return }
            devices = incoming
            listError = nil
            listOwner = owner
        } catch {
            guard !Task.isCancelled, loadingID == ticket, owner == RemoteOwner.current(account) else { return }
            devices = []
            listOwner = owner
            listError = (error as? RemoteEntryIssue)?.message ?? "未能获取设备列表，请检查网络后重试。"
        }
    }

    private func connect(_ device: LiveDevice) {
        guard selected == nil, loadingID == nil, listError == nil, devices.contains(device),
              device.canConnect, let owner = listOwner, RemoteOwner.current(account) == owner else { return }
        selected = RemoteSelection(owner: owner, device: device, title: title(for: device))
    }
}

/// Only a new selection or an explicit retry creates a new isolated WebKit instance.
/// Toolbar changes and rotations keep the current view in the same position.
@MainActor private struct RemoteSessionPage: View {
    let selection: RemoteSelection
    private var device: LiveDevice { selection.device }
    @EnvironmentObject private var account: AccountPresentation
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.scenePhase) private var scenePhase
    @State private var display = SessionDisplayState()
    @State private var keyboardVisible = false
    @State private var keyboardDismissals = 0

    private var ownsSession: Bool { RemoteOwner.current(account) == selection.owner }

    var body: some View {
        let attempt = display.reloadToken
        GeometryReader { pane in
            let side = display.usesSideRail(isPad: UIDevice.current.userInterfaceIdiom == .pad,
                                            width: Double(pane.size.width), height: Double(pane.size.height),
                                            accessibilitySize: dynamicTypeSize.isAccessibilitySize)
            sessionSurface(attempt: attempt)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .safeAreaInset(edge: .leading, spacing: 0) {
                    if side { sideRail }
                }
                .safeAreaInset(edge: .top, spacing: 0) {
                    if !side && !display.isImmersive { toolbar }
                }
                .overlay(alignment: .topTrailing) {
                    if display.isImmersive { restoreButton }
                }
        }
        .background(Color.black.ignoresSafeArea())
        .statusBarHidden(display.isImmersive)
        .persistentSystemOverlays(display.isImmersive ? .hidden : .automatic)
        .task(id: attempt) { await checkEntry(attempt) }
        .task {
            let remaining = selection.owner.expiresAt.timeIntervalSinceNow
            if remaining > 0 {
                do { try await Task.sleep(for: .seconds(remaining)) } catch { return }
            }
            if !Task.isCancelled && !ownsSession { close() }
        }
        .onChange(of: ownsSession) { valid in if !valid { close() } }
        .onChange(of: scenePhase) { phase in
            if phase == .background {
                display.didFail("已转入后台，会话页面已关闭。请手动重试以重新核对权限。", attempt: attempt)
            } else if phase == .active && !ownsSession { close() }
        }
        .onDisappear { display.retire() }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in
            keyboardVisible = true
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidHideNotification)) { _ in
            keyboardVisible = false
        }
        .interactiveDismissDisabled()
        .accessibilityAction(.escape) {
            if display.shouldDismissOnEscape() { close() }
        }
    }

    private func close() {
        guard !display.isRetired else { return }
        display.retire()
        dismiss()
    }

    private func checkEntry(_ attempt: Int) async {
        guard !Task.isCancelled, display.accepts(attempt), !display.entryChecked else { return }
        guard ownsSession, let credential = account.coordinator.currentCredential() else { close(); return }
        do {
            try await LiveDeviceAPI().recheck(device, cookie: credential.bearer,
                                               expectedUser: selection.owner.accountID) {
                ownsSession && display.accepts(attempt)
            }
            guard !Task.isCancelled, display.accepts(attempt) else { return }
            guard ownsSession else { close(); return }
            guard scenePhase == .active else {
                display.didFail("应用已暂停，请回到前台后手动重试。", attempt: attempt)
                return
            }
            display.didCheckEntry(attempt: attempt)
        } catch {
            guard !Task.isCancelled, display.accepts(attempt) else { return }
            guard ownsSession else { close(); return }
            let issue = (error as? RemoteEntryIssue) ?? (error is URLError ? .network : .unverified)
            display.didFail(issue.message, attempt: attempt)
        }
    }

    @ViewBuilder private func sessionSurface(attempt: Int) -> some View {
        if !ownsSession || display.isRetired {
            Color.black
        } else if case .failure(let message) = display.phase {
            issue(message, canRetry: true)
        } else if let nodeID = device.nodeID, let url = LiveDeviceAPI.sessionURL(nodeID: nodeID),
                  let credential = account.coordinator.currentCredential() {
            let interactive = display.phase == .pageLoaded && scenePhase == .active
            ZStack {
                Color.black
                if display.entryChecked {
                    RemoteWebView(url: url, cookieHeader: credential.bearer, interactive: interactive,
                                  keyboardDismissals: keyboardDismissals,
                                  isCurrent: { ownsSession && display.accepts(attempt) && display.entryChecked },
                                  onLoaded: { display.didLoadPage(attempt: attempt) },
                                  onError: { display.didFail($0, attempt: attempt) })
                        .id(attempt)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .allowsHitTesting(interactive)
                        .accessibilityHidden(!interactive)
                }
                if scenePhase != .active {
                    Color.black.ignoresSafeArea()
                } else if display.phase == .loading {
                    SessionLoadingCover(attempt: attempt, checking: !display.entryChecked, goBack: close)
                }
            }
        } else {
            issue("无法确认设备，请返回列表刷新或重新登录。", canRetry: false)
        }
    }

    private var showingError: Bool {
        if case .failure = display.phase { return true }
        return false
    }

    private func toggleImmersion() {
        display.toggleImmersion()
        if UIDevice.current.userInterfaceIdiom == .phone {
            UISelectionFeedbackGenerator().selectionChanged()
        }
    }

    @ViewBuilder private var controls: some View {
        if keyboardVisible {
            Button { keyboardDismissals += 1 } label: {
                Label("收起键盘", systemImage: "keyboard.chevron.compact.down")
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityIdentifier("remote.hideKeyboard")
        }
        if !showingError {
            Button(action: toggleImmersion) {
                Label("进入全屏", systemImage: "arrow.up.left.and.arrow.down.right")
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityHint("隐藏工具栏。点右上角按钮可退出全屏。")
            .accessibilityIdentifier("remote.enterImmersive")
        }
<<<<<<< HEAD
        Button { close() } label: {
            Label("断开并返回", systemImage: "xmark.circle")
=======
        Button { dismiss() } label: {
            Label(display.phase.exitTitle, systemImage: "xmark.circle")
                .fixedSize(horizontal: false, vertical: true)
>>>>>>> 293a706 (Batch 31: clarify account entry points and remote session status)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .accessibilityLabel(Text(display.phase.exitTitle))
        .accessibilityHint(Text(display.phase.exitHint))
        .accessibilityIdentifier("remote.disconnect")
    }

    private var sideRail: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                Text("当前设备").font(.caption).foregroundStyle(.secondary)
                Text(selection.title).font(.headline).accessibilityAddTraits(.isHeader)
                if !device.os.isEmpty { Text(device.os).font(.subheadline) }
                if !device.group.isEmpty { Text(device.group).font(.subheadline) }
                Divider()
                controls
            }
            .buttonStyle(.plain)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
        }
        .frame(width: 200)
        .background(Color(uiColor: .systemBackground))
        .overlay(alignment: .trailing) { Divider().allowsHitTesting(false) }
    }

    private var toolbar: some View {
        HStack(spacing: 8) {
            Text(selection.title)
                .font(.headline)
                .lineLimit(1)
                .truncationMode(.middle)
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 0)
            controls.labelStyle(.iconOnly).font(.system(size: 20, weight: .medium))
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 12)
        .background(Color(uiColor: .systemBackground))
        .overlay(alignment: .bottom) { Divider().allowsHitTesting(false) }
    }

    private var restoreButton: some View {
        Button(action: toggleImmersion) {
            Image(systemName: "arrow.down.right.and.arrow.up.left")
                .font(.system(size: 19, weight: .medium))
                .foregroundStyle(.white)
                .frame(width: 44, height: 44)
                .background(Color.black.opacity(0.78), in: Circle())
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("退出全屏")
        .accessibilityHint("恢复会话工具栏，不会断开。")
        .accessibilityIdentifier("remote.leaveImmersive")
        .padding(6)
    }

    private func issue(_ message: String, canRetry: Bool) -> some View {
        // Only the failure text and recovery controls scroll, never the interactive canvas.
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Label("会话页面不可用", systemImage: "exclamationmark.circle")
                    .font(.headline).accessibilityAddTraits(.isHeader)
                Text(message).fixedSize(horizontal: false, vertical: true)
                if canRetry {
                    Button("重试加载") { display.retry() }
                        .accessibilityIdentifier("remote.retry")
                }
                Button("返回设备列表") { close() }
            }
            .panelButtonStyle()
            .padding()
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(uiColor: .systemBackground))
    }
}

/// One coordinator, nonpersistent store, WKNavigation and path monitor per manual
/// attempt. A page load is never labeled a remote connection or a received frame.
@MainActor private struct RemoteWebView: UIViewRepresentable {
    let url: URL
    let cookieHeader: String
    let interactive: Bool
    let keyboardDismissals: Int
    let isCurrent: () -> Bool
    let onLoaded: () -> Void
    let onError: (String) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(expected: url, isCurrent: isCurrent, onLoaded: onLoaded, onError: onError)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: WKWebView, context: Context) -> CGSize? {
        guard let width = proposal.width, let height = proposal.height,
              width.isFinite, height.isFinite, width > 0, height > 0 else { return nil }
        return CGSize(width: width, height: height)
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.allowsInlineMediaPlayback = true
        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.isUserInteractionEnabled = false
        webView.allowsBackForwardNavigationGestures = false
        webView.scrollView.isScrollEnabled = false
        webView.scrollView.bounces = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        context.coordinator.lastKeyboardDismissals = keyboardDismissals
        context.coordinator.start(webView, header: cookieHeader)
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        let owner = context.coordinator
        webView.isUserInteractionEnabled = interactive && owner.ready && owner.current(webView)
        if !webView.isUserInteractionEnabled || owner.lastKeyboardDismissals != keyboardDismissals {
            owner.lastKeyboardDismissals = keyboardDismissals
            webView.endEditing(true)
        }
    }

    static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
        coordinator.retire(webView)
    }

    @MainActor final class Coordinator: NSObject, WKNavigationDelegate {
        private let expected: URL
        private let isCurrent: () -> Bool
        private let onLoaded: () -> Void
        private let onError: (String) -> Void
        private let monitor = NWPathMonitor()
        private var navigation: WKNavigation?
        private var observedURL: NSKeyValueObservation?
        private var acceptedAction = false
        private var acceptedResponse = false
        private var stopped = false
        private(set) var ready = false
        var lastKeyboardDismissals = 0

        init(expected: URL, isCurrent: @escaping () -> Bool,
             onLoaded: @escaping () -> Void, onError: @escaping (String) -> Void) {
            self.expected = expected
            self.isCurrent = isCurrent
            self.onLoaded = onLoaded
            self.onError = onError
        }

        func current(_ webView: WKWebView) -> Bool {
            !stopped && webView.navigationDelegate === self && isCurrent()
        }

        func retire(_ webView: WKWebView) {
            guard !stopped else { return }
            stopped = true
            ready = false
            observedURL?.invalidate()
            observedURL = nil
            monitor.cancel()
            navigation = nil
            webView.navigationDelegate = nil
            webView.isUserInteractionEnabled = false
            webView.isHidden = true
            webView.endEditing(true)
            webView.stopLoading()
            webView.loadHTMLString("<!doctype html><title></title>", baseURL: nil)
        }

        private func fail(_ webView: WKWebView, _ message: String) {
            guard current(webView) else { return }
            retire(webView)
            onError(message)
        }

        func start(_ webView: WKWebView, header: String) {
            guard current(webView) else { return }
            monitor.pathUpdateHandler = { [weak self, weak webView] path in
                guard path.status == .unsatisfied else { return }
                DispatchQueue.main.async {
                    guard let self, let webView else { return }
                    self.fail(webView, RemoteEntryIssue.network.message)
                }
            }
            monitor.start(queue: .main)
            let pairs = LiveDeviceAPI.cookiePairs(header)
            let cookies = pairs.compactMap { pair in
                HTTPCookie(properties: [.name: pair.name, .value: pair.value,
                                        .domain: "app.qfremote.top", .path: "/", .secure: "TRUE"])
            }
            guard !cookies.isEmpty, cookies.count == pairs.count,
                  pairs.count == header.split(separator: ";").count,
                  Set(pairs.map(\.name)).count == pairs.count else {
                DispatchQueue.main.async { [weak self, weak webView] in
                    guard let self, let webView else { return }
                    self.fail(webView, RemoteEntryIssue.accountChanged.message)
                }
                return
            }
            let store = webView.configuration.websiteDataStore.httpCookieStore
            let group = DispatchGroup()
            for cookie in cookies {
                group.enter()
                store.setCookie(cookie) { group.leave() }
            }
            group.notify(queue: .main) { [weak self, weak webView] in
                guard let self, let webView, self.current(webView) else { return }
                self.observedURL = webView.observe(\.url, options: [.new]) { [weak self] view, _ in
                    // A same-document navigation need not trigger a full policy callback.
                    DispatchQueue.main.async { [weak view] in
                        guard let self, let view, self.current(view), self.ready else { return }
                        if !RemoteEntryCheck.matchesDocument(view.url, expected: self.expected) {
                            self.fail(view, RemoteEntryIssue.wrongDocument.message)
                        }
                    }
                }
                let request = URLRequest(url: self.expected, cachePolicy: .reloadIgnoringLocalCacheData,
                                         timeoutInterval: 30)
                self.navigation = webView.load(request)
                if self.navigation == nil { self.fail(webView, RemoteEntryIssue.unverified.message) }
            }
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard current(webView), let frame = action.targetFrame else {
                decisionHandler(.cancel)
                return
            }
            let target = action.request.url
            if !frame.isMainFrame {
                // Never promote auxiliary media or a popup to the session document.
                let local = target.map { RemoteEntryCheck.sameOrigin($0) || $0.absoluteString == "about:blank" ||
                    $0.absoluteString.hasPrefix("blob:https://app.qfremote.top/") } ?? false
                decisionHandler(local ? .allow : .cancel)
                return
            }
            guard !acceptedAction, action.request.httpMethod == "GET",
                  RemoteEntryCheck.matchesDocument(target, expected: expected) else {
                decisionHandler(.cancel)
                fail(webView, RemoteEntryIssue.wrongDocument.message)
                return
            }
            acceptedAction = true
            decisionHandler(.allow)
        }

        func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                     decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
            guard current(webView) else { decisionHandler(.cancel); return }
            guard response.isForMainFrame else {
                decisionHandler(response.canShowMIMEType ? .allow : .cancel)
                return
            }
            let http = response.response as? HTTPURLResponse
            let html = ["text/html", "application/xhtml+xml"].contains(http?.mimeType?.lowercased() ?? "")
            if let issue = SessionPageIssue.response(isMainFrame: true, status: http?.statusCode,
                                                     canDisplay: response.canShowMIMEType && html) {
                decisionHandler(.cancel)
                fail(webView, issue.message)
                return
            }
            guard acceptedAction, !acceptedResponse,
                  RemoteEntryCheck.matchesDocument(http?.url, expected: expected) else {
                decisionHandler(.cancel)
                fail(webView, RemoteEntryIssue.wrongDocument.message)
                return
            }
            acceptedResponse = true
            decisionHandler(.allow)
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            fail(webView, SessionPageIssue.processTerminated.message)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            guard current(webView), let navigation, navigation === self.navigation, !ready else { return }
            guard acceptedResponse, RemoteEntryCheck.matchesDocument(webView.url, expected: expected) else {
                fail(webView, RemoteEntryIssue.wrongDocument.message)
                return
            }
            ready = true
            onLoaded()
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            report(webView, navigation, error)
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                     withError error: Error) {
            report(webView, navigation, error)
        }

        private func report(_ webView: WKWebView, _ navigation: WKNavigation?, _ error: Error) {
            guard let navigation, navigation === self.navigation else { return }
            // Never surface an underlying description containing the request URL or node.
            switch (error as? URLError)?.code {
            case .notConnectedToInternet, .networkConnectionLost:
                fail(webView, RemoteEntryIssue.network.message)
            case .timedOut:
                fail(webView, "会话页面加载超时，请检查网络后重试。")
            default:
                fail(webView, "未能加载会话页面，请重试或返回设备列表。")
            }
        }
    }
}

/// Cover the entire existing document during a load, including a retry. A spinner
/// alone can leave the previous page visible and looking like a current frame.
private struct SessionLoadingCover: View {
    let attempt: Int
    let checking: Bool
    let goBack: () -> Void
    @Environment(\.scenePhase) private var scene
    @State private var feedback = SessionLoadingFeedback()

    private struct Watch: Equatable { let attempt: Int; let active: Bool }

    var body: some View {
        let watch = Watch(attempt: attempt, active: scene == .active)
        GeometryReader { pane in
            ScrollView {
                VStack(spacing: 14) {
                    ProgressView().accessibilityHidden(true)
                    Text(checking ? "正在核对账号和设备…" : "正在加载会话页面…")
                        .font(.headline)
                        .accessibilityAddTraits(.isHeader)
                    if let hint = feedback.hint(for: watch.attempt, active: watch.active) {
                        Text(hint)
                            .font(.body)
                            .foregroundStyle(.secondary)
                            .accessibilityIdentifier("remote.loading.hint")
                    }
                    Button(action: goBack) {
                        Label("返回设备列表", systemImage: "chevron.backward")
                            .frame(minHeight: 44)
                    }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("remote.loading.return")
                }
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: 480)
                .frame(maxWidth: .infinity, minHeight: max(0, pane.size.height - 32))
                .padding(16)
            }
        }
        .background(Color(uiColor: .systemBackground))
        .contentShape(Rectangle())
        .task(id: watch) {
            guard let ticket = feedback.begin(active: watch.active, attempt: watch.attempt) else { return }
            do { try await Task.sleep(for: SessionLoadingFeedback.hintDelay) }
            catch { return }
            guard !Task.isCancelled else { return }
            feedback.didWait(ticket)
        }
        .onDisappear { _ = feedback.begin(active: false) }
    }
}
