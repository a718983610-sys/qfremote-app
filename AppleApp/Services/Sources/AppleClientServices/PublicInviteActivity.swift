import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Read-only, public launch status. Never probe a personal invitation or infer eligibility.
public enum PublicInviteActivity: Equatable, Sendable {
    case open, notLaunched, ended, unavailable

    static let statusURL = URL(string: "https://app.qfremote.top/growth/api/activity")!
    static let explanationURL = URL(string: "https://app.qfremote.top/growth/activity")!

    static func request() -> URLRequest {
        var request = URLRequest(url: statusURL, cachePolicy: .reloadIgnoringLocalCacheData,
                                 timeoutInterval: 10)
        request.httpMethod = "GET"
        request.httpShouldHandleCookies = false
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("no-cache, no-store", forHTTPHeaderField: "Cache-Control")
        return request
    }

    static func configuration() -> URLSessionConfiguration {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.urlCredentialStorage = nil
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.timeoutIntervalForResource = 15
        return config
    }

    final class NoRedirect: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask,
                        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                        completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }

    public static func fetch() async -> Self {
        guard !Task.isCancelled else { return .unavailable }
        if ActivityAvailability.evaluate(now: Date(), serverOpen: nil) == .ended { return .ended }
        let session = URLSession(configuration: configuration(), delegate: NoRedirect(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        do {
            let (data, response) = try await session.data(for: request())
            guard !Task.isCancelled else { return .unavailable }
            return decode(data, response: response, now: Date())
        } catch {
            return .unavailable
        }
    }

    private struct Payload: Decodable {
        let ok: Bool
        let state: String
        let entranceVisible: Bool
        let endInclusive: String
        let automaticExtension: Bool
    }

    static func decode(_ data: Data, response: URLResponse, now: Date) -> Self {
        if ActivityAvailability.evaluate(now: now, serverOpen: nil) == .ended { return .ended }
        guard let http = response as? HTTPURLResponse, http.statusCode == 200,
              http.url == statusURL, http.mimeType?.lowercased() == "application/json",
              (http.value(forHTTPHeaderField: "Age") ?? "0") == "0",
              data.count <= 16_384,
              let reply = try? JSONDecoder().decode(Payload.self, from: data),
              reply.ok, reply.endInclusive == "2030-01-01", !reply.automaticExtension else {
            return .unavailable
        }
        switch (reply.state, reply.entranceVisible) {
        case ("open", true):
            return ActivityAvailability.evaluate(now: now, serverOpen: true) == .open ? .open : .unavailable
        case ("not_launched", false): return .notLaunched
        case ("ended", false): return .ended
        default: return .unavailable
        }
    }
}

/// No disk or response cache. A new user gesture rechecks launch status before
/// opening the informational page, never a personalized page or an award flow.
public struct PublicInvitePresentation {
    public enum Phase: Equatable { case unknown, loading, unavailable, notLaunched, open, ended }
    public private(set) var phase: Phase = .unknown
    public private(set) var generation = UUID()
    private var wantsExplanation = false

    public init() {}

    public mutating func reset() { self = Self() }

    public mutating func requestExplanation() {
        guard phase == .open else { return }
        reset()
        wantsExplanation = true
    }

    public mutating func begin(_ ticket: UUID, at now: Date) -> Bool {
        guard generation == ticket, phase == .unknown else { return false }
        if ActivityAvailability.evaluate(now: now, serverOpen: nil) == .ended {
            phase = .ended
            return false
        }
        phase = .loading
        return true
    }

    public mutating func finish(_ answer: PublicInviteActivity, ticket: UUID, at now: Date) -> URL? {
        guard ticket == generation, phase == .loading else { return nil }
        defer { wantsExplanation = false }
        if ActivityAvailability.evaluate(now: now, serverOpen: nil) == .ended {
            phase = .ended
            return nil
        }
        switch answer {
        case .open:
            guard ActivityAvailability.evaluate(now: now, serverOpen: true) == .open else {
                phase = .unavailable
                return nil
            }
            phase = .open
            return wantsExplanation ? PublicInviteActivity.explanationURL : nil
        case .notLaunched: phase = .notLaunched
        case .ended: phase = .ended
        case .unavailable: phase = .unavailable
        }
        return nil
    }

    public mutating func expire(_ ticket: UUID, at now: Date) {
        guard generation == ticket, phase != .ended else { return }
        phase = ActivityAvailability.evaluate(now: now, serverOpen: nil) == .ended ? .ended : .unknown
        wantsExplanation = false
    }
}
