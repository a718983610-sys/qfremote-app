import Foundation
import QFRemoteAppleCore

/// Display only. A seven-day signing policy is not an observed expiry.
/// Never derive an installation date, a successful refresh or a membership change.
public struct SigningGuidance: Equatable {
    public let reminder: String?
    public let failure: String?

    public init(_ lifecycle: SigningLifecycle, at now: Date) {
        let status = lifecycle.assessed(at: now)
        if status.timeState == .expired {
            reminder = "签名已到期。请在 AltStore Classic 中刷新，否则 App 可能无法再次打开。"
        } else {
            switch status.reminder {
            case .none: reminder = nil
            case .settings48Hours: reminder = "签名将在 48 小时内到期，请安排续签。"
            case .renew24Hours: reminder = "签名将在 24 小时内到期，建议今天续签。"
            case .urgent6Hours: reminder = "签名将在 6 小时内到期，请尽快续签。"
            }
        }
        switch status.lastFailure {
        case .accountAuthentication: failure = "上次续签时 Apple 账户未通过验证。请在自己的设备上核对账户。"
        case .network: failure = "上次续签时网络连接失败。请检查设备与 AltServer 的连接。"
        case .signingService: failure = "上次续签时签名服务不可用。请稍后在 AltStore Classic 中重试。"
        case .deviceLimit: failure = "上次续签触发设备数量限制。请在 AltStore Classic 中查看限制说明。"
        case .unknown: failure = "上次续签未完成。请在 AltStore Classic 中查看具体原因。"
        case nil: failure = nil
        }
    }

    /// Redraw at the model's 48 h / 24 h / 6 h / expiry boundaries only.
    /// This schedule neither polls nor asks the OS to run in the background.
    public static func reviewDates(for lifecycle: SigningLifecycle, from now: Date) -> [Date] {
        guard let expiry = lifecycle.expiresAt else { return [now] }
        let boundaries = [48, 24, 6, 0].map { expiry.addingTimeInterval(-Double($0) * 3600) }
        return [now] + boundaries.filter { $0 > now }
    }
}
