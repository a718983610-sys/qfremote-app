import SwiftUI
import UIKit
import MetalKit
import QFRemoteAppleRemoteCore
import AppleClientServices

struct RemotePanel: View {
    let assembly: LiveRemoteAssembly?
    @State private var inputMode = "触控"
    @EnvironmentObject private var account: AccountPresentation
    @Environment(\.nativeProductBootstrap) private var productBootstrap

    @ViewBuilder var body: some View {
        let contract = ProductSessionContract.bundled
        if contract.permitsLegacyRemoteFlow {
            legacyPreview
        } else if contract == .productSessionV1 {
            NativeReadOnlyPanel(gateway: productBootstrap?.gateway)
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

@MainActor private final class NativeReadOnlyViewModel: ObservableObject {
    struct Picture {
        let image: UIImage
        let binding: ProductViewForeground.FrameID
        let sequence: UInt64
    }
    @Published var devices: [ProductNativeReadOnlyDevice] = []
    @Published var picture: Picture?
    @Published var message = "先刷新已验证设备，再选一台查看。"
    @Published var busy = false
    private let gateway: (any ProductNativeReadOnlyGateway)?
    private var foreground = false
    private var active: (ProductViewForeground.FrameID, ProductNativeReadOnlyChannel)?
    private var openTask, checkTask, pullTask, deadline: Task<Void,Never>?
    private var epoch = UUID()
    var configured: Bool { gateway != nil }

    init(gateway: (any ProductNativeReadOnlyGateway)?) {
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
            message = configured ? "选择已验证设备查看。" : "原生只读服务尚未接入，不会改用旧连接。"
        }
    }

    func enterBackground() {
        guard foreground else { return }
        foreground = false
        killOperations()
        lifecycle.enterBackground()
        busy = false
        if lifecycle.phase != .suspended { gateway?.invalidateIntent() }
        message = lifecycle.phase == .suspended ? "画面已暂停。" : "当前没有可恢复的画面。"
    }

    func stop(_ reason: ProductViewForeground.Stop = .explicit) {
        killOperations()
        gateway?.invalidateIntent()
        lifecycle.stop(reason)
        busy = false
        switch reason { case .logout, .revoked: devices = []; default: break }
        message = "查看已停止。"
    }

    func refreshDevices() {
        guard let gateway, foreground, !busy, lifecycle.phase == .idle else { return }
        killOperations()
        let ticket = epoch
        busy = true
        message = "正在核对可查看设备…"
        checkTask = Task { [weak self] in
            do {
                let list = try await gateway.verifiedDevices()
                guard let self, self.epoch == ticket, self.foreground, !Task.isCancelled else { return }
                let clean = list.filter { !$0.label.isEmpty && $0.label.utf8.count <= 512 && gateway.isCurrent($0.scope) }
                guard Set(clean.map(\.id)).count == clean.count else { throw ProductNativeWire.Failure.notAdmitted }
                self.deadline?.cancel(); self.deadline = nil
                self.devices = clean
                self.message = clean.isEmpty ? "没有已验证、可查看的电脑。" : "选择一台电脑查看。"
                self.busy = false
            } catch {
                guard let self, self.epoch == ticket else { return }
                self.deadline?.cancel(); self.deadline = nil
                self.devices = []
                self.message = "无法核对设备，未建立连接。"
                self.busy = false
            }
        }
        armDeadline(nil,ticket:ticket)
    }

    func pick(_ device: ProductNativeReadOnlyDevice) {
        guard foreground, !busy, devices.contains(device), lifecycle.phase == .idle,
              gateway?.isCurrent(device.scope) == true else { return }
        open(device.scope,resume:nil)
    }

    private func validate(_ id: UUID, _ scope: ProductViewForeground.Scope) {
        guard let gateway, foreground else { lifecycle.didFail(id); return }
        let ticket = epoch
        busy = true
        message = "正在重新核对原设备的只读权限…"
        checkTask = Task { [weak self] in
            let lease = try? await gateway.revalidate(scope)
            guard let self, self.epoch == ticket, !Task.isCancelled else { return }
            self.lifecycle.didRevalidate(id,lease:lease)
            if self.lifecycle.phase == .idle { self.failMessage() }
        }
        armDeadline(id, ticket:ticket)
    }

    private func open(_ scope: ProductViewForeground.Scope, resume: (UUID,ProductViewForeground.Proof)?) {
        guard let gateway, foreground, gateway.isCurrent(scope) else {
            if let id = resume?.0 { lifecycle.didFail(id) }
            failMessage()
            return
        }
        let ticket = epoch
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
                    self.failMessage()
                    return
                }
                let binding: ProductViewForeground.FrameID?
                if let id = resume?.0 { binding = self.lifecycle.didOpenReadOnly(id,stream:channel.receipt) }
                else { binding = self.lifecycle.admitExplicitView(channel.receipt) }
                guard let binding else { channel.close(); self.failMessage(); return }
                self.receive(channel,binding)
            } catch {
                guard let self, self.epoch == ticket else { return }
                if let id = resume?.0 { self.lifecycle.didFail(id) }
                self.failMessage()
            }
        }
        armDeadline(resume?.0,ticket:ticket)
    }

    private func receive(_ channel: ProductNativeReadOnlyChannel, _ id: ProductViewForeground.FrameID) {
        active = (id,channel)
        message = "等待新解码画面…"
        armDeadline(id.attempt,ticket:epoch)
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
            self.lifecycle.didFail(id.attempt)
            self.failMessage()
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
        }
    }

    private func armDeadline(_ id: UUID?, ticket: UUID) {
        deadline?.cancel()
        deadline = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(8)) } catch { return }
            guard let self, self.epoch == ticket, self.busy else { return }
            if let id { self.lifecycle.didFail(id) }
            self.killOperations()
            self.failMessage()
        }
    }

    private func failMessage() {
        gateway?.invalidateIntent()
        deadline?.cancel(); deadline = nil
        busy = false
        message = "未能恢复画面，请重新核对并选择设备。"
    }

    private func killOperations() {
        epoch = UUID()
        openTask?.cancel(); checkTask?.cancel(); deadline?.cancel()
        openTask = nil; checkTask = nil; deadline = nil
    }

    private func retire(_ id: ProductViewForeground.FrameID) {
        guard let current = active, current.0 == id else { return }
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
    @Environment(\.scenePhase) private var scene
    @EnvironmentObject private var account: AccountPresentation
    @StateObject private var model: NativeReadOnlyViewModel

    init(gateway: (any ProductNativeReadOnlyGateway)?) {
        _model = StateObject(wrappedValue: NativeReadOnlyViewModel(gateway:gateway))
    }

    var body: some View {
        VStack(alignment:.leading,spacing:12) {
            Text("远程查看（只读）").font(.headline).accessibilityAddTraits(.isHeader)
            if !model.configured {
                Text("原生只读服务尚未接入，不会改用旧连接。").font(.footnote)
            } else {
                Text(model.message).font(.footnote)
                if scene == .active, let picture = model.picture, model.canPresent(picture.binding) {
                    NativeReadOnlyImage(picture:picture, presented:model.onSurface)
                        .frame(minHeight:160).accessibilityLabel("远程电脑只读画面")
                }
                if model.busy || model.picture != nil {
                    Button("停止查看", role:.cancel) { model.stop() }.frame(minHeight:44)
                } else {
                    Button("刷新已验证设备") { model.refreshDevices() }.frame(minHeight:44)
                    ForEach(model.devices) { device in
                        Button("查看 "+device.label) { model.pick(device) }.frame(minHeight:44)
                    }
                }
            }
        }
        .onAppear { if scene == .active { model.enterForeground() } }
        .onChange(of:scene) { next in
            if next == .background { model.enterBackground() }
            else if next == .active { model.enterForeground() }
        }
        .onChange(of:account.busy) { if $0 { model.stop(.logout) } }
        .onDisappear { model.stop() }
    }
}

@MainActor private struct NativeReadOnlyImage: UIViewRepresentable {
    let picture: NativeReadOnlyViewModel.Picture
    let presented: (ProductViewForeground.FrameID, UInt64) -> Void

    final class Surface: UIImageView {
        var notify: (() -> Void)?
        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window != nil { notify?() }
        }
    }

    func makeUIView(context: Context) -> Surface {
        let view = Surface(frame:.zero)
        view.contentMode = .scaleAspectFit
        view.isUserInteractionEnabled = false
        return view
    }

    func updateUIView(_ view: Surface, context: Context) {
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
        view.image = nil
    }
}
