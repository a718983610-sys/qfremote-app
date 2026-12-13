/// A directory entry describes a destination, not a grant of access.
/// Keep identity independent of copy, appearance, login and list position.
public enum AppSection: String, CaseIterable, Hashable, Identifiable, Sendable {
    case signIn, devices, remote, files, membership, settings, workspace, assistant
    public var id: Self { self }

    public enum Layout { case phone, pad }

    public enum Category: CaseIterable, Identifiable {
        case account, tools, support
        public var id: Self { self }

        public var heading: String {
            switch self {
            case .account: return "账号与权益"
            case .tools: return "连接与传输"
            case .support: return "设置与帮助"
            }
        }

        public func sections(for layout: Layout) -> [AppSection] {
            switch self {
            case .account: return [.signIn, .devices, .membership]
            case .tools: return layout == .pad ? [.remote, .workspace, .files] : [.remote, .files]
            case .support: return [.settings, .assistant]
            }
        }
    }

    public var title: String {
        switch self {
        case .signIn: return "登录"
        case .devices: return "设备名额"
        case .remote: return "远控"
        case .files: return "文件"
        case .membership: return "会员"
        case .settings: return "设置"
        case .workspace: return "工作台"
        case .assistant: return "本机演示 · 内置 AI"
        }
    }

    public var hint: String {
        switch self {
        case .signIn: return "管理登录状态，或前往官网注册和购买密钥"
        case .devices: return "查看电脑和移动设备的绑定名额"
        case .remote: return "打开设备列表，在列表中选择要连接的设备"
        case .files: return "选择目标设备，查看收件箱和发送记录"
        case .membership: return "查看会员权益和邀请活动"
        case .settings: return "查看签名状态，调整外观"
        case .workspace: return "打开 iPad 工作台，双目标仅供布局预览"
        case .assistant: return "只提供本机帮助，尚未接入在线助手"
        }
    }
}
