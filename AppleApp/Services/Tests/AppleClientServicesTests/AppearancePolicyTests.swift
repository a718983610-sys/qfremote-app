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
    func testLocalAppearanceFallback() {
        XCTAssertEqual(AppearancePolicy.resolvedLocalTheme("pro-black-gold", tier: .pro), "pro-black-gold")
        XCTAssertEqual(AppearancePolicy.resolvedLocalTheme("pro-black-gold", tier: .standard), "classic")
        XCTAssertEqual(AppearancePolicy.resolvedLocalTheme("pro-gold-night", tier: .none), "classic")
        XCTAssertEqual(AppearancePolicy.resolvedLocalTheme("custom", tier: .pro), "classic")
        XCTAssertEqual(AppearancePolicy.resolvedLocalTheme("unknown", tier: .pro), "classic")
        XCTAssertEqual(AppearancePolicy.resolvedLocalTheme("graphite", tier: .standard), "graphite")
    }
    func testCatalog() {
        XCTAssertEqual(AppearancePolicy.catalog.count, 7)
        XCTAssertFalse(AppearancePolicy.allowsTheme("custom", tier: .standard))
        XCTAssertTrue(AppearancePolicy.allowsTheme("custom", tier: .pro))
        XCTAssertTrue(AppearancePolicy.allowsTheme("classic", tier: .none))
    }
}
