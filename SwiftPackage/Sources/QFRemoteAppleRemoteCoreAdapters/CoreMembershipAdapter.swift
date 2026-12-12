// 隔离候选、未经编译验证
// QFR-P38-IPHONE-REMOTE-CORE-20261206 · iPhone 远控核心原型（隔离先行）
// 本文件为隔离候选源码，未经编译验证；不代表可编译通过，不代表真机行为。
// 适配扩展：只读引用核心层，不改核心层源码语义。

import Foundation
import QFRemoteAppleCore

/// 核心层会员 → 远控会话权益适配。
/// 只读调用 Membership.effectiveTier(at:) 与 DeviceQuota.limit(for:pool:)；
/// 会员与签名生命周期分离（核心层已定），本适配层不触签名生命周期。
public enum CoreMembershipAdapter {
    public static func effectiveTier(membership: Membership, at now: Date) -> MembershipTier {
        membership.effectiveTier(at: now)
    }

    /// 移动池名额上限：普通 limited(2)，Pro unlimited，none limited(0)。
    public static func mobilePoolLimit(tier: MembershipTier) -> QuotaLimit {
        DeviceQuota.limit(for: tier, pool: .mobile)
    }

    /// 电脑池名额上限：普通 limited(2)，Pro unlimited，none limited(0)。
    public static func computerPoolLimit(tier: MembershipTier) -> QuotaLimit {
        DeviceQuota.limit(for: tier, pool: .computer)
    }
}
