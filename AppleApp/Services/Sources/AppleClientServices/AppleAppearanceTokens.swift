/// UIKit resolves the active view's traits. This adapter contains no palette of its own.
public extension QFDesignTokens.ColorKey {
    func sRGB(dark: Bool, increasedContrast: Bool = false) -> (red: Double, green: Double, blue: Double) {
        let key = increasedContrast && self == .textSecondary ? Self.textPrimary : self
        let value = QFDesignTokens.rgb(key, dark: dark)
        return (Double((value >> 16) & 255) / 255,
                Double((value >> 8) & 255) / 255,
                Double(value & 255) / 255)
    }
}
