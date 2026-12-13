import XCTest
import AppleClientServices

final class AppearancePolicyTests: XCTestCase {
    func testOnlyVerifiedProCanSelectAlternateIconOnSupportedDevices() {
        XCTAssertEqual(AppearancePolicy.alternateIcon(for: .pro, platformAllows: true), "AppIconPro")
        XCTAssertNil(AppearancePolicy.alternateIcon(for: .pro, platformAllows: false))
        XCTAssertNil(AppearancePolicy.alternateIcon(for: .standard, platformAllows: true))
        XCTAssertNil(AppearancePolicy.alternateIcon(for: .none, platformAllows: true))
        XCTAssertFalse(AppearancePolicy.allowsObsidian(for: .standard))
    }
    func testThemeSelectionReconcilesWhenEntitlementChanges() {
        XCTAssertEqual(AppearancePolicy.resolvedSelectableTheme("pro-black-gold", tier: .pro), "pro-black-gold")
        XCTAssertEqual(AppearancePolicy.resolvedSelectableTheme("pro-black-gold", tier: .standard), "classic")
        XCTAssertEqual(AppearancePolicy.resolvedSelectableTheme("pro-gold-night", tier: .none), "classic")
        XCTAssertEqual(AppearancePolicy.resolvedSelectableTheme("mono-dark", tier: .standard), "mono-dark")
        XCTAssertEqual(AppearancePolicy.resolvedSelectableTheme("custom", tier: .pro), "classic")
        XCTAssertEqual(AppearancePolicy.resolvedSelectableTheme("unknown", tier: .pro), "classic")
        XCTAssertFalse(AppearancePolicy.selectableThemes(for: .standard).contains(where: { $0.pro }))
        XCTAssertFalse(AppearancePolicy.selectableThemes(for: .pro).contains(where: { $0.id == "custom" }))
    }
    func testCatalog() {
        XCTAssertEqual(AppearancePolicy.catalog.count, 7)
        XCTAssertFalse(AppearancePolicy.allowsTheme("custom", tier: .standard))
        XCTAssertTrue(AppearancePolicy.allowsTheme("custom", tier: .pro))
        XCTAssertTrue(AppearancePolicy.allowsTheme("classic", tier: .none))
    }
}
