import Foundation
import Security

@MainActor public struct KeychainVault: CredentialVault {
    private let service: String
    public init(service: String) { self.service = service }

    private var selector: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: "native-session",
            kSecAttrSynchronizable as String: false
        ]
    }

    public func read() throws -> ShortCredential? {
        var query = selector
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var value: CFTypeRef?
        let result = SecItemCopyMatching(query as CFDictionary, &value)
        if result == errSecItemNotFound { return nil }
        guard result == errSecSuccess, let data = value as? Data else { throw ClientServiceError.secureStorageUnavailable }
        return try JSONDecoder().decode(ShortCredential.self, from: data)
    }

    public func store(_ credential: ShortCredential) throws {
        let data = try JSONEncoder().encode(credential)
        let updated = SecItemUpdate(selector as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if updated == errSecSuccess { return }
        guard updated == errSecItemNotFound else { throw ClientServiceError.secureStorageUnavailable }
        var item = selector
        item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        item[kSecValueData as String] = data
        guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw ClientServiceError.secureStorageUnavailable }
    }

    public func clear() throws {
        let result = SecItemDelete(selector as CFDictionary)
        guard result == errSecSuccess || result == errSecItemNotFound else { throw ClientServiceError.secureStorageUnavailable }
    }
}
