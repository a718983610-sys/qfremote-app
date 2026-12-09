// 隔离候选、未经编译验证
// QFR-P38-IPHONE-REMOTE-CORE-20261206 · iPhone 远控核心原型（隔离先行）
// 本文件为隔离候选源码，未经编译验证；不代表可编译通过，不代表真机行为。
// 适配扩展：只读引用核心层，不改核心层源码语义。

import Foundation
import QFRemoteAppleCore

/// 开会话授权结论（适配层翻译结果，不是第二套会话状态）。
public enum RemoteOpenAuthorization: Equatable {
    case authorized(accountID: String)
    case denied(reason: RemoteOpenDenialReason)
}

/// 开会话拒绝原因。
public enum RemoteOpenDenialReason: String, Equatable {
    case signedOut
    case sessionExpired
    case sessionRevoked
    case sessionUnknown
}

/// 核心层账号会话 → 远控开会话授权适配。
/// 只读调用 AccountSession.evaluated(at:)；账号未认证时拒绝开会话，
/// 不绕过核心层自建第二套会话状态。
public enum CoreSessionAdapter {
    public static func authorizeRemoteOpen(account: AccountSession, at now: Date) -> RemoteOpenAuthorization {
        switch account.evaluated(at: now) {
        case let .authenticated(id, _):
            return .authorized(accountID: id)
        case .signedOut:
            return .denied(reason: .signedOut)
        case let .invalidated(_, reason, _):
            switch reason {
            case .expired:
                return .denied(reason: .sessionExpired)
            case .revoked:
                return .denied(reason: .sessionRevoked)
            case .unknown:
                return .denied(reason: .sessionUnknown)
            }
        }
    }
}
