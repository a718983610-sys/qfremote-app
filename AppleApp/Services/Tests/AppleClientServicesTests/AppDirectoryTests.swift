import XCTest
import AppleClientServices

final class AppDirectoryTests: XCTestCase {
    private func routes(_ layout: AppSection.Layout) -> [AppSection] {
        AppSection.Category.allCases.flatMap { $0.sections(for: layout) }
    }

    func testEachDestinationAppearsOnceAndOnlyPadIncludesWorkspace() {
        let pad = routes(.pad)
        let phone = routes(.phone)
        XCTAssertEqual(Set(pad), Set(AppSection.allCases))
        XCTAssertEqual(pad.count, AppSection.allCases.count)
        XCTAssertEqual(phone, pad.filter { $0 != .workspace })
        XCTAssertFalse(phone.contains(.workspace))
        XCTAssertEqual(phone.first, .signIn)
    }

    func testGroupAndAccessibleNamesRemainDistinct() {
        for layout in [AppSection.Layout.phone, .pad] {
            let entries = routes(layout)
            XCTAssertEqual(Set(entries.map(\.title)).count, entries.count)
            XCTAssertEqual(Set(entries.map(\.hint)).count, entries.count)
            XCTAssertTrue(entries.allSatisfy { !$0.title.isEmpty && !$0.hint.isEmpty && $0.id == $0 })
            for category in AppSection.Category.allCases {
                XCTAssertFalse(category.heading.isEmpty)
                XCTAssertFalse(category.sections(for: layout).isEmpty)
            }
        }
    }

    func testLocalHelpIsIdentifiedBeforeEnteringEvenWithHintsOff() {
        XCTAssertTrue(AppSection.assistant.title.hasPrefix("本机演示"))
        XCTAssertTrue(AppSection.assistant.hint.contains("未接入"))
        XCTAssertTrue(AppSection.workspace.hint.contains("预览"))
    }

    func testDeviceAllowanceAndRemoteDeviceListAreNotInterchangeable() {
        XCTAssertTrue(AppSection.Category.account.sections(for: .phone).contains(.devices))
        XCTAssertTrue(AppSection.devices.title.contains("名额"))
        XCTAssertTrue(AppSection.devices.hint.contains("绑定"))
        XCTAssertTrue(AppSection.Category.tools.sections(for: .pad).contains(.remote))
        XCTAssertTrue(AppSection.remote.hint.contains("设备列表"))
    }
}
