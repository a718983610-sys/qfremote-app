import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

private final class NoRemoteEntryRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

/// 真服务 HTTP helper：同源 app.qfremote.top，Cookie 鉴权与网页/安卓一致。
public struct LiveHTTP: Sendable {
    public let baseURL: URL
    public init(baseURL: URL = URL(string: "https://app.qfremote.top")!) { self.baseURL = baseURL }

    public func request(_ path: String, method: String = "GET", cookie: String? = nil,
                        json: [String: Any]? = nil, timeout: TimeInterval = 15,
                        requireDirectResponse: Bool = false) async throws -> (Data, HTTPURLResponse) {
        guard baseURL.scheme == "https", let url = URL(string: path, relativeTo: baseURL) else {
            throw ClientServiceError.unavailable
        }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.timeoutInterval = timeout
        if let cookie, !cookie.isEmpty { req.setValue(cookie, forHTTPHeaderField: "Cookie") }
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if let json {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: json)
        }
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = timeout
        if requireDirectResponse {
            config.urlCache = nil
            config.httpCookieStorage = nil
            req.cachePolicy = .reloadIgnoringLocalCacheData
        }
        let client = URLSession(configuration: config)
        defer { client.finishTasksAndInvalidate() }
        let (data, response) = try await client.data(for: req, delegate: requireDirectResponse ? NoRemoteEntryRedirect() : nil)
        guard let http = response as? HTTPURLResponse,
              !requireDirectResponse || http.url == url.absoluteURL else { throw ClientServiceError.invalidResponse }
        return (data, http)
    }

    public static func jsonObject(_ data: Data) throws -> [String: Any] {
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw ClientServiceError.invalidResponse
        }
        return obj
    }

    /// node//xxx → xxx（与网页 bareNodeId 同口径）。
    public static func bareNodeID(_ id: String) -> String {
        var s = id
        if s.hasPrefix("node//") { s.removeFirst(6) } else if s.hasPrefix("node/") { s.removeFirst(5) }
        return s
    }
}
