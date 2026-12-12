import Foundation
import CoreGraphics
import QFRemoteAppleRemoteCore

public enum RemotePresentationPhase: String {
    case disconnected, connecting, controlling, finishing
    public init(core: RemoteSessionState) {
        switch core {
        case .idle: self = .disconnected
        case .opening: self = .connecting
        case .live: self = .controlling
        case .closing: self = .finishing
        }
    }
}

/// Local conversion only. No network dispatch or authorization is performed here.
public enum RemotePresentation {
    public static func previewInput(_ gesture: TouchGesture, location: CGPoint, viewport: CGSize,
                                    remote: RemoteDesktopSize, mode: FillMode = .aspectFit) -> (events: [RemoteInputEvent], reason: String?) {
        guard location.x.isFinite, location.y.isFinite, viewport.width.isFinite, viewport.height.isFinite,
              remote.width.isFinite, remote.height.isFinite, viewport.width > 0, viewport.height > 0,
              remote.width > 0, remote.height > 0 else { return ([], "画面尺寸尚未验证") }
        var reason: String?
        let events = RemoteInputMapper.map(gesture: gesture, at: ViewPoint(x: Double(location.x), y: Double(location.y)),
                                          fillMode: mode, viewSize: viewport, remoteSize: remote, unsupportedReason: &reason)
        return (events, reason)
    }

    public static func recoveryDelay(for attempt: Int, approvalsUsed: Int) -> TimeInterval? {
        guard attempt >= 1, approvalsUsed >= 0,
              ReconnectPolicy.allowsAnotherRecoveryApplication(applicationsUsed: approvalsUsed) else { return nil }
        return ReconnectPolicy.backoff(forAttempt: attempt)
    }
}
