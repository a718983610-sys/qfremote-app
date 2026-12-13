import QFRemoteAppleCore

public enum AppearancePolicy {
    public static func alternateIcon(for tier: MembershipTier, platformAllows: Bool) -> String? {
        tier == .pro && platformAllows ? "AppIconPro" : nil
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
    /// Only locally implemented catalog choices may appear in the native picker.
    /// Custom generation remains an unimplemented capability, even for Pro.
    public static func selectableThemes(for tier: MembershipTier) -> [CatalogTheme] {
        catalog.filter { $0.id != "custom" && allowsTheme($0.id, tier: tier) }
    }
    public static func resolvedSelectableTheme(_ id: String, tier: MembershipTier) -> String {
        selectableThemes(for: tier).contains(where: { $0.id == id }) ? id : "classic"
    }
    public static func allowsTheme(_ id: String, tier: MembershipTier) -> Bool {
        guard let t = catalog.first(where: { $0.id == id }) else { return false }
        return !t.pro || tier == .pro
    }
}
