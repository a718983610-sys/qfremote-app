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

    func testUnsupportedSystemDoesNotSilentlyClaimProIconOrRestoration() {
        XCTAssertEqual(AppearancePolicy.iconAction(for: .pro, platformAllows: false,
                                                    currentIcon: nil), .unavailable)
        XCTAssertEqual(AppearancePolicy.iconAction(for: .standard, platformAllows: false,
                                                    currentIcon: "AppIconPro"), .unavailable)
        XCTAssertEqual(AppearancePolicy.iconAction(for: .none, platformAllows: false,
                                                    currentIcon: nil), .unchanged)
        XCTAssertEqual(AppearancePolicy.iconAction(for: .pro, platformAllows: false,
                                                    currentIcon: "AppIconPro"), .unchanged)
    }

    func testIconSwitchAndExpiryRestorationAreIdempotent() {
        XCTAssertEqual(AppearancePolicy.iconAction(for: .pro, platformAllows: true,
                                                    currentIcon: nil), .change("AppIconPro"))
        XCTAssertEqual(AppearancePolicy.iconAction(for: .pro, platformAllows: true,
                                                    currentIcon: "AppIconPro"), .unchanged)
        for tier in [MembershipTier.standard, .none] {
            XCTAssertEqual(AppearancePolicy.iconAction(for: tier, platformAllows: true,
                                                        currentIcon: "AppIconPro"), .change(nil))
            XCTAssertEqual(AppearancePolicy.iconAction(for: tier, platformAllows: true,
                                                        currentIcon: nil), .unchanged)
        }
    }

    func testOnlyEffectiveProCanEnableAccentInEveryMode() {
        XCTAssertEqual(LocalAppearanceSettings.Mode.allCases, [.system, .light, .dark])
        for mode in LocalAppearanceSettings.Mode.allCases {
            var settings = LocalAppearanceSettings()
            settings.mode = mode
            for tier in [MembershipTier.none, .standard, .pro] {
                settings.setObsidian(true, tier: tier)
                XCTAssertEqual(settings.obsidian, tier == .pro)
                XCTAssertEqual(settings.mode, mode)
            }
            settings.setObsidian(false, tier: .pro)
            XCTAssertFalse(settings.obsidian)
        }
    }

    func testExpiryClearsAccentWithoutForcingLightModeOrAutomaticRestore() {
        var settings = LocalAppearanceSettings()
        settings.mode = .dark
        settings.setObsidian(true, tier: .pro)
        settings.reconcile(tier: .pro, accountChanged: false)
        XCTAssertTrue(settings.obsidian)
        settings.reconcile(tier: .standard, accountChanged: false)
        settings.reconcile(tier: .pro, accountChanged: false)
        XCTAssertFalse(settings.obsidian)
        XCTAssertEqual(settings.mode, .dark)
        settings.setObsidian(true, tier: .pro)
        settings.reconcile(tier: .none, accountChanged: false)
        XCTAssertFalse(settings.obsidian)
    }

    func testChangingAccountClearsLocalChoicesEvenBetweenProAccounts() {
        for tier in [MembershipTier.pro, .standard, .none] {
            var settings = LocalAppearanceSettings()
            settings.mode = .light
            settings.setObsidian(true, tier: .pro)
            settings.reconcile(tier: tier, accountChanged: true)
            XCTAssertEqual(settings, LocalAppearanceSettings())
            XCTAssertEqual(settings.mode, .system)
            XCTAssertFalse(settings.obsidian)
        }
    }

    func testFailedIconRequestRequiresExplicitRetryAndUsesActualSystemState() {
        XCTAssertEqual(AppearancePolicy.iconAction(for: .pro, platformAllows: true, currentIcon: nil,
                                                   previousFailure: true), .awaitingRetry)
        XCTAssertEqual(AppearancePolicy.iconAction(for: .pro, platformAllows: true, currentIcon: "AppIconPro",
                                                   previousFailure: true), .unchanged)
        XCTAssertEqual(AppearancePolicy.iconAction(for: .pro, platformAllows: true, currentIcon: nil,
                                                   previousFailure: false), .change("AppIconPro"))
    }
}
