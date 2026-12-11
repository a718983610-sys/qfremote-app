import Foundation

public enum DemoReview: Equatable { case knownSetup, knownPrivacy, unknown }

public struct DemoAssistantResult: Equatable {
    public let review: DemoReview
    public let reply: String
}

public enum AssistantDemo {
    public static func answer(_ input: String, locallyAuthorized: Bool) throws -> DemoAssistantResult {
        guard locallyAuthorized else { throw ClientServiceError.unavailable }
        let key = input.trimmingCharacters(in: .whitespacesAndNewlines)
        switch key {
        case "如何连接":
            return DemoAssistantResult(review: .knownSetup, reply: "演示说明：真实连接需要服务端核验设备、会话及授权；本模式不会连接电脑。")
        case "隐私说明":
            return DemoAssistantResult(review: .knownPrivacy, reply: "演示输入只在本机生成固定说明，不发送给外部服务。")
        default:
            return DemoAssistantResult(review: .unknown, reply: "这段内容没有已知演示匹配。未审核通过，也未转交真实 AI。")
        }
    }
}

@MainActor public protocol ApprovedAssistantTransport {
    /// Must honor a separately verified user grant; no default network implementation.
    func requestReply(text: String, authorizationID: String) async throws -> String
}
