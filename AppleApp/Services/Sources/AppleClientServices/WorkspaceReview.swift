import Foundation
import QFRemoteAppleCore

/// Read-only iPad preview state. Never grants access or starts a session.
public struct WorkspaceReview {
    /// Keep the file pane alive across a Pro-only change, never across accounts.
    /// This identifier is for local SwiftUI state only; it is not a credential.
    public struct PanelIdentity: Hashable {
        fileprivate let accountID: String
        fileprivate let expiresAt: Date
    }

    public enum Phase: Equatable {
        case checking, signedOut, expired, ordinary, pro

        public var notice: String? {
            switch self {
            case .checking: return "正在核对账号，暂不显示第二个预览位。"
            case .signedOut: return "登录并核验 Pro 权益后，可预览双目标布局。"
            case .expired: return "登录已失效，请重新登录后再核对工作台权益。"
            case .ordinary: return "当前未核实有效的 Pro 权益，仅预览目标 A。"
            case .pro: return nil
            }
        }
    }

    public let phase: Phase
    public let panelIdentity: PanelIdentity?
    public let previewDeadline: Date?
    public let redrawDates: [Date]

    public init(account: VerifiedAccount?, checking: Bool, at now: Date) {
        guard !checking, let account,
              case let .authenticated(owner, end) = account.session.evaluated(at: now) else {
            if checking { phase = .checking }
            else if let account, case .invalidated = account.session.evaluated(at: now) { phase = .expired }
            else { phase = .signedOut }
            panelIdentity = nil
            previewDeadline = nil
            redrawDates = [now]
            return
        }

        panelIdentity = PanelIdentity(accountID: owner, expiresAt: end)
        if account.effectiveTier(at: now) == .pro {
            phase = .pro
            if case let .until(date) = account.membership.pro.validity {
                previewDeadline = min(date, end)
            } else {
                previewDeadline = end
            }
        } else {
            phase = .ordinary
            previewDeadline = nil
        }
        // Session expiry matters even after the second preview has disappeared.
        if let previewDeadline, previewDeadline < end { redrawDates = [now, previewDeadline, end] }
        else { redrawDates = [now, end] }
    }
}
