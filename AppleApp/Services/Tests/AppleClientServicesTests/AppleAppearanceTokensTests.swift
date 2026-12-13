import Foundation
import XCTest
import AppleClientServices

final class AppleAppearanceTokensTests: XCTestCase {
    func testRenderedComponentsAndGeometryFollowTheSharedSource() throws {
        // Read the canonical checkout, never a second set of expected swatches.
        let root = (0..<5).reduce(URL(fileURLWithPath: #filePath)) { url, _ in url.deletingLastPathComponent() }
        let data = try Data(contentsOf: root.appendingPathComponent("design-tokens/tokens.json"))
        let source = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let colors = try XCTUnwrap(source["color"] as? [String: [String: Any]])
        XCTAssertEqual(Set(colors.keys), Set(QFDesignTokens.ColorKey.allCases.map(\.rawValue)))
        for role in QFDesignTokens.ColorKey.allCases {
            for dark in [false, true] {
                let hex = try XCTUnwrap(colors[role.rawValue]?[dark ? "dark" : "light"] as? String)
                let expected = try XCTUnwrap(UInt32(hex.dropFirst(), radix: 16))
                XCTAssertEqual(QFDesignTokens.rgb(role, dark: dark), expected, role.rawValue)
                let color = role.sRGB(dark: dark)
                XCTAssertEqual(color.red, Double((expected >> 16) & 255) / 255, role.rawValue)
                XCTAssertEqual(color.green, Double((expected >> 8) & 255) / 255, role.rawValue)
                XCTAssertEqual(color.blue, Double(expected & 255) / 255, role.rawValue)
            }
        }
        let radius = try XCTUnwrap(source["radius"] as? [String: Int])
        let spacing = try XCTUnwrap(source["spacing"] as? [String: Int])
        XCTAssertEqual(QFDesignTokens.rCard, radius["rCard"])
        XCTAssertEqual(QFDesignTokens.sp2, spacing["sp2"])
        XCTAssertEqual(QFDesignTokens.sp3, spacing["sp3"])
    }

    func testIncreasedContrastPromotesSecondaryTextButKeepsSemanticColors() {
        for dark in [false, true] {
            for role in QFDesignTokens.ColorKey.allCases {
                let expected = (role == .textSecondary ? QFDesignTokens.ColorKey.textPrimary : role).sRGB(dark: dark)
                let actual = role.sRGB(dark: dark, increasedContrast: true)
                XCTAssertEqual(actual.red, expected.red)
                XCTAssertEqual(actual.green, expected.green)
                XCTAssertEqual(actual.blue, expected.blue)
            }
        }
    }
}
