import SwiftUI
import UIKit
import MetalKit
import UniformTypeIdentifiers
import QFRemoteAppleRemoteCore
import AppleClientServices

struct RemotePanel: View {
    let assembly: LiveRemoteAssembly?
    let openAccount: (() -> Void)?
    @State private var inputMode = "触控"
    @EnvironmentObject private var account: AccountPresentation
    @Environment(\.nativeProductBootstrap) private var productBootstrap
    @Environment(\.nativeProductInput) private var productInput

    @ViewBuilder var body: some View {
        let contract = ProductSessionContract.bundled
        if contract.permitsLegacyRemoteFlow {
            legacyPreview
        } else if contract == .productSessionV1 {
            NativeReadOnlyPanel(gateway: productBootstrap?.gateway, input: productInput,
                                openAccount: openAccount)
        } else {
            Text("无法确认远程会话配置，本次不会连接设备。")
                .font(.footnote).foregroundStyle(.secondary)
        }
    }

    private var legacyPreview: some View {
        let phase = RemotePresentationPhase(core: assembly?.session.state ?? .idle)
        return VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text(label(phase)).font(.headline)
                Spacer()
                Text("FPS 未测 · 延迟未测").font(.footnote).foregroundStyle(.secondary)
            }
            ZStack {
                Color.black
                IdleMetalSurface().accessibilityHidden(true)
                Text("无已验证画面").foregroundStyle(.white).padding()
            }
            .frame(minHeight: 150, idealHeight: 180)
            .clipShape(RoundedRectangle(cornerRadius: 12))
            .accessibilityElement(children: .combine)
            Text(account.account == nil ? "连接需要先验证账号和设备。" : (assembly?.isLive == true ? "真实信令已配置；连接仍需已授权的远端会话及首帧证据。" : "信令端点未配置，当前为离线回退，不伪连接。")).font(.footnote)
            Picker("本地输入偏好", selection: $inputMode) {
                Text("触控").tag("触控")
                Text("键鼠").tag("键鼠")
            }.pickerStyle(.segmented)
            Text("偏好仅在本机预览，不向远端发送事件。").font(.caption).foregroundStyle(.secondary)
        }
    }

    private func label(_ phase: RemotePresentationPhase) -> String {
        switch phase {
        case .disconnected: return "未连接"
        case .connecting: return "连接中"
        case .controlling: return "远控中"
        case .finishing: return "正在断开"
        }
    }
}

private struct IdleMetalSurface: UIViewRepresentable {
    func makeUIView(context: Context) -> MTKView {
        let view = MTKView(frame: .zero, device: MTLCreateSystemDefaultDevice())
        view.isPaused = true
        view.isOpaque = false
        view.isUserInteractionEnabled = false
        return view
    }
    func updateUIView(_ view: MTKView, context: Context) {}
}

/// Installation point for a genuine native product account/directory provider.
/// No provider is supplied by this build. Do not populate this from legacy login.
private struct NativeProductBootstrapKey: EnvironmentKey {
    static let defaultValue: ProductNativeBootstrap? = nil
}

extension EnvironmentValues {
    var nativeProductBootstrap: ProductNativeBootstrap? {
        get { self[NativeProductBootstrapKey.self] }
        set { self[NativeProductBootstrapKey.self] = newValue }
    }
}

/// Only a trusted native assembler may supply these paired views of its gateway.
@MainActor struct NativeProductComposition {
    let view: ProductNativeBootstrap
    let input: any NativeProductInput
}

enum NativeTouchAction: String, Equatable {
    case tap, key, copy, paste, double, right, scroll
    var permission: String {
        switch self {
        case .copy: return "clipboard:read-host"
        case .paste: return "clipboard:write-host"
        default: return "input"
        }
    }
}

struct NativeTouchPayload {
    var x: Double? = nil
    var y: Double? = nil
    var delta: Int? = nil
    var text: String? = nil
}

struct NativeTouchReceipt {
    let scope: ProductViewForeground.Scope
    let session: String
    let id: UUID
    let action: NativeTouchAction
    let applied: Bool
    let editable: Bool
    let text: String?
}

/// Adapter MUST verify the gateway's receipt and bind the current decoded stream
/// to its real control session; local mediaID is only a view identity, never a grant.
@MainActor protocol NativeProductInput {
    func bindInput(_ stream: ProductViewForeground.Stream) -> (any NativeTouchPort)?
}

@MainActor protocol NativeTouchPort {
    var scope: ProductViewForeground.Scope { get }
    var session: String { get }
    var mediaID: String { get }
    func permits(_ permission: String) -> Bool
    func begin(_ action: NativeTouchAction, expires: ContinuousClock.Instant) async throws -> UUID
    func finish(_ id: UUID, _ action: NativeTouchAction, _ payload: NativeTouchPayload,
                expires: ContinuousClock.Instant) async throws -> NativeTouchReceipt
}

/// Only a trusted native provider can carry an authenticated revoke notice.
@MainActor protocol NativeTouchRevocationPort: NativeTouchPort {
    func watchRevocation(_ listener: @escaping (ProductViewForeground.Scope, String, String) -> Void) -> (() -> Void)?
}

private struct NativeProductInputKey: EnvironmentKey {
    static let defaultValue: (any NativeProductInput)? = nil
}

extension EnvironmentValues {
    var nativeProductInput: (any NativeProductInput)? {
        get { self[NativeProductInputKey.self] }
        set { self[NativeProductInputKey.self] = newValue }
    }
}

@MainActor private final class NativeTouchGate {
    private let port: any NativeTouchPort
    private let scope: ProductViewForeground.Scope
    private let session: String
    private let mediaID: String
    private let validUntil: ContinuousClock.Instant
    private let alive: () -> Bool
    private var used: Set<UUID> = []
    private var valid = true
    private var running = false

    init?(_ port: any NativeTouchPort, stream: ProductViewForeground.Stream,
          alive: @escaping () -> Bool) {
        let session = port.session
        guard !session.isEmpty, session.utf8.count <= 256,
              port.scope == stream.scope, port.mediaID == stream.mediaID else { return nil }
        self.port = port
        self.scope = stream.scope
        self.session = session
        self.mediaID = stream.mediaID
        self.validUntil = stream.grantedUntil
        self.alive = alive
    }

    func invalidate() { valid = false }

    func permits(_ action: NativeTouchAction) -> Bool {
        valid && ContinuousClock().now < validUntil && alive() &&
            port.scope == scope && port.session == session && port.mediaID == mediaID &&
            port.permits(action.permission)
    }

    func perform(_ action: NativeTouchAction, _ payload: NativeTouchPayload = .init()) async -> NativeTouchReceipt? {
        guard !running, used.count < 4096, permits(action), !Task.isCancelled,
              payload.text.map({ $0.utf8.count <= 65_536 }) ?? true else { return nil }
        let expires = min(validUntil, ContinuousClock().now.advanced(by: .seconds(4)))
        running = true
        defer { running = false }
        do {
            let id = try await port.begin(action, expires: expires)
            guard !Task.isCancelled, ContinuousClock().now < expires,
                  permits(action), used.insert(id).inserted else { return nil }
            let receipt = try await port.finish(id, action, payload, expires: expires)
            guard !Task.isCancelled, ContinuousClock().now < expires, permits(action),
                  receipt.scope == scope, receipt.session == session,
                  receipt.id == id, receipt.action == action, receipt.applied,
                  receipt.text.map({ $0.utf8.count <= 65_536 }) ?? true else { return nil }
            return receipt
        } catch { return nil }
    }
}

@MainActor private final class NativeReadOnlyViewModel: ObservableObject {
    struct Picture {
        let image: UIImage
        let binding: ProductViewForeground.FrameID
        let sequence: UInt64
    }
    @Published var devices: [ProductNativeReadOnlyDevice] = []
    @Published var picture: Picture?
    @Published var message = ProductDirectoryFeedback.needsRefresh.message
    @Published private(set) var directoryFeedback: ProductDirectoryFeedback = .needsRefresh
    @Published private(set) var viewRetrySuggested = false
    @Published var busy = false
    @Published private(set) var control: NativeTouchGate?
    private var stopTouchWatch: (() -> Void)?
    private let input: (any NativeProductInput)?
    private let gateway: (any ProductNativeReadOnlyGateway)?
    private var foreground = false
    private var active: (ProductViewForeground.FrameID, ProductNativeReadOnlyChannel)?
    private var openTask, checkTask, pullTask, deadline: Task<Void,Never>?
    private var epoch = UUID()
    // Presentation only: never used to begin a connection or grant access.
    private var presentationScope: ProductViewForeground.Scope?
    var viewTarget: ProductNativeReadOnlyDevice? {
        guard foreground, waitingToShowView || picture != nil,
              let scope = presentationScope, gateway?.isCurrent(scope) == true else { return nil }
        return devices.first { $0.scope == scope }
    }
    var configured: Bool { gateway != nil }
    var waitingToShowView: Bool { busy && directoryFeedback != .checking }

    init(gateway: (any ProductNativeReadOnlyGateway)?, input: (any NativeProductInput)?) {
        self.input = input
        self.gateway = gateway.flatMap { ProductNativeWire.isTrustedOrigin($0.origin) ? $0 : nil }
    }

    private lazy var lifecycle = ProductViewForeground(contract: .productSessionV1,
        ports: gateway.map { [weak self] _ in
            ProductViewForeground.Ports(
                current: { [weak self] scope in self?.gateway?.isCurrent(scope) == true },
                revalidate: { [weak self] id, scope in self?.validate(id, scope) },
                openReadOnly: { [weak self] id, scope, proof in self?.open(scope, resume: (id,proof)) },
                cancel: { [weak self] _ in self?.killOperations() },
                retire: { [weak self] frame in self?.retire(frame) },
                clear: { [weak self] in self?.picture = nil })
        })

    func enterForeground() {
        guard !foreground else { return }
        foreground = true
        lifecycle.enterForeground()
        if lifecycle.phase == .idle && picture == nil && busy == false {
            if devices.contains(where: { gateway?.isCurrent($0.scope) != true }) {
                retireStaleDirectory()
                return
            }
            message = configured ? directoryFeedback.message : "原生只读服务尚未接入，不会改用旧连接。"
        }
    }

    func enterBackground() {
        guard foreground else { return }
        foreground = false
        if stopTouchWatch != nil { stop(.explicit); return }
        dropControl()
        killOperations()
        lifecycle.enterBackground()
        busy = false
        directoryFeedback = directoryFeedback.endingCheck(.interrupted)
        if lifecycle.phase != .suspended { gateway?.invalidateIntent() }
        message = lifecycle.phase == .suspended ? "画面已暂停。" : "当前没有可恢复的画面。"
    }

    func stop(_ reason: ProductViewForeground.Stop = .explicit) {
        let wasCheckingDirectory = directoryFeedback == .checking
        let wasWaitingForView = waitingToShowView
        dropControl()
        killOperations()
        gateway?.invalidateIntent()
        lifecycle.stop(reason)
        busy = false
        switch reason {
        case .logout, .revoked:
            devices = []
            directoryFeedback = .needsRefresh
        default:
            directoryFeedback = directoryFeedback.endingCheck(.interrupted)
        }
        if wasCheckingDirectory && directoryFeedback == .interrupted {
            message = directoryFeedback.message
        } else if case .explicit = reason, wasWaitingForView {
            message = "已取消查看。此操作不会撤销设备授权，也不会自动重新连接。可手动选择设备。"
        } else if case .revoked = reason {
            message = "原设备授权已失效。已清除此处的画面和列表，不代表设备已删除或解绑。请重新核对设备：点“\(directoryFeedback.refreshTitle)”，不会自动打开旧画面。"
        } else if case .explicit = reason {
            message = "查看已停止。此操作不会撤销设备授权，也不会自动重新连接。"
        } else {
            message = "查看已停止。"
        }
    }

    func cancelDirectoryRefresh() {
        guard directoryFeedback == .checking else { return }
        killOperations()
        gateway?.invalidateIntent()
        busy = false
        directoryFeedback = directoryFeedback.endingCheck(.cancelled)
        message = directoryFeedback.message
    }

    func refreshDevices() {
        guard let gateway, foreground, !busy, lifecycle.phase == .idle else { return }
        killOperations()
        let ticket = epoch
        busy = true
        devices = []
        directoryFeedback = .checking
        message = directoryFeedback.message
        checkTask = Task { [weak self] in
            do {
                let list = try await gateway.verifiedDevices()
                guard let self, self.epoch == ticket, self.foreground, !Task.isCancelled else { return }
                let clean = list.filter { !$0.label.isEmpty && $0.label.utf8.count <= 512 && gateway.isCurrent($0.scope) }
                guard Set(clean.map(\.id)).count == clean.count else { throw ProductNativeWire.Failure.notAdmitted }
                self.deadline?.cancel(); self.deadline = nil
                self.devices = clean
                self.directoryFeedback = .afterVerifiedDirectory(count: clean.count)
                self.message = self.directoryFeedback.message
                self.busy = false
            } catch {
                guard let self, self.epoch == ticket, self.foreground, !Task.isCancelled else { return }
                self.deadline?.cancel(); self.deadline = nil
                self.devices = []
                self.directoryFeedback = .afterDirectoryFailure(error)
                self.message = self.directoryFeedback.message
                self.busy = false
            }
        }
        armDeadline(nil, ticket: ticket, operation: .directory)
    }

    func pick(_ device: ProductNativeReadOnlyDevice) {
        guard foreground, !busy, devices.contains(device), lifecycle.phase == .idle else { return }
        guard gateway?.isCurrent(device.scope) == true else {
            retireStaleDirectory()
            return
        }
        open(device.scope,resume:nil)
    }

    private func retireStaleDirectory() {
        devices = []
        directoryFeedback = .needsRefresh
        viewRetrySuggested = false
        message = "当前账号的设备核对状态已变化，旧列表已隐藏，不代表设备已删除或解绑。请点“\(directoryFeedback.refreshTitle)”重新核对，不会自动连接。"
    }

    private func validate(_ id: UUID, _ scope: ProductViewForeground.Scope) {
        guard let gateway, foreground else { lifecycle.didFail(id); return }
        let ticket = epoch
        presentationScope = scope
        busy = true
        message = "正在重新核对原设备的只读权限…"
        checkTask = Task { [weak self] in
            let lease = try? await gateway.revalidate(scope)
            guard let self, self.epoch == ticket, !Task.isCancelled else { return }
            self.lifecycle.didRevalidate(id,lease:lease)
            if self.lifecycle.phase == .idle { self.failMessage(.resumeView) }
        }
        armDeadline(id, ticket:ticket, operation: .resumeView)
    }

    private func open(_ scope: ProductViewForeground.Scope, resume: (UUID,ProductViewForeground.Proof)?) {
        viewRetrySuggested = false
        let operation: ProductDirectoryFeedback.Operation = resume == nil ? .initialView : .resumeView
        guard let gateway, foreground, gateway.isCurrent(scope) else {
            if let id = resume?.0 { lifecycle.didFail(id) }
            failMessage(operation)
            return
        }
        let ticket = epoch
        presentationScope = scope
        busy = true
        message = resume == nil ? "正在打开只读连接…" : "正在切回同一设备…"
        openTask = Task { [weak self] in
            do {
                let channel = try await gateway.open(scope,continuity:resume?.1)
                guard let self, self.epoch == ticket, self.foreground, !Task.isCancelled else {
                    channel.close()
                    return
                }
                guard channel.receipt.scope == scope, gateway.isCurrent(scope) else {
                    channel.close()
                    if let id = resume?.0 { self.lifecycle.didFail(id) }
                    self.failMessage(operation)
                    return
                }
                let binding: ProductViewForeground.FrameID?
                if let id = resume?.0 { binding = self.lifecycle.didOpenReadOnly(id,stream:channel.receipt) }
                else { binding = self.lifecycle.admitExplicitView(channel.receipt) }
                guard let binding else { channel.close(); self.failMessage(operation); return }
                self.receive(channel,binding,operation:operation)
            } catch {
                guard let self, self.epoch == ticket else { return }
                if let id = resume?.0 { self.lifecycle.didFail(id) }
                self.failMessage(operation, error: error)
            }
        }
        armDeadline(resume?.0,ticket:ticket,operation:operation)
    }

    private func receive(_ channel: ProductNativeReadOnlyChannel, _ id: ProductViewForeground.FrameID,
                         operation: ProductDirectoryFeedback.Operation) {
        active = (id,channel)
        message = "等待新解码画面…"
        armDeadline(id.attempt,ticket:epoch,operation:operation, waitingForFirstFrame: true)
        pullTask = Task { [weak self] in
            var decoder = ProductNativeWire.Decoder()
            do {
                for try await packet in channel.bytes {
                    guard let self, self.active?.0 == id, self.foreground, !Task.isCancelled,
                          channel.receipt.grantedUntil > ContinuousClock().now,
                          self.gateway?.isCurrent(channel.receipt.scope) == true else {
                        channel.close()
                        if self?.active?.0 == id { self?.stop(.revoked) }
                        return
                    }
                    for frame in try decoder.append(packet) {
                        guard let image = Self.decode(frame) else { throw ProductNativeWire.Failure.malformed }
                        self.picture = Picture(image:image,binding:id,sequence:frame.sequence)
                    }
                }
                try decoder.finish()
            } catch { }
            guard let self, self.active?.0 == id else { channel.close(); return }
            let showedFrame = self.lifecycle.phase == .viewing
            self.lifecycle.didFail(id.attempt)
            self.failMessage(operation, streamEndedAfterFrame: showedFrame)
        }
    }

    func canPresent(_ id: ProductViewForeground.FrameID) -> Bool {
        guard let active, active.0 == id, foreground else { return false }
        return active.1.receipt.grantedUntil > ContinuousClock().now &&
            gateway?.isCurrent(active.1.receipt.scope) == true
    }

    func onSurface(_ id: ProductViewForeground.FrameID, sequence: UInt64) {
        guard canPresent(id), picture?.sequence == sequence else { return }
        if lifecycle.didPresentDecodedFrame(id,sequence:sequence) {
            deadline?.cancel(); deadline = nil
            busy = false
            message = "正在查看（只读）"
            if let stream = active?.1.receipt,
               let port = input?.bindInput(stream) as? any NativeTouchRevocationPort,
               let gate = NativeTouchGate(port, stream: stream, alive: { [weak self] in self?.canPresent(id) == true }) {
                let scope = stream.scope, session = port.session, media = stream.mediaID
                let watch = port.watchRevocation { [weak self] gotScope, gotSession, gotMedia in
                    guard gotScope == scope, gotSession == session, gotMedia == media,
                          let self, self.active?.0 == id else { return }
                    self.stop(.revoked)
                }
                if let watch, canPresent(id) {
                    stopTouchWatch = watch
                    control = gate
                } else {
                    watch?()
                    gate.invalidate()
                }
            }
        }
    }

    private func armDeadline(_ id: UUID?, ticket: UUID, operation: ProductDirectoryFeedback.Operation,
                             waitingForFirstFrame: Bool = false) {
        deadline?.cancel()
        deadline = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(8)) } catch { return }
            guard let self, self.epoch == ticket, self.busy else { return }
            if let id { self.lifecycle.didFail(id) }
            self.killOperations()
            self.failMessage(operation, error: URLError(.timedOut), firstFrameTimedOut: waitingForFirstFrame)
        }
    }

    private func failMessage(_ operation: ProductDirectoryFeedback.Operation, error: (any Error)? = nil,
                             streamEndedAfterFrame: Bool? = nil, firstFrameTimedOut: Bool = false) {
        presentationScope = nil
        gateway?.invalidateIntent()
        deadline?.cancel(); deadline = nil
        busy = false
        if case .directory = operation {
            directoryFeedback = error.map(ProductDirectoryFeedback.afterDirectoryFailure) ?? .timedOut
        }
        if firstFrameTimedOut {
            message = ProductDirectoryFeedback.firstFrameTimeoutMessage
        } else if let showedFrame = streamEndedAfterFrame {
            message = ProductDirectoryFeedback.streamEndMessage(showedFrame: showedFrame)
        } else {
            message = error.map { operation.failureMessage(for: $0) } ?? operation.failureMessage
        }
        viewRetrySuggested = operation != .directory
    }

    private func killOperations() {
        // Callers own the terminal directory state; cancel only the outstanding work.
        viewRetrySuggested = false
        presentationScope = nil
        epoch = UUID()
        openTask?.cancel(); checkTask?.cancel(); deadline?.cancel()
        openTask = nil; checkTask = nil; deadline = nil
    }

    private func dropControl() {
        control?.invalidate()
        control = nil
        let detach = stopTouchWatch
        stopTouchWatch = nil
        detach?()
    }

    private func retire(_ id: ProductViewForeground.FrameID) {
        guard let current = active, current.0 == id else { return }
        dropControl()
        active = nil
        pullTask?.cancel(); pullTask = nil
        current.1.close()
    }

    private static func decode(_ frame: ProductNativeWire.Frame) -> UIImage? {
        guard let bytes = CGDataProvider(data:frame.rgba as CFData),
              let img = CGImage(width:frame.width,height:frame.height,bitsPerComponent:8,bitsPerPixel:32,
                                bytesPerRow:frame.width*4,space:CGColorSpaceCreateDeviceRGB(),
                                bitmapInfo:CGBitmapInfo(rawValue:CGImageAlphaInfo.last.rawValue),
                                provider:bytes,decode:nil,shouldInterpolate:false,intent:.defaultIntent)
        else { return nil }
        return UIImage(cgImage:img)
    }
}

@MainActor private struct NativeReadOnlyPanel: View {
    private static let firstFrameWaitNote = "画面尚未显示，可随时取消。"
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.colorSchemeContrast) private var colorSchemeContrast
    @Environment(\.scenePhase) private var scene
    @Environment(\.scrollToDirectoryTop) private var scrollToDirectoryTop
    @EnvironmentObject private var account: AccountPresentation
    @StateObject private var model: NativeReadOnlyViewModel
    @State private var showAllDeviceIDControls = false
    @State private var copiedHelpAddress: URL? = nil
    @State private var expandedHelpAddresses: Set<URL> = []
    @AccessibilityFocusState private var manualHelpHeadingFocus: URL?
    @AccessibilityFocusState(for: .voiceOver) private var directoryCancelFocused: Bool
    @AccessibilityFocusState(for: .voiceOver) private var directoryRetryFocused: Bool
    @State private var returnFocusAfterDirectoryCancel = false

    let openAccount: (() -> Void)?

    init(gateway: (any ProductNativeReadOnlyGateway)?, input: (any NativeProductInput)?,
         openAccount: (() -> Void)?) {
        self.openAccount = openAccount
        _model = StateObject(wrappedValue: NativeReadOnlyViewModel(gateway:gateway, input:input))
    }

    var body: some View {
        VStack(alignment:.leading,spacing:14) {
            Text("远程查看（只读）").font(.system(.title3, design: .serif).weight(.semibold)).accessibilityAddTraits(.isHeader)
                .id(NativeDirectoryTopAnchor.header)
            if !model.configured {
                Text("当前版本尚未接入 QFCore 原生查看服务，不会尝试连接或退回旧通道。AI 桥接尚未开放。")
                    .font(.subheadline).lineSpacing(2).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                if let openAccount {
                    Button(action: openAccount) {
                        directoryActionLabel("前往账号帮助")
                    }
                    .buttonStyle(.bordered)
                    .accessibilityHint("此入口不会登录、绑定设备或开启连接。")
                }
                if let releaseStatus = URL(string: "https://qfremote.top/download/#apple") {
                    Link(destination: releaseStatus) {
                        directoryActionLabel("查看 Apple 端发布状态（官网）")
                    }
                    .buttonStyle(.bordered)
                    manualHelpAddress(releaseStatus, copyTitle: "复制 Apple 端发布状态地址",
                                      disclosureTitle: "手动查看 Apple 端发布地址")
                }
                if let updateGuide = URL(string: "https://qfremote.top/download/#upgrade-apple") {
                    Link(destination: updateGuide) {
                        directoryActionLabel("查看 Apple 更新与续签排查")
                    }
                    .buttonStyle(.bordered)
                    .accessibilityHint("只查看官网说明，不会安装、续签或更新。")
                    manualHelpAddress(updateGuide, copyTitle: "复制 Apple 更新与续签排查地址",
                                      disclosureTitle: "手动查看 Apple 更新与续签排查地址")
                }
                apiPreviewHelp
                if let help = AccountWebDestination.feedback.url {
                    officialHelp(help)
                }
            } else {
                Text(model.message).font(.subheadline).lineSpacing(2).foregroundStyle(.secondary)
                if model.directoryFeedback == .checking {
                    ProgressView().accessibilityHidden(true)
                    Button(role: .cancel) {
                        returnFocusAfterDirectoryCancel = scene == .active && directoryCancelFocused
                        model.cancelDirectoryRefresh()
                    } label: {
                        directoryActionLabel("停止核对设备")
                    }
                    .buttonStyle(.bordered)
                    .accessibilityFocused($directoryCancelFocused)
                } else if model.busy || model.picture != nil {
                    Button(role: .cancel) { model.stop() } label: {
                        directoryActionLabel(model.waitingToShowView ? "取消查看" : "停止查看")
                    }
                    .buttonStyle(.bordered)
                    .overlay {
                        if colorSchemeContrast == .increased {
                            RoundedRectangle(cornerRadius: 10)
                                .strokeBorder(Color.primary, lineWidth: 2)
                                .allowsHitTesting(false)
                                .accessibilityHidden(true)
                        }
                    }
                    .accessibilityHint(model.waitingToShowView ? Text(verbatim: Self.firstFrameWaitNote) : Text(""))
                    if model.waitingToShowView {
                        Text(Self.firstFrameWaitNote)
                            .font(.footnote).foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityHidden(true)
                    }
                } else {
                    if scene == .active, let hint = model.directoryFeedback.emptyNextStep {
                        Text(verbatim: hint)
                            .font(.footnote).foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                        if let guide = model.directoryFeedback.firstDeviceGuideURL {
                            Text("3.0 自助登记暂未开放。开放后由设备拥有者自行选择权限，不需要站长审批。此页不会登记设备。")
                                .font(.footnote).foregroundStyle(.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                            Link(destination: guide) {
                                directoryActionLabel("查看官方接入指南")
                            }
                            .buttonStyle(.bordered)
                            manualHelpAddress(guide, copyTitle: "复制接入指南地址")
                        }
                    }
                    if model.viewRetrySuggested {
                        directoryRefreshButton(title: ProductDirectoryFeedback.viewRetryTitle)
                            .accessibilityHint("只核对设备列表，不会自动重开画面。")
                    } else {
                        directoryRefreshButton(title: model.directoryFeedback.refreshTitle)
                        .accessibilityHint(Text(verbatim: model.directoryFeedback.retryAccessibilityHint ?? ""))
                            .accessibilityFocused($directoryRetryFocused)
                            .onAppear {
                                let restore = returnFocusAfterDirectoryCancel
                                returnFocusAfterDirectoryCancel = false
                                if restore && scene == .active && model.directoryFeedback == .cancelled {
                                    directoryRetryFocused = true
                                }
                            }
                    }
                    if scene == .active,
                       let guide = model.directoryFeedback.directoryFailureGuideURL
                       ?? model.directoryFeedback.directoryStoppedGuideURL {
                        Link(destination: guide) {
                            directoryActionLabel("查看设备目录排查说明")
                        }
                        .buttonStyle(.bordered)
                        .accessibilityHint("只打开官网说明，不会重新连接或提交反馈。")
                        manualHelpAddress(guide, copyTitle: "复制设备目录排查地址",
                                          disclosureTitle: "手动查看设备目录排查地址")
                        if let networkGuide = URL(string: "https://qfremote.top/help/#network-recovery") {
                            Link(destination: networkGuide) {
                                directoryActionLabel("查看断网恢复排查")
                            }
                            .buttonStyle(.bordered)
                            .accessibilityHint("只查看说明，不会重新连接或修改权限。")
                            manualHelpAddress(networkGuide, copyTitle: "复制断网恢复排查地址",
                                              disclosureTitle: "手动查看断网恢复排查地址")
                        }
                        Button { scrollToDirectoryTop() } label: {
                            directoryActionLabel("回到设备列表开头")
                        }
                        .buttonStyle(.bordered)
                        .accessibilityHint("只返回设备核对状态，不会刷新或开启查看。")
                    }
                    if !model.devices.isEmpty {
                        verifiedDeviceDirectory
                    }
                    if scene == .active && model.devices.count >= 8 {
                        directoryRefreshButton(title: "重新核对上述设备")
                            .accessibilityHint("只刷新设备列表，不会开启查看。")
                    }
                    if scene == .active && model.devices.count >= 8 {
                        Button { scrollToDirectoryTop() } label: {
                            directoryActionLabel("回到设备列表开头")
                        }
                        .buttonStyle(.bordered)
                        .accessibilityHint("只滚动，不会刷新或开启查看。")
                    }
                    if scene == .active { apiPreviewHelp }
                }
                if scene == .active, let target = model.viewTarget {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("所选设备").font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
                        Text(verbatim: target.label).font(.body.weight(.semibold))
                        Text(verbatim: "设备编号：\(target.id)").font(.footnote.monospaced())
                            .foregroundStyle(.secondary)
                    }
                    .lineLimit(nil)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityElement(children: .combine)
                    .accessibilityAddTraits(.isHeader)
                }
                if scene == .active, let picture = model.picture, model.canPresent(picture.binding) {
                    if let gate = model.control {
                        NativeTouchSurface(picture:picture, presented:model.onSurface, gate:gate)
                            .id(ObjectIdentifier(gate))
                            .id(picture.binding.attempt)
                    } else {
                        NativeReadOnlyImage(picture:picture, presented:model.onSurface)
                            .frame(minHeight:160).accessibilityLabel("远程电脑只读画面")
                    }
                }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(surface(.calmSurface), in: RoundedRectangle(cornerRadius: CGFloat(QFDesignTokens.calmCardRadius)))
        .overlay {
            RoundedRectangle(cornerRadius: CGFloat(QFDesignTokens.calmCardRadius))
                .strokeBorder(surface(.calmLine), lineWidth: 1)
                .allowsHitTesting(false)
        }
        .onAppear { if scene == .active { model.enterForeground() } }
        .onChange(of:scene) { next in
            if next != .active {
                showAllDeviceIDControls = false
                returnFocusAfterDirectoryCancel = false
                model.enterBackground()
            } else {
                model.enterForeground()
            }
        }
        .onChange(of: model.directoryFeedback) { next in
            guard scene == .active, UIAccessibility.isVoiceOverRunning,
                  let announcement = next.accessibilityAnnouncement else { return }
            UIAccessibility.post(notification: .announcement, argument: announcement)
        }
        .onChange(of: model.viewRetrySuggested) { retry in
            guard retry, scene == .active, UIAccessibility.isVoiceOverRunning else { return }
            UIAccessibility.post(notification: .announcement, argument: model.message)
        }
        .onChange(of: model.busy) { if $0 { showAllDeviceIDControls = false } }
        .onChange(of:account.busy) {
            if $0 {
                showAllDeviceIDControls = false
                model.stop(.logout)
            }
        }
        .onDisappear {
            showAllDeviceIDControls = false
            returnFocusAfterDirectoryCancel = false
            model.stop()
        }
    }

    private var verifiedDeviceDirectory: some View {
        let duplicateNames = ProductDirectoryFeedback.similarNameKeys(model.devices.map(\.label))
        return VStack(alignment: .leading, spacing: 14) {
            Text("已核对的设备")
                .font(.headline)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            Text("当前显示 \(model.devices.count) 台，不是账号设备总数，也不代表套餐名额。")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if !duplicateNames.isEmpty {
                Text(verbatim: ProductDirectoryFeedback.sameNameHint)
                    .font(.footnote).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Toggle("为所有设备显示编号核对入口", isOn: $showAllDeviceIDControls)
                .tint(surface(.workAccent))
                .accessibilityHint("只显示编号核对入口，不会连接设备或复制编号。")
            ForEach(model.devices) { device in
                let row = ProductDirectoryFeedback.deviceRow(name: device.label, id: device.id)
                let hasSimilarName = duplicateNames.contains(ProductDirectoryFeedback.deviceNameKey(device.label))
                VStack(alignment: .leading, spacing: 4) {
                    Button { model.pick(device) } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(verbatim: row.action).font(.body.weight(.semibold))
                            Text(verbatim: row.identifier).font(.footnote.monospaced())
                                .foregroundStyle(.secondary)
                            if hasSimilarName {
                                Text("名称相近，请核对设备编号。")
                                    .font(.footnote).foregroundStyle(.secondary)
                            }
                        }
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .accessibilityLabel(Text(verbatim: row.accessibilityLabel))
                    .accessibilityHint(hasSimilarName ? Text("名称相近，请核对设备编号。") : Text(""))
                    if hasSimilarName || showAllDeviceIDControls {
                        DisclosureGroup {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(verbatim: device.id)
                                    .font(.footnote.monospaced())
                                    .textSelection(.enabled)
                                    .environment(\.layoutDirection, .leftToRight)
                                    .fixedSize(horizontal: false, vertical: true)
                                Text("长按编号可手动复制，不会连接设备。不要公开分享设备编号。")
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                        } label: {
                            Text("核对或复制编号")
                                .accessibilityLabel(Text(verbatim: row.idDisclosureAccessibilityLabel))
                        }
                        .accessibilityHint("只展开完整编号，不会连接设备。")
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder private var apiPreviewHelp: some View {
        if let apiPreview = URL(string: "https://qfremote.top/help/#api-manual-preview") {
            Link(destination: apiPreview) {
                directoryActionLabel("查看 API 预览说明（官网）")
            }
            .buttonStyle(.bordered)
            .accessibilityHint("只查看说明，不生成密钥或连接设备。")
            Text("这是官网说明，不是下载按钮。浏览器未打开时，可展开下方地址手动打开。")
                .font(.footnote).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            manualHelpAddress(apiPreview, copyTitle: "复制 API 预览说明地址",
                              disclosureTitle: "手动查看 API 预览说明地址")
        }
    }

    private func directoryRefreshButton(title: String) -> some View {
        Button { model.refreshDevices() } label: {
            directoryActionLabel(title)
        }
        .buttonStyle(.bordered)
        .tint(surface(.workAccent))
    }

    private func officialHelp(_ feedbackHelp: URL) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("官网反馈表单暂未开放，可先查看官方求助与反馈说明。只打开说明，不会提交反馈或发送日志。公开论坛不能代替私密反馈；不要发账号、订单凭证或完整密钥。")
                .font(.footnote).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            Text("先在本机只记版本、时间和复现步骤。截图非必需；确有需要时，先遮住账号、设备编号和远程画面。另存处理后的副本，重新打开确认只剩相关提示；不要发送原图。无法确认截图已脱敏时，改用文字描述，不附图。")
                .font(.footnote).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            FeedbackLocalVersionNote()
            Link(destination: feedbackHelp) {
                directoryActionLabel("查看官方反馈说明")
            }
            .buttonStyle(.bordered)
            manualHelpAddress(feedbackHelp, copyTitle: "复制帮助地址")
            if let checklist = AccountWebDestination.feedbackChecklistURL {
                manualHelpAddress(checklist, copyTitle: "复制脱敏清单地址",
                                  disclosureTitle: "查看脱敏清单地址")
            }
            if let permissionGuide = URL(string: "https://qfremote.top/help/#stop-or-revoke") {
                Link(destination: permissionGuide) {
                    directoryActionLabel("查看停止查看与撤销授权说明")
                }
                .buttonStyle(.bordered)
                .accessibilityHint("只查看说明，不会修改设备权限。")
                manualHelpAddress(permissionGuide, copyTitle: "复制停止查看与撤销授权说明地址",
                                  disclosureTitle: "手动查看停止查看与撤销授权说明地址")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func manualHelpAddress(_ url: URL, copyTitle: String,
                                   disclosureTitle: String = "浏览器打不开？") -> some View {
        let expansion = Binding(
            get: { expandedHelpAddresses.contains(url) },
            set: { expanded in
                if expanded {
                    expandedHelpAddresses.insert(url)
                } else {
                    expandedHelpAddresses.remove(url)
                    if copiedHelpAddress == url { copiedHelpAddress = nil }
                }
            }
        )
        return DisclosureGroup(isExpanded: expansion) {
            VStack(alignment: .leading, spacing: 6) {
                Text("可复制下方地址，再粘贴到浏览器地址栏。")
                    .font(.footnote).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                Text(verbatim: url.absoluteString)
                    .font(.footnote)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                Button {
                    UIPasteboard.general.setItems(
                        [[UTType.plainText.identifier: url.absoluteString]],
                        options: [.localOnly: true]
                    )
                    copiedHelpAddress = url
                    if UIAccessibility.isVoiceOverRunning {
                        UIAccessibility.post(notification: .announcement, argument: "已请求复制官方地址。")
                    }
                } label: {
                    directoryActionLabel(copyTitle)
                }
                .buttonStyle(.bordered)
                if copiedHelpAddress == url {
                    Text("已请求复制官方地址。")
                        .font(.footnote).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Button {
                    expansion.wrappedValue = false
                    if UIAccessibility.isVoiceOverRunning {
                        manualHelpHeadingFocus = url
                    }
                } label: {
                    directoryActionLabel("收起地址")
                        .accessibilityLabel(Text(verbatim: copyTitle.replacingOccurrences(of: "复制", with: "收起", options: .anchored)))
                }
                .buttonStyle(.bordered)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, 6)
        } label: {
            directoryActionLabel(disclosureTitle)
                .accessibilityFocused($manualHelpHeadingFocus, equals: url)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onDisappear {
            expandedHelpAddresses.remove(url)
            if copiedHelpAddress == url { copiedHelpAddress = nil }
            if manualHelpHeadingFocus == url { manualHelpHeadingFocus = nil }
        }
    }

    private func directoryActionLabel(_ title: String) -> some View {
        Text(verbatim: title)
            .font(.subheadline.weight(.semibold))
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
    }

    private func surface(_ key: QFDesignTokens.ColorKey) -> Color {
        let rgb = QFDesignTokens.rgb(key, dark: colorScheme == .dark)
        return Color(red: Double((rgb >> 16) & 255) / 255,
                     green: Double((rgb >> 8) & 255) / 255,
                     blue: Double(rgb & 255) / 255)
    }

}

@MainActor private struct NativeReadOnlyImage: UIViewRepresentable {
    let picture: NativeReadOnlyViewModel.Picture
    let presented: (ProductViewForeground.FrameID, UInt64) -> Void
    var touch: ((NativeTouchAction, NativeTouchPayload) -> Void)? = nil

    final class Surface: UIImageView {
        var notify: (() -> Void)?
        var touch: ((NativeTouchAction, NativeTouchPayload) -> Void)?
        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window != nil { notify?() }
        }

        func addTouchGestures() {
            let one = UITapGestureRecognizer(target:self, action:#selector(tapped(_:)))
            let twice = UITapGestureRecognizer(target:self, action:#selector(doubleTapped(_:)))
            twice.numberOfTapsRequired = 2
            let hold = UILongPressGestureRecognizer(target:self, action:#selector(held(_:)))
            let pan = UIPanGestureRecognizer(target:self, action:#selector(scrolled(_:)))
            pan.maximumNumberOfTouches = 1
            one.require(toFail: twice)
            one.require(toFail: hold)
            one.require(toFail: pan)
            twice.require(toFail: hold)
            twice.require(toFail: pan)
            let gestures: [UIGestureRecognizer] = [one, twice, hold, pan]
            gestures.forEach { addGestureRecognizer($0) }
        }

        @objc private func tapped(_ g: UITapGestureRecognizer) { emit(.tap, at:g.location(in:self)) }
        @objc private func doubleTapped(_ g: UITapGestureRecognizer) { emit(.double, at:g.location(in:self)) }
        @objc private func held(_ g: UILongPressGestureRecognizer) {
            if g.state == .began { emit(.right, at:g.location(in:self)) }
        }
        @objc private func scrolled(_ g: UIPanGestureRecognizer) {
            let delta = g.translation(in:self)
            guard g.state == .ended, abs(delta.y) >= 12, abs(delta.y) > abs(delta.x) else { return }
            let point = g.location(in:self)
            emit(.scroll, at:CGPoint(x:point.x-delta.x,y:point.y-delta.y),
                 delta: Int(max(-640,min(640,-delta.y)).rounded()))
        }

        private func emit(_ action: NativeTouchAction, at point: CGPoint, delta: Int? = nil) {
            guard window != nil, let pixels = image?.size,
                  pixels.width > 0, pixels.height > 0, bounds.width > 0, bounds.height > 0 else { return }
            let scale = min(bounds.width/pixels.width,bounds.height/pixels.height)
            let width = pixels.width*scale, height = pixels.height*scale
            let x = Double((point.x-bounds.midX+width/2)/width)
            let y = Double((point.y-bounds.midY+height/2)/height)
            guard (0...1).contains(x), (0...1).contains(y) else { return }
            touch?(action,.init(x:x,y:y,delta:delta))
        }
    }

    func makeUIView(context: Context) -> Surface {
        let view = Surface(frame:.zero)
        view.contentMode = .scaleAspectFit
        view.addTouchGestures()
        view.isUserInteractionEnabled = false
        return view
    }

    func updateUIView(_ view: Surface, context: Context) {
        view.touch = touch
        view.isUserInteractionEnabled = touch != nil
        view.image = picture.image
        view.notify = { [weak view] in
            Task { @MainActor in
                guard let view, view.window != nil, view.image === picture.image else { return }
                presented(picture.binding,picture.sequence) // fresh CGImage handed to the attached surface
            }
        }
        if view.window != nil { view.notify?() }
    }

    static func dismantleUIView(_ view: Surface, coordinator: ()) {
        view.notify = nil
        view.touch = nil
        view.image = nil
    }
}


private struct NativeTouchScopePresentation: Equatable {
    private(set) var key = true
    private(set) var copy = true
    private(set) var paste = true

    var hasVisibleScope: Bool { key || copy || paste }

    mutating func narrow(key: Bool, copy: Bool, paste: Bool) {
        self.key = self.key && key
        self.copy = self.copy && copy
        self.paste = self.paste && paste
    }
}

@MainActor private struct NativeTouchSurface: View {
    let picture: NativeReadOnlyViewModel.Picture
    let presented: (ProductViewForeground.FrameID, UInt64) -> Void
    let gate: NativeTouchGate
    @State private var text = ""
    @State private var status = "操作由远端确认"
    @State private var task: Task<Void,Never>?
    @State private var timeoutTask: Task<Void,Never>?
    @FocusState private var keyboard: Bool
    @State private var scopes = NativeTouchScopePresentation()

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            NativeReadOnlyImage(picture:picture, presented:presented, touch:send)
                .frame(minHeight:160).accessibilityLabel("远程电脑画面")
            if scopes.key && gate.permits(.key) {
                Button { if refreshTypingPermission() { keyboard = true } } label: { actionLabel("手动键盘") }
                TextField("输入要发往电脑的文字", text:$text)
                    .focused($keyboard)
                    .autocorrectionDisabled()
                    .onTapGesture { _ = refreshTypingPermission() }
                    .onChange(of: text) { _ in _ = refreshTypingPermission() }
                    .onSubmit {
                        let value = text
                        if !value.isEmpty { send(.key,.init(text:value)) }
                    }
            }
            if scopes.copy && gate.permits(.copy) { Button { send(.copy,.init()) } label: { actionLabel("从电脑复制") } }
            if scopes.paste && gate.permits(.paste) {
                Button {
                    guard task == nil, gate.permits(.paste), let value = UIPasteboard.general.string else { return }
                    send(.paste,.init(text:value))
                } label: { actionLabel("粘贴到电脑") }
                .disabled(task != nil)
            }
            Text(status).font(.caption)
        }
        .task(id: ObjectIdentifier(gate)) { @MainActor in
            while !Task.isCancelled && refreshScopes() {
                do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
            }
        }
        .onDisappear {
            keyboard = false; text = ""
            timeoutTask?.cancel(); task?.cancel()
        }
    }

    private func actionLabel(_ title: LocalizedStringKey) -> some View {
        Text(title).frame(minWidth:44,minHeight:44,alignment:.leading)
            .contentShape(Rectangle())
    }

    @discardableResult
    private func refreshScopes() -> Bool {
        var updated = scopes
        updated.narrow(key: gate.permits(.key), copy: gate.permits(.copy), paste: gate.permits(.paste))
        if updated != scopes { scopes = updated }
        if !updated.key {
            keyboard = false
            if !text.isEmpty { text = "" }
        }
        return updated.hasVisibleScope
    }

    private func refreshTypingPermission() -> Bool {
        refreshScopes()
        return scopes.key && gate.permits(.key)
    }

    private func send(_ action: NativeTouchAction, _ payload: NativeTouchPayload) {
        if action == .key && !refreshTypingPermission() { return }
        guard task == nil, gate.permits(action) else { return }
        status = "等待宿主回执…"
        task = Task { @MainActor in
            defer { timeoutTask?.cancel(); timeoutTask = nil; task = nil }
            let receipt = await gate.perform(action,payload)
            guard !Task.isCancelled, gate.permits(action) else { return }
            guard let receipt else { status = "未确认操作已送达"; return }
            status = "宿主已确认"
            if action == .tap { keyboard = receipt.editable == true && refreshTypingPermission() }
            if action == .key, text == payload.text { text = "" }
            if action == .copy, let value = receipt.text {
                UIPasteboard.general.setItems([[UTType.utf8PlainText.identifier: value]],
                    options:[.localOnly:true, .expirationDate:Date().addingTimeInterval(120)])
            }
        }
        timeoutTask = Task { @MainActor in
            do { try await Task.sleep(for: .seconds(4)) } catch { return }
            guard !Task.isCancelled, task != nil else { return }
            status = "未确认操作已送达"
            task?.cancel()
        }
    }
}
