import Foundation
import CoreFoundation

/// files-core records downloadedAt before streaming the body. It does not mean
/// a local copy exists. An on-time request may receive a late acknowledgement.
public enum TransferRecordState: String, Sendable {
    case staged = "待接收"
    case requested = "已请求下载，待回执"
    case delivered = "已送达"
    case expired = "已过期"
    case unverified = "状态待核对"
}

extension TransferFileItem {
    public var recordState: TransferRecordState {
        guard !invalidTimestamp, size > 0, !toNode.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              let createdAt, let expiresAt, createdAt < expiresAt else { return .unverified }
        if let downloadedAt, !(createdAt...expiresAt).contains(downloadedAt) { return .unverified }
        switch status {
        case "staged" where deliveredAt == nil:
            return downloadedAt == nil ? .staged : .requested
        case "expired" where deliveredAt == nil:
            return .expired
        case "delivered":
            // Legacy records may lack downloadedAt. Require the actual delivery
            // time and reject a delivery preceding creation or any known request.
            guard let deliveredAt, deliveredAt >= (downloadedAt ?? createdAt) else { return .unverified }
            return .delivered
        default:
            return .unverified
        }
    }

    /// Only enables the manual confirmation, never acknowledges on its own.
    public func canConfirmSaved(hasLocalDownload: Bool) -> Bool {
        switch recordState {
        case .requested: return true
        case .staged: return hasLocalDownload
        default: return false
        }
    }
}

extension LiveTransferAPI {
    // NSNumber also bridges JSON booleans. Never make 'true' a byte or a
    // timestamp, truncate a fraction, or feed unbounded numbers to date formatters.
    static func positiveInteger(_ raw: Any?) -> Int64? {
        guard let value = raw as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID(),
              value.int64Value > 0, value.compare(NSNumber(value: value.int64Value)) == .orderedSame
        else { return nil }
        return value.int64Value
    }

    static func recordDate(_ raw: Any?) -> Date? {
        guard let ms = positiveInteger(raw), ms <= 253_402_300_799_999 else { return nil }
        return Date(timeIntervalSince1970: Double(ms) / 1000)
    }
}
