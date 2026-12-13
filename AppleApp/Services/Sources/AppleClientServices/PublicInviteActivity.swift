import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Read-only, public launch status. Never probe a personal invitation or infer eligibility.
public enum PublicInviteActivity: Equatable, Sendable {
    case open, notLaunched, ended, unavailable

    static let statusURL = URL(string: "https://app.qfremote.top/growth/api/activity")!
    static let explanationURL = URL(string: "https://app.qfremote.top/growth/activity")!
    static let resourceTimeout: TimeInterval = 15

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
        config.timeoutIntervalForResource = resourceTimeout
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
    public struct Explanation: Identifiable, Equatable {
        public let id: UUID
        public let url: URL
    }
    public struct Expiry: Equatable {
        let generation: UUID
        public let date: Date
    }
    public private(set) var phase: Phase = .unknown
    public private(set) var generation = UUID()
    public private(set) var explanation: Explanation?
    public private(set) var expiry: Expiry?
    private var wantsExplanation = false

    public init() {}

    public mutating func reset() { self = Self() }

    public mutating func requestExplanation() {
        guard phase == .open, explanation == nil else { return }
        reset()
        wantsExplanation = true
    }

    /// An interactive dismissal must not refresh or clear a newer account's sheet.
    public mutating func dismissExplanation(_ ticket: UUID, at now: Date) {
        guard explanation?.id == ticket else { return }
        expire(ticket, at: now)
    }

    public mutating func begin(_ ticket: UUID, at now: Date) -> Bool {
        guard generation == ticket, phase == .unknown else { return false }
        guard let cutoff = ActivityAvailability.endExclusive else {
            phase = .unavailable
            return false
        }
        guard now < cutoff else {
            phase = .ended
            return false
        }
        phase = .loading
        // Bound the UI independently of a stalled transport or a delayed callback.
        let timeout = now.addingTimeInterval(PublicInviteActivity.resourceTimeout + 1)
        expiry = Expiry(generation: ticket, date: min(timeout, cutoff))
        return true
    }

    @discardableResult
    public mutating func finish(_ answer: PublicInviteActivity, ticket: UUID, at now: Date) -> URL? {
        guard ticket == generation, phase == .loading else { return nil }
        defer { wantsExplanation = false }
        guard let cutoff = ActivityAvailability.endExclusive, let pending = expiry,
              now < pending.date, now < cutoff else {
            expire(ticket, at: now)
            return nil
        }
        expiry = Expiry(generation: ticket, date: min(now.addingTimeInterval(60), cutoff))
        switch answer {
        case .open:
            guard ActivityAvailability.evaluate(now: now, serverOpen: true) == .open else {
                phase = .unavailable
                return nil
            }
            phase = .open
            if wantsExplanation {
                explanation = Explanation(id: ticket, url: PublicInviteActivity.explanationURL)
            }
            return explanation?.url
        case .notLaunched: phase = .notLaunched
        case .ended: phase = .ended; expiry = nil
        case .unavailable: phase = .unavailable
        }
        return nil
    }

    /// A loading timeout may arrive after the same ticket acquired a fresh display lifetime.
    public mutating func expireIfDue(_ expected: Expiry, at now: Date) {
        guard expiry == expected, now >= expected.date else { return }
        expire(expected.generation, at: now)
    }

    public mutating func expire(_ ticket: UUID, at now: Date) {
        guard generation == ticket, phase != .ended else { return }
        let ended = ActivityAvailability.evaluate(now: now, serverOpen: nil) == .ended
        phase = ended ? .ended : (phase == .loading ? .unavailable : .unknown)
        explanation = nil
        expiry = nil
        wantsExplanation = false
    }
}
