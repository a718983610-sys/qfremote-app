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
}
