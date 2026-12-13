import XCTest
import AppleClientServices
import QFRemoteAppleCore

final class AppearancePolicyTests: XCTestCase {
    func testOnlyVerifiedProCanSelectAlternateIconOnSupportedDevices() {
        XCTAssertEqual(AppearancePolicy.alternateIcon(for: .pro, platformAllows: true), "AppIconPro")
        XCTAssertNil(AppearancePolicy.alternateIcon(for: .pro, platformAllows: false))
        XCTAssertNil(AppearancePolicy.alternateIcon(for: .standard, platformAllows: true))
        XCTAssertNil(AppearancePolicy.alternateIcon(for: .none, platformAllows: true))
        XCTAssertFalse(AppearancePolicy.allowsObsidian(for: .standard))
    }
    func testEveryCatalogThemeAcrossAllTiers() {
        let expectedStandard = ["classic", "mono-dark", "paper", "graphite"]
        let expectedProOnly = ["pro-black-gold", "pro-gold-night", "custom"]
        let ids = AppearancePolicy.catalog.map(\.id)
        XCTAssertEqual(Set(ids).count, ids.count, "Theme picker IDs must be unique")
        XCTAssertEqual(Set(ids), Set(expectedStandard + expectedProOnly))
        for id in expectedStandard {
            for tier: MembershipTier in [.none, .standard, .pro] {
                XCTAssertTrue(AppearancePolicy.allowsTheme(id, tier: tier), id)
            }
        }
        for id in expectedProOnly {
            XCTAssertFalse(AppearancePolicy.allowsTheme(id, tier: .none), id)
            XCTAssertFalse(AppearancePolicy.allowsTheme(id, tier: .standard), id)
            XCTAssertTrue(AppearancePolicy.allowsTheme(id, tier: .pro), id)
        }
        for tier: MembershipTier in [.none, .standard, .pro] {
            XCTAssertFalse(AppearancePolicy.allowsTheme("unknown-theme", tier: tier))
            XCTAssertFalse(AppearancePolicy.allowsTheme("", tier: tier))
            XCTAssertEqual(AppearancePolicy.allowsObsidian(for: tier), tier == .pro)
            XCTAssertNil(AppearancePolicy.alternateIcon(for: tier, platformAllows: false))
        }
    }

    func testCatalog() {
        XCTAssertEqual(AppearancePolicy.catalog.count, 7)
        XCTAssertFalse(AppearancePolicy.allowsTheme("custom", tier: .standard))
        XCTAssertTrue(AppearancePolicy.allowsTheme("custom", tier: .pro))
        XCTAssertTrue(AppearancePolicy.allowsTheme("classic", tier: .none))
    }
}
