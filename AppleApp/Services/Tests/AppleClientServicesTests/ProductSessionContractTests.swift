import XCTest
@testable import AppleClientServices

final class ProductSessionContractTests: XCTestCase {
    func testOnlyExplicitLegacyMarkerAllowsLegacyRemoteFlow() {
        let legacy = ProductSessionContract(bundleMarker: "qfr.legacy.mesh.v1")
        XCTAssertEqual(legacy, .legacyMeshV1)
        XCTAssertTrue(legacy.permitsLegacyRemoteFlow)

        let product = ProductSessionContract(bundleMarker: "qfr.product-session.v1")
        XCTAssertEqual(product, .productSessionV1)
        XCTAssertFalse(product.permitsLegacyRemoteFlow)
    }

    func testMissingMalformedAndNewUnknownMarkersFailClosed() {
        let invalid: [Any?] = [
            nil, "", 1, true, "qfr.product-session.v2", " qfr.legacy.mesh.v1",
            "QFR.LEGACY.MESH.V1", "/console-engine/", "?engine=legacy",
            ["mode": "qfr.legacy.mesh.v1"]
        ]
        for marker in invalid {
            let contract = ProductSessionContract(bundleMarker: marker)
            XCTAssertEqual(contract, .unrecognized)
            XCTAssertFalse(contract.permitsLegacyRemoteFlow)
        }
    }
}
