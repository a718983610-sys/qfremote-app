import SwiftUI
import UIKit
import Combine
import WebKit
import AppleClientServices
import QFRemoteAppleCore

/// 远控页：登录后拉真设备列表（/home/api/stats + resolve），点选在线设备后
/// WKWebView 加载同源会话深链出画面，触控直达 WebView（引擎原生处理）。
/// assembly 参数保留与 RootNavigation 现有装配兼容，本页不依赖离线信令骨架。
struct RemotePanel: View {
    let assembly: LiveRemoteAssembly?
    @EnvironmentObject private var account: AccountPresentation
    @State private var devices: [LiveDevice] = []
    @State private var loadingList = false
    @State private var listError: String?
    @State private var loadedOnce = false
    @State private var selected: LiveDevice?

    @MainActor private var credential: ShortCredential? { account.coordinator.currentCredential() }

    var body: some View {
        ScrollView {
            deviceListView
                .frame(maxWidth: 580, alignment: .leading)
                .padding(16)
                .frame(maxWidth: .infinity)
        }
        .task { await loadDevices() }
        .onChange(of: account.account?.session) { _ in
            selected = nil
            devices = []
            loadedOnce = false
            listError = nil
        }
        .onChange(of: credential?.expiresAt) { _ in selected = nil }
        .fullScreenCover(item: $selected) { device in
            RemoteSessionPage(device: device)
        }
    }

    // MARK: - 设备列表

    private var deviceListView: some View {
        VStack(alignment: .leading, spacing: 12) {
            PanelHeading("选择设备") {
                Button("刷新") { Task { await loadDevices() } }
                    .panelButtonStyle()
                    .disabled(loadingList)
            }
            if account.account == nil || credential?.isUsable(at: Date()) != true {
                Text("请先在「登录」页登录，登录后这里显示你账号下的真实设备。")
                    .font(.footnote).foregroundStyle(.secondary)
            } else if loadingList {
                HStack(spacing: 8) { ProgressView(); Text("正在拉取设备列表…") }
                    .font(.footnote).foregroundStyle(.secondary)
            } else if let listError {
                Text(listError).font(.footnote).foregroundStyle(.red)
                Button("重试") { Task { await loadDevices() } }
                    .panelButtonStyle()
            } else if loadedOnce && devices.isEmpty {
                Text("账号下暂无设备。先在电脑上安装并登录 QFRemote，设备上线后点「刷新」。")
                    .font(.footnote).foregroundStyle(.secondary)
            } else if loadedOnce {
                ForEach(devices) { device in
                    Button { connect(device) } label: { deviceRow(device) }
                        .buttonStyle(.plain)
                        .disabled(!device.canConnect)
                }
                Text("离线或未解析到节点号的设备不可连接；点在线设备进入远控画面。")
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
    }

    private func deviceRow(_ device: LiveDevice) -> some View {
        let state = device.nodeID == nil ? "未解析" : (device.online ? "在线" : "离线")
        let detail = [device.os, device.group].filter { !$0.isEmpty }.joined(separator: " · ")
        return VStack(alignment: .leading, spacing: 6) {
            PanelHeading(device.name) {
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
        .accessibilityLabel(Text(device.name))
        .accessibilityValue(Text(detail.isEmpty ? state : "\(state)，\(detail)"))
    }

    // MARK: - 动作

    @MainActor private func loadDevices() async {
        guard !loadingList, account.account != nil, let current = credential,
              current.isUsable(at: Date()) else { return }
        let cookie = current.bearer
        loadingList = true
        defer { loadingList = false }
        do {
            let incoming = try await LiveDeviceAPI().fetchDevices(cookie: cookie)
            guard !Task.isCancelled, account.account != nil, credential?.bearer == cookie else { return }
            devices = incoming
            listError = nil
            loadedOnce = true
        } catch {
            guard !Task.isCancelled, account.account != nil, credential?.bearer == cookie else { return }
            devices = []
            listError = "设备列表拉取失败（网络或会话问题），未显示旧数据冒充。请检查网络后重试；仍失败请重新登录。"
        }
    }

    private func connect(_ device: LiveDevice) {
        guard device.canConnect, account.account != nil, credential?.isUsable(at: Date()) == true else { return }
        selected = device
    }
}

/// A separate presentation, not a child of the device list's ScrollView or its width limit.
/// The cover is presented once per selection. Chrome changes never re-parent the WKWebView.
private struct RemoteSessionPage: View {
    let device: LiveDevice
    @EnvironmentObject private var account: AccountPresentation
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.scenePhase) private var scenePhase
    @ScaledMetric(relativeTo: .body) private var barGlyphSize: CGFloat = 19
    @AccessibilityFocusState private var recoveryFocused: Bool
    @State private var display = SessionDisplayState()

    @MainActor private var credential: ShortCredential? { account.coordinator.currentCredential() }

    var body: some View {
        GeometryReader { pane in
            let side = display.usesSideRail(isPad: UIDevice.current.userInterfaceIdiom == .pad,
                                            width: Double(pane.size.width), height: Double(pane.size.height),
                                            accessibilitySize: dynamicTypeSize.isAccessibilitySize)
            sessionSurface
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .safeAreaInset(edge: .leading, spacing: 0) {
                    if side { sideRail }
                }
                .safeAreaInset(edge: .top, spacing: 0) {
                    if !side && !display.isImmersive {
                        toolbar(display.toolbarLayout(width: Double(pane.size.width),
                                                      height: Double(pane.size.height),
                                                      accessibilitySize: dynamicTypeSize.isAccessibilitySize))
                    }
                }
                .overlay(alignment: .topTrailing) {
                    if display.isImmersive { immersiveTools }
                }
        }
        .background(Color.black.ignoresSafeArea())
        .statusBarHidden(display.isImmersive)
        .persistentSystemOverlays(display.isImmersive ? .hidden : .automatic)
        .task(id: credential?.expiresAt) {
            // The local presentation must not survive the existing credential deadline.
            guard let expiry = credential?.expiresAt else { dismiss(); return }
            let remaining = expiry.timeIntervalSinceNow
            if remaining > 0 {
                do { try await Task.sleep(for: .seconds(remaining)) }
                catch { return }
            }
            if !Task.isCancelled && credential?.isUsable(at: Date()) != true { dismiss() }
        }
        .onAppear { display.setSceneActive(scenePhase == .active) }
        .onChange(of: scenePhase) { phase in
            display.setSceneActive(phase == .active)
            if phase == .active && (account.account == nil || credential?.isUsable(at: Date()) != true) {
                dismiss()
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in
            display.keyboardChanged(visible: true)
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidHideNotification)) { _ in
            display.keyboardChanged(visible: false)
        }
        .interactiveDismissDisabled()
        .accessibilityAction(.escape) {
            if display.shouldDismissOnEscape() { dismiss() }
        }
    }

    @ViewBuilder private var sessionSurface: some View {
        if account.account != nil, let nodeID = device.nodeID,
           let url = LiveDeviceAPI.sessionURL(nodeID: nodeID),
           let credential, credential.isUsable(at: Date()) {
            // This is the only web surface. Rotation and toolbar changes merely resize it.
            RemoteWebView(url: url, cookieHeader: credential.bearer, reloadToken: display.reloadToken,
                          keyboardDismissals: display.keyboardDismissals,
                          acceptsLocalInput: display.acceptsLocalInput,
                          onLoaded: { display.didLoadPage() },
                          onError: { display.didFail($0) })
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .allowsHitTesting(display.acceptsLocalInput)
                .accessibilityHidden(!display.acceptsLocalInput)
                .overlay {
                    switch display.phase {
                    case .loading:
                        SessionLoadingCover(attempt: display.reloadToken) { dismiss() }
                    case .failure(let message):
                        issue(message, canRetry: true)
                    case .pageLoaded:
                        EmptyView()
                    }
                }
        } else {
            issue("会话凭据已失效，请返回列表刷新或重新登录。", canRetry: false)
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

    private var hideKeyboardButton: some View {
        Button { display.dismissLocalKeyboard() } label: {
            Label("收起键盘", systemImage: "keyboard.chevron.compact.down")
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .accessibilityIdentifier("remote.hideKeyboard")
    }

    @ViewBuilder private var controls: some View {
        if display.keyboardVisible { hideKeyboardButton }
        if !showingError {
            Button(action: toggleImmersion) {
                Label("进入全屏", systemImage: "arrow.up.left.and.arrow.down.right")
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityHint("隐藏工具栏。点右上角按钮可退出全屏。")
            .accessibilityIdentifier("remote.enterImmersive")
        }
        Button { dismiss() } label: {
            Label("断开并返回", systemImage: "xmark.circle")
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .accessibilityLabel("断开并返回设备列表")
        .accessibilityValue(Text(device.name))
        .accessibilityHint("只关闭本页会话，不影响远端设备。")
        .accessibilityIdentifier("remote.disconnect")
    }

    private var sideRail: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                Text("当前设备").font(.caption).foregroundStyle(.secondary)
                Text(device.name).font(.headline).accessibilityAddTraits(.isHeader)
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

    private var toolbarTitle: some View {
        Text(device.name)
            .font(.headline)
            .truncationMode(.middle)
            .accessibilityAddTraits(.isHeader)
    }

    private var toolbarActions: some View {
        HStack(spacing: 4) { controls }
            .labelStyle(.iconOnly)
            .font(.system(size: min(25, max(18, barGlyphSize)), weight: .medium))
            .fixedSize()
            .layoutPriority(1)
    }

    private func toolbar(_ layout: SessionDisplayState.ToolbarLayout) -> some View {
        Group {
            switch layout {
            case .inline:
                HStack(spacing: 8) {
                    toolbarTitle.lineLimit(1)
                    Spacer(minLength: 0)
                    toolbarActions
                }
            case .stacked:
                VStack(alignment: .leading, spacing: 4) {
                    toolbarTitle.lineLimit(2).fixedSize(horizontal: false, vertical: true)
                    toolbarActions.frame(maxWidth: .infinity, alignment: .trailing)
                }
                .padding(.top, 8)
            case .actionsOnly:
                ViewThatFits(in: .horizontal) {
                    toolbarActions
                    ScrollView(.horizontal) { toolbarActions }.frame(height: 44)
                }
                .frame(maxWidth: .infinity, alignment: .trailing)
            }
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 10)
        .background(Color(uiColor: .systemBackground))
        .overlay(alignment: .bottom) { Divider().allowsHitTesting(false) }
    }

    private var immersiveTools: some View {
        HStack(spacing: 6) {
            if display.keyboardVisible {
                hideKeyboardButton
                    .labelStyle(.iconOnly)
                    .background(Color.black.opacity(0.78), in: Circle())
            }
            Button(action: toggleImmersion) {
                Image(systemName: "arrow.down.right.and.arrow.up.left")
                    .frame(width: 44, height: 44)
                    .background(Color.black.opacity(0.78), in: Circle())
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("退出全屏")
            .accessibilityHint("恢复会话工具栏，不会断开。")
            .accessibilityIdentifier("remote.leaveImmersive")
        }
        .font(.system(size: min(25, max(18, barGlyphSize)), weight: .medium))
        .foregroundStyle(.white)
        .buttonStyle(.plain)
        .padding(6)
    }

    private func issue(_ message: String, canRetry: Bool) -> some View {
        // Only the failure text and recovery controls scroll, never the interactive canvas.
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Label("会话页面不可用", systemImage: "exclamationmark.circle")
                    .font(.headline)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityFocused($recoveryFocused)
                Text(message)
                    .font(.body)
                    .fixedSize(horizontal: false, vertical: true)
                PanelActions {
                    if canRetry {
                        Button { display.retry() } label: {
                            Label("重试加载", systemImage: "arrow.clockwise")
                                .fontWeight(.semibold)
                        }
                        .accessibilityIdentifier("remote.retry")
                    }
                    Button { dismiss() } label: {
                        Label("返回设备列表", systemImage: "chevron.backward")
                    }
                }
                .panelButtonStyle()
            }
            .padding()
            .frame(maxWidth: 560, alignment: .leading)
            .frame(maxWidth: .infinity)
            .onAppear { recoveryFocused = true }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(uiColor: .systemBackground))
    }
}

/// WKWebView 包装：非持久化数据仓 + 注入会话 Cookie 后加载同源深链。
/// 只允许 app.qfremote.top 同源导航，站外跳转拦截并诚实报错。
private struct RemoteWebView: UIViewRepresentable {
    let url: URL
    let cookieHeader: String
    let reloadToken: Int
    let keyboardDismissals: Int
    let acceptsLocalInput: Bool
    let onLoaded: () -> Void
    let onError: (String) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onLoaded: onLoaded, onError: onError) }

    // Fit the viewport, not the unknown remote desktop. Leave media aspect and
    // input coordinates to the existing engine; never crop or transform its pixels here.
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
        webView.isUserInteractionEnabled = acceptsLocalInput
        webView.navigationDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = false
        webView.scrollView.isScrollEnabled = false
        webView.scrollView.bounces = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        context.coordinator.lastKeyboardDismissals = keyboardDismissals
        context.coordinator.lastReloadToken = reloadToken
        load(webView)
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        context.coordinator.onLoaded = onLoaded
        context.coordinator.onError = onError
        webView.isUserInteractionEnabled = acceptsLocalInput
        if context.coordinator.lastKeyboardDismissals != keyboardDismissals {
            context.coordinator.lastKeyboardDismissals = keyboardDismissals
            webView.endEditing(true)
        }
        if context.coordinator.lastReloadToken != reloadToken {
            context.coordinator.lastReloadToken = reloadToken
            load(webView)
        }
    }

    static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
        webView.navigationDelegate = nil
        coordinator.onError = { _ in }
        coordinator.onLoaded = {}
        webView.endEditing(true)
        webView.stopLoading()
        // Replace the old document locally so its media and page timers can be released.
        webView.loadHTMLString("<!doctype html><title></title>", baseURL: nil)
    }

    private func load(_ webView: WKWebView) {
        let pairs = LiveDeviceAPI.cookiePairs(cookieHeader)
        guard !pairs.isEmpty else {
            DispatchQueue.main.async { [weak webView] in
                (webView?.navigationDelegate as? Coordinator)?.onError("会话凭据为空，无法建立远控会话，请重新登录。")
            }
            return
        }
        let store = webView.configuration.websiteDataStore.httpCookieStore
        let group = DispatchGroup()
        for pair in pairs {
            guard let cookie = HTTPCookie(properties: [
                .name: pair.name,
                .value: pair.value,
                .domain: "app.qfremote.top",
                .path: "/",
                .secure: "TRUE",
            ]) else { continue }
            group.enter()
            store.setCookie(cookie) { group.leave() }
        }
        let request = URLRequest(url: url)
        let requestedReload = reloadToken
        group.notify(queue: .main) { [weak webView] in
            guard let webView, let owner = webView.navigationDelegate as? Coordinator,
                  owner.lastReloadToken == requestedReload else { return }
            webView.load(request)
        }
    }

    final class Coordinator: NSObject, WKNavigationDelegate {
        var onLoaded: () -> Void
        var onError: (String) -> Void
        var lastReloadToken = 0
        var lastKeyboardDismissals = 0

        init(onLoaded: @escaping () -> Void, onError: @escaping (String) -> Void) {
            self.onLoaded = onLoaded
            self.onError = onError
        }

        func webView(_ webView: WKWebView,
                     decidePolicyFor navigationAction: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let target = navigationAction.request.url else {
                decisionHandler(.cancel)
                return
            }
            if target.scheme == "https", target.host == "app.qfremote.top" {
                decisionHandler(.allow)
            } else if target.scheme == "about" || target.scheme == "blob" || target.scheme == "data" {
                decisionHandler(.allow)
            } else {
                decisionHandler(.cancel)
                onError("远控页面试图跳转到站外地址（\(target.host ?? "未知")），已拦截。")
            }
        }

        func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                     decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
            let issue = SessionPageIssue.response(
                isMainFrame: navigationResponse.isForMainFrame,
                status: (navigationResponse.response as? HTTPURLResponse)?.statusCode,
                canDisplay: navigationResponse.canShowMIMEType
            )
            guard let issue else {
                decisionHandler(navigationResponse.canShowMIMEType ? .allow : .cancel)
                return
            }
            onError(issue.message)
            decisionHandler(.cancel)
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            // No silent reconnect or replay. The existing error surface offers a manual retry.
            onError(SessionPageIssue.processTerminated.message)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            onLoaded()
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            report(error)
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                     withError error: Error) {
            report(error)
        }

        private func report(_ error: Error) {
            let nsError = error as NSError
            // 主动取消（断开/拦截）不算加载失败。
            if nsError.domain == NSURLErrorDomain, nsError.code == NSURLErrorCancelled { return }
            onError("远控画面加载失败：\(error.localizedDescription)。请重试；仍失败请检查网络或重新登录。")
        }
    }
}

/// Cover the entire existing document during a load, including a retry. A spinner
/// alone can leave the previous page visible and looking like a current frame.
private struct SessionLoadingCover: View {
    let attempt: Int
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
                    Text("正在加载会话页面…")
                        .font(.headline)
                        .accessibilityAddTraits(.isHeader)
                    if feedback.showsHint && watch.active {
                        Text("页面加载时间较长。你可以继续等待，或返回设备列表。")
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
            guard let ticket = feedback.begin(active: watch.active) else { return }
            do { try await Task.sleep(for: SessionLoadingFeedback.hintDelay) }
            catch { return }
            guard !Task.isCancelled else { return }
            feedback.didWait(ticket)
        }
        .onDisappear { _ = feedback.begin(active: false) }
    }
}
