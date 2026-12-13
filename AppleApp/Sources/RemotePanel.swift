import SwiftUI
import WebKit
import AppleClientServices

/// 远控页：登录后拉真设备列表（/home/api/stats + resolve），点选在线设备后
/// WKWebView 加载同源会话深链出画面，触控直达 WebView（引擎原生处理）。
/// assembly 参数保留与 RootNavigation 现有装配兼容，本页不依赖离线信令骨架。
struct RemotePanel: View {
    let assembly: LiveRemoteAssembly?
    let paneHeight: CGFloat
    @EnvironmentObject private var account: AccountPresentation
    @State private var devices: [LiveDevice] = []
    @State private var loadingList = false
    @State private var listError: String?
    @State private var loadedOnce = false
    @State private var selected: LiveDevice?
    @State private var webLoading = false
    @State private var webError: String?
    @State private var reloadToken = 0

    @MainActor private var credential: ShortCredential? { account.coordinator.currentCredential() }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if let selected {
                sessionView(selected)
            } else {
                deviceListView
                    .frame(maxWidth: 580, alignment: .leading)
                    .frame(maxWidth: .infinity)
            }
        }
        .task { await loadDevices() }
    }

    // MARK: - 设备列表

    private var deviceListView: some View {
        VStack(alignment: .leading, spacing: 12) {
            PanelHeading("选择设备") {
                Button("刷新") { Task { await loadDevices() } }
                    .panelButtonStyle()
                    .disabled(loadingList)
            }
            if account.account == nil || credential == nil {
                Text("请先在「登录」页登录，登录后这里显示你账号下的真实设备。")
                    .font(.footnote).foregroundStyle(.secondary)
            } else if loadingList && devices.isEmpty {
                HStack(spacing: 8) { ProgressView(); Text("正在拉取设备列表…") }
                    .font(.footnote).foregroundStyle(.secondary)
            } else if let listError {
                Text(listError).font(.footnote).foregroundStyle(.red)
                Button("重试") { Task { await loadDevices() } }
                    .panelButtonStyle()
            } else if loadedOnce && devices.isEmpty {
                Text("账号下暂无设备。先在电脑上安装并登录 QFRemote，设备上线后点「刷新」。")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            ForEach(devices) { device in
                Button { connect(device) } label: { deviceRow(device) }
                    .buttonStyle(.plain)
                    .disabled(!device.canConnect)
            }
            if !devices.isEmpty {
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

    // MARK: - 远控画面

    private func sessionView(_ device: LiveDevice) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            PanelHeading(device.name) {
                HStack(spacing: 8) {
                    if webLoading { ProgressView().accessibilityLabel("正在加载") }
                    Button("断开") { disconnect() }
                        .panelButtonStyle()
                }
            }
            if let webError {
                Text(webError).font(.footnote).foregroundStyle(.red)
                PanelActions {
                    Button("重试加载") { retrySession() }
                    Button("返回列表") { disconnect() }
                }
                .panelButtonStyle()
            }
            if let nodeID = device.nodeID,
               let url = LiveDeviceAPI.sessionURL(nodeID: nodeID),
               let cookie = credential?.bearer {
                RemoteWebView(url: url, cookieHeader: cookie, reloadToken: reloadToken,
                              onLoaded: { webLoading = false },
                              onError: { message in webLoading = false; webError = message })
                    .frame(maxWidth: .infinity)
                    .frame(height: max(160, min(760, paneHeight * 0.68)))
                    .clipShape(RoundedRectangle(cornerRadius: 12))
            } else {
                Text("会话凭据已失效，请返回列表刷新或重新登录。")
                    .font(.footnote).foregroundStyle(.red)
                Button("返回列表") { disconnect() }
                    .panelButtonStyle()
            }
            Text("触控直接作用于远端画面；断开只关闭本页会话，不影响远端设备。")
                .font(.caption).foregroundStyle(.secondary)
        }
    }

    // MARK: - 动作

    @MainActor private func loadDevices() async {
        guard !loadingList, let cookie = credential?.bearer else { return }
        loadingList = true
        defer { loadingList = false }
        do {
            devices = try await LiveDeviceAPI().fetchDevices(cookie: cookie)
            listError = nil
            loadedOnce = true
        } catch {
            listError = "设备列表拉取失败（网络或会话问题），未显示旧数据冒充。请检查网络后重试；仍失败请重新登录。"
        }
    }

    private func connect(_ device: LiveDevice) {
        guard device.canConnect else { return }
        webError = nil
        webLoading = true
        selected = device
    }

    private func retrySession() {
        webError = nil
        webLoading = true
        reloadToken += 1
    }

    private func disconnect() {
        selected = nil
        webError = nil
        webLoading = false
    }
}

/// WKWebView 包装：非持久化数据仓 + 注入会话 Cookie 后加载同源深链。
/// 只允许 app.qfremote.top 同源导航，站外跳转拦截并诚实报错。
private struct RemoteWebView: UIViewRepresentable {
    let url: URL
    let cookieHeader: String
    let reloadToken: Int
    let onLoaded: () -> Void
    let onError: (String) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onLoaded: onLoaded, onError: onError) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.allowsInlineMediaPlayback = true
        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = false
        webView.scrollView.isScrollEnabled = false
        webView.scrollView.bounces = false
        context.coordinator.lastReloadToken = reloadToken
        load(webView)
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        context.coordinator.onLoaded = onLoaded
        context.coordinator.onError = onError
        if context.coordinator.lastReloadToken != reloadToken {
            context.coordinator.lastReloadToken = reloadToken
            load(webView)
        }
    }

    static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
        webView.stopLoading()
        webView.navigationDelegate = nil
    }

    private func load(_ webView: WKWebView) {
        let pairs = LiveDeviceAPI.cookiePairs(cookieHeader)
        guard !pairs.isEmpty else {
            DispatchQueue.main.async { onError("会话凭据为空，无法建立远控会话，请重新登录。") }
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
        group.notify(queue: .main) { webView.load(request) }
    }

    final class Coordinator: NSObject, WKNavigationDelegate {
        var onLoaded: () -> Void
        var onError: (String) -> Void
        var lastReloadToken = 0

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
