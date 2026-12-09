// 隔离候选、未经编译验证
// QFR-P38-IPHONE-REMOTE-CORE-20261206 · iPhone 远控核心原型（隔离先行）
// 本文件为隔离候选源码，未经编译验证；不代表可编译通过，不代表真机行为。
// 适配扩展：只读引用核心层，不改核心层源码语义。

import Foundation
import QFRemoteAppleCore

/// 设备绑定授权结论（适配层翻译结果）。
public enum RemoteBindingAuthorization: Equatable {
    case authorized(limit: QuotaLimit)
    case denied(reason: BindingDenial)
}

/// 核心层设备名额 → 远控开会话前置检查适配。
/// 只读调用 DeviceRegistry.bindingDecision(id:platform:tier:)；
/// 被拒时不开会话、不绕过核心层、不改名额口径。
/// 移动端 2 台为 Android／iPhone／iPad 共用一个名额池（DevicePlatform.pool）；
/// Pro 为 UNLIMITED 枚举，不用 999 伪无限。
public enum CoreQuotaAdapter {
    public static func authorizeDeviceBinding(
        registry: DeviceRegistry,
        deviceID: String,
        platform: DevicePlatform,
        tier: MembershipTier,
        countableBindingIDs: Set<String>? = nil
    ) -> RemoteBindingAuthorization {
        switch registry.bindingDecision(id: deviceID, platform: platform, tier: tier, countableBindingIDs: countableBindingIDs) {
        case let .allowed(limit):
            return .authorized(limit: limit)
        case let .denied(reason):
            return .denied(reason: reason)
        }
    }

    /// 已绑定设备的访问状态检查：quotaPaused／membershipPaused／revalidationPaused／blocked
    /// 的设备不得开远控会话；恢复须走核心层 reconciled(for:isEligible:) 重新核验，
    /// 本适配层不直接改写任何 DeviceRecord。
    public static func canOpenRemoteSession(for record: DeviceRecord) -> Bool {
        record.security == .bound && record.access == .active
    }
}
