import QFRemoteAppleCore

/// Read-only catalogue, not a price quote, entitlement check or purchase request.
/// Use the core plans for both the visible values and the complete VoiceOver label.
public struct MembershipPriceRow: Identifiable, Equatable {
    public let id: String
    public let term: String
    public let price: String
    public let spokenLabel: String

    public static let standard = StandardPlan.allCases.map {
        Self(group: "standard", title: "普通会员", days: $0.durationDays, fen: $0.priceFen)
    }
    public static let proUpgrade = ProPlan.allCases.map {
        Self(group: "pro", title: "Pro 升级费用", days: $0.durationDays, fen: $0.priceFen)
    }

    private init(group: String, title: String, days: Int?, fen: Int) {
        id = group + "." + (days.map(String.init) ?? "permanent")
        term = days.map { "\($0) 天" } ?? "永久"
        // Keep ¥9.9 exact, without floating point or a device-region currency symbol.
        let fraction = fen % 100
        var yuan = String(fen / 100)
        if fraction != 0 {
            yuan += ".\(fraction / 10)"
            if fraction % 10 != 0 { yuan += String(fraction % 10) }
        }
        price = "¥" + yuan
        spokenLabel = "\(title)，\(term)，\(yuan) 元"
    }
}
