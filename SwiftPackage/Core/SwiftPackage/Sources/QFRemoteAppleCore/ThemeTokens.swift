import Foundation

public enum ThemeFamily: String { case standard, obsidian }
public enum ThemeMode: String { case light, dark }
public enum ThemeAuthority { case prototypeCandidatePendingSharedTokenSource }
public struct HexColor: Equatable {
    public let value: String
    public init(_ hex: String) {
        let allowed = Set("0123456789abcdefABCDEF")
        precondition(hex.count == 7 && hex.first == "#" && hex.dropFirst().allSatisfy { allowed.contains($0) })
        value = hex.uppercased()
    }
}
/// Kebab-case keys align with the shared --qfr-* convention; Swift properties remain typed.
public enum ThemeColorKey: String, CaseIterable, Hashable {
    case canvas, shell, surface
    case surfaceSecondary = "surface-secondary", surfaceRaised = "surface-raised"
    case hover, pressed, selected, text
    case textSecondary = "text-secondary", textMuted = "text-muted", textDisabled = "text-disabled"
    case border, borderStrong = "border-strong", borderControl = "border-control", focus
    case action, actionText = "action-text", actionHover = "action-hover", actionPressed = "action-pressed"
    case actionSecondary = "action-secondary", actionSecondaryText = "action-secondary-text"
    case membershipBackground = "membership-bg", membershipText = "membership-text", membershipMuted = "membership-muted"
    case membershipBorder = "membership-border", avatarRing = "avatar-ring", progressTrack = "progress-track", progressFill = "progress-fill"
    case accent
    public var cssName: String { "--qfr-" + rawValue }
}
public struct ThemeGeometry: Equatable {
    public let cardRadius: Double
    public let profileRadius: Double
    public let controlHeight: Double
    public let transitionSeconds: Double
}

/// Brand A/B raster assets are deliberately NOT token properties: never recolor/redraw the mark.
/// P31 supplied four families/modes but no authoritative numeric shared-token source.
/// Values below are explicit isolated candidates, not a new production visual ruling.
public struct ThemeTokens {
    public let family: ThemeFamily
    public let mode: ThemeMode
    public let authority: ThemeAuthority
    public let colors: [ThemeColorKey: HexColor]
    public let geometry: ThemeGeometry
    public subscript(_ key: ThemeColorKey) -> HexColor { colors[key]! }

    private static func make(family: ThemeFamily, mode: ThemeMode) -> ThemeTokens {
        let dark = mode == .dark, pro = family == .obsidian
        let c: [ThemeColorKey: HexColor] = [
            .canvas: HexColor(dark ? (pro ? "#101010" : "#181818") : (pro ? "#F4F4F4" : "#F7F7F7")),
            .shell: HexColor(dark ? "#171717" : "#EBEBEB"),
            .surface: HexColor(dark ? (pro ? "#1B1B1B" : "#242424") : "#FFFFFF"),
            .surfaceSecondary: HexColor(dark ? "#222222" : "#F0F0F0"),
            .surfaceRaised: HexColor(dark ? "#262626" : "#FFFFFF"),
            .hover: HexColor(dark ? "#292929" : "#E8E8E8"),
            .pressed: HexColor(dark ? "#303030" : "#DDDDDD"),
            .selected: HexColor(dark ? "#343434" : "#E2E2E2"),
            .text: HexColor(dark ? "#F5F5F5" : "#141414"),
            .textSecondary: HexColor(dark ? "#A3A3A3" : "#626262"),
            .textMuted: HexColor(dark ? "#969696" : "#6B6B6B"),
            .textDisabled: HexColor(dark ? "#666666" : "#969696"),
            .border: HexColor(dark ? "#383838" : "#D0D0D0"),
            .borderStrong: HexColor(dark ? "#555555" : "#8A8A8A"),
            .borderControl: HexColor(dark ? "#777777" : "#858585"),
            .focus: HexColor(dark ? "#F5F5F5" : "#111111"),
            .action: HexColor(dark ? "#E8E8E8" : "#171717"),
            .actionText: HexColor(dark ? "#111111" : "#FFFFFF"),
            .actionHover: HexColor(dark ? "#FFFFFF" : "#303030"),
            .actionPressed: HexColor(dark ? "#CCCCCC" : "#080808"),
            .actionSecondary: HexColor(dark ? "#303030" : "#E5E5E5"),
            .actionSecondaryText: HexColor(dark ? "#F0F0F0" : "#171717"),
            .membershipBackground: HexColor(pro ? "#171717" : (dark ? "#242424" : "#FFFFFF")),
            .membershipText: HexColor(pro || dark ? "#F5F5F5" : "#141414"),
            .membershipMuted: HexColor(pro ? "#C7C7C7" : (dark ? "#A3A3A3" : "#626262")),
            .membershipBorder: HexColor(dark ? "#555555" : "#D0D0D0"),
            .avatarRing: HexColor(dark ? "#E8E8E8" : "#171717"),
            .progressTrack: HexColor(dark ? "#383838" : "#DDDDDD"),
            .progressFill: HexColor(dark ? "#D4D4D4" : "#303030"),
            .accent: HexColor(pro ? (dark ? "#D8B77B" : "#6E4C13") : (dark ? "#E8E8E8" : "#171717"))
        ]
        precondition(c.count == ThemeColorKey.allCases.count)
        // All entries are values; the dictionary is never shared mutable authority.
        let geometry = ThemeGeometry(cardRadius: pro ? 12 : 16, profileRadius: pro ? 16 : 20, controlHeight: 44, transitionSeconds: 0.180)
        return ThemeTokens(family: family, mode: mode, authority: .prototypeCandidatePendingSharedTokenSource, colors: c, geometry: geometry)
    }
    public static let standardLight = make(family: .standard, mode: .light)
    public static let standardDark = make(family: .standard, mode: .dark)
    public static let obsidianLight = make(family: .obsidian, mode: .light)
    public static let obsidianDark = make(family: .obsidian, mode: .dark)
}
