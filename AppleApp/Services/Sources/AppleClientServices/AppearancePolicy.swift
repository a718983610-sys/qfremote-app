import QFRemoteAppleCore

public enum AppearancePolicy {
    public enum IconAction: Equatable {
        case unchanged
        case unavailable
        case awaitingRetry
        case change(String?) // nil asks the system to restore the original icon.
    }

    private static func targetIcon(for tier: MembershipTier) -> String? {
        tier == .pro ? "AppIconPro" : nil
    }

    public static func alternateIcon(for tier: MembershipTier, platformAllows: Bool) -> String? {
        platformAllows ? targetIcon(for: tier) : nil
    }

    /// Unsupported and already correct are different states, including on expiry.
    public static func iconAction(for tier: MembershipTier, platformAllows: Bool,
                                  currentIcon: String?, previousFailure: Bool = false) -> IconAction {
        let target = targetIcon(for: tier)
        if currentIcon == target { return .unchanged }
        guard platformAllows else { return .unavailable }
        // A failed prompt can make the scene active again. Do not loop the prompt.
        if previousFailure { return .awaitingRetry }
        return .change(target)
    }
    public static func allowsObsidian(for tier: MembershipTier) -> Bool { tier == .pro }
    public struct CatalogTheme: Equatable { public let id: String; public let name: String; public let dark: Bool; public let pro: Bool }
    public static let catalog: [CatalogTheme] = [
        .init(id: "classic", name: "经典黑白", dark: false, pro: false),
        .init(id: "mono-dark", name: "纯黑", dark: true, pro: false),
        .init(id: "paper", name: "纸白", dark: false, pro: false),
        .init(id: "graphite", name: "石墨灰", dark: true, pro: false),
        .init(id: "pro-black-gold", name: "Pro 黑金", dark: true, pro: true),
        .init(id: "pro-gold-night", name: "Pro 金夜", dark: true, pro: true),
        .init(id: "custom", name: "Pro 自定义", dark: true, pro: true),
    ]
    public static func allowsTheme(_ id: String, tier: MembershipTier) -> Bool {
        guard let t = catalog.first(where: { $0.id == id }) else { return false }
        return !t.pro || tier == .pro
    }
}

/// Only actual local controls. The catalog is not a list of installed styles.
/// No account identifier, entitlement or custom palette is persisted here.
public struct LocalAppearanceSettings: Equatable {
    public enum Mode: String, CaseIterable { case system, light, dark }
    public var mode: Mode = .system
    public private(set) var obsidian = false

    public init() {}

    public mutating func setObsidian(_ requested: Bool, tier: MembershipTier) {
        obsidian = requested && AppearancePolicy.allowsObsidian(for: tier)
    }

    public mutating func reconcile(tier: MembershipTier, accountChanged: Bool) {
        if accountChanged {
            self = Self()
        } else {
            setObsidian(obsidian, tier: tier)
        }
    }
}
