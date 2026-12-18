import QFRemoteAppleCore

public enum AppearancePolicy {
    public static func alternateIcon(for tier: MembershipTier, platformAllows: Bool) -> String? {
        tier == .pro && platformAllows ? "AppIconPro" : nil
    }
    public static func allowsObsidian(for tier: MembershipTier) -> Bool { tier == .pro }
}
