import Foundation

/// This marker is a deployment selection, not a URL, server response, or user preference.
/// A recognized product marker does not imply that an authenticated gateway is available.
public enum ProductSessionContract: Equatable, Sendable {
    case legacyMeshV1
    case productSessionV1
    case unrecognized

    public static let bundled = ProductSessionContract(
        bundleMarker: Bundle.main.infoDictionary?["QFRProductSessionContract"]
    )

    public init(bundleMarker: Any?) {
        switch bundleMarker as? String {
        case "qfr.legacy.mesh.v1": self = .legacyMeshV1
        case "qfr.product-session.v1": self = .productSessionV1
        default: self = .unrecognized
        }
    }

    public var permitsLegacyRemoteFlow: Bool { self == .legacyMeshV1 }
}
