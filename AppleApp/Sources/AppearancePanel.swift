import SwiftUI
import UIKit
import AppleClientServices
import QFRemoteAppleCore

@MainActor final class AppearancePresentation: ObservableObject {
    @Published var settings = LocalAppearanceSettings()
    @Published private(set) var iconIssue: String?
    private var switching = false
    private var previousFailure = false
    private var pendingTier: MembershipTier = .none

    var wantsObsidian: Bool { settings.obsidian }
    var scheme: ColorScheme? {
        switch settings.mode {
        case .system: return nil
        case .light: return .light
        case .dark: return .dark
        }
    }

    func reconcileIcon(tier: MembershipTier, retry: Bool = false) {
        if pendingTier != tier || retry { previousFailure = false }
        pendingTier = tier
        applyIconIfNeeded()
    }

    private func applyIconIfNeeded() {
        let app = UIApplication.shared
        guard !switching, app.applicationState == .active else { return }
        let tier = pendingTier
        switch AppearancePolicy.iconAction(for: tier, platformAllows: app.supportsAlternateIcons,
                                           currentIcon: app.alternateIconName, previousFailure: previousFailure) {
        case .unchanged:
            previousFailure = false
            iconIssue = nil
        case .awaitingRetry:
            return
        case .unavailable:
            previousFailure = false
            iconIssue = "当前系统不支持更换 App 图标。会员权益不受影响。"
        case .change(let target):
            switching = true
            iconIssue = nil
            app.setAlternateIconName(target) { error in
                let failed = error != nil
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    self.switching = false
                    if self.pendingTier != tier {
                        self.applyIconIfNeeded()
                        return
                    }
                    let confirmed = !failed && UIApplication.shared.alternateIconName == target
                    self.previousFailure = !confirmed
                    self.iconIssue = confirmed ? nil : "系统未确认更换 App 图标。会员权益不受影响。"
                }
            }
        }
    }
}

struct AppearancePanel: View {
    @EnvironmentObject var appearance: AppearancePresentation
    @EnvironmentObject private var account: AccountPresentation
    let isPro: Bool

    private var currentTier: MembershipTier { account.account?.effectiveTier(at: Date()) ?? .none }

    var body: some View {
        VStack(alignment: .leading, spacing: CGFloat(QFDesignTokens.sp3)) {
            PanelHeading("外观模式") {
                Picker("外观模式", selection: $appearance.settings.mode) {
                    Text("随系统").tag(LocalAppearanceSettings.Mode.system)
                    Text("浅色").tag(LocalAppearanceSettings.Mode.light)
                    Text("深色").tag(LocalAppearanceSettings.Mode.dark)
                }
                .pickerStyle(.menu)
                .frame(minHeight: 44)
                .accessibilityIdentifier("appearance.mode")
            }
            Divider()
            if isPro && currentTier == .pro {
                VStack(alignment: .leading, spacing: CGFloat(QFDesignTokens.sp2)) {
                    Toggle(isOn: Binding(
                        get: { appearance.wantsObsidian },
                        set: { appearance.settings.setObsidian($0, tier: currentTier) }
                    )) {
                        Text("曜石强调色")
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("appearance.obsidian")
                    Text("更改应用强调色、选中边框和部分导航图标的样式，不改变明暗模式。")
                        .font(.footnote)
                        .foregroundStyle(Color.qf(.textSecondary))
                }
                .panelCard(selected: appearance.wantsObsidian)
            } else {
                Label("曜石强调色需要已核验的 Pro 权益。", systemImage: "lock")
                    .font(.footnote)
                    .foregroundStyle(Color.qf(.textSecondary))
                    .accessibilityIdentifier("appearance.obsidianLocked")
            }
            if let issue = appearance.iconIssue {
                VStack(alignment: .leading, spacing: CGFloat(QFDesignTokens.sp2)) {
                    Label {
                        Text(issue).foregroundStyle(Color.qf(.textPrimary))
                    } icon: {
                        Image(systemName: "exclamationmark.circle").foregroundStyle(Color.qf(.warning))
                    }
                    .font(.footnote.weight(.medium))
                    .accessibilityLabel(issue)
                    .accessibilityIdentifier("appearance.iconIssue")
                    if UIApplication.shared.supportsAlternateIcons {
                        Button("重新尝试") { appearance.reconcileIcon(tier: currentTier, retry: true) }
                            .panelButtonStyle()
                    }
                }
                .panelCard()
            }
            Text("外观设置仅在本次使用期间生效，切换账号后会恢复默认。")
                .font(.footnote)
                .foregroundStyle(Color.qf(.textSecondary))
            Text("其他预设主题、AI 自定义主题、图片上传、保存和跨设备同步暂不可用。")
                .font(.footnote)
                .foregroundStyle(Color.qf(.textSecondary))
                .accessibilityIdentifier("appearance.customUnavailable")
        }
        .fixedSize(horizontal: false, vertical: true)
        .multilineTextAlignment(.leading)
    }
}
