import XCTest
@testable import QFRemoteAppleCore

final class ThemeTokensTests: XCTestCase {
    func testFourTablesHaveEveryTypedColorAndValidHexValues() {
        let tables = [ThemeTokens.standardLight, .standardDark, .obsidianLight, .obsidianDark]
        XCTAssertEqual(tables.count, 4)
        for table in tables {
            XCTAssertEqual(Set(table.colors.keys), Set(ThemeColorKey.allCases))
            for key in ThemeColorKey.allCases {
                XCTAssertEqual(table[key].value.count, 7)
                XCTAssertTrue(key.cssName.hasPrefix("--qfr-"))
            }
        }
    }
    func testFamiliesAndModesRemainDistinct() {
        XCTAssertNotEqual(ThemeTokens.standardLight[.canvas], ThemeTokens.standardDark[.canvas])
        XCTAssertNotEqual(ThemeTokens.standardLight[.membershipBackground], ThemeTokens.obsidianLight[.membershipBackground])
        XCTAssertNotEqual(ThemeTokens.standardDark[.accent], ThemeTokens.obsidianDark[.accent])
        XCTAssertEqual(ThemeTokens.standardLight.geometry.transitionSeconds, 0.180)
    }
    func testColorKeysDoNotContainMutableBrandAsset() {
        XCTAssertFalse(ThemeColorKey.allCases.contains { $0.rawValue.contains("icon") || $0.rawValue.contains("logo") || $0.rawValue.contains("brand") })
        if case .prototypeCandidatePendingSharedTokenSource = ThemeTokens.obsidianLight.authority {
            XCTAssertEqual(ThemeTokens.obsidianLight.family, .obsidian)
        } else { XCTFail("Token authority must remain an isolated candidate") }
    }
}
