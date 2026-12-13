import SwiftUI
import UIKit
import AppleClientServices
import QFRemoteAppleCore

@MainActor final class AppearancePresentation: ObservableObject {
    @Published var settings = LocalAppearanceSettings()
    @Published private(set) var feedback = AppearanceLifecycle.Feedback.checking
    @Published private(set) var restoring = true
    private var lifecycle = AppearanceLifecycle()
    private weak var boundAccount: AccountPresentation?
    private var pendingReadback: Task<Void, Never>?

    var wantsObsidian: Bool {
        guard let boundAccount else { return false }
        return visible(boundAccount, at: Date()).obsidian
    }

    func restored() { if restoring { restoring = false } }

    func review(_ model: AccountPresentation, at now: Date) -> AppearanceReview {
        AppearanceReview(account: model.account, checking: restoring || model.busy, at: now)
    }

    func visible(_ model: AccountPresentation, at now: Date) -> LocalAppearanceSettings {
        lifecycle.visible(settings, for: review(model, at: now), at: now)
    }

    func reconcile(_ model: AccountPresentation, active: Bool, retry: Bool = false) {
        boundAccount = model
        let now = Date()
        let app = UIApplication.shared
        var choices = settings
        let snapshot = review(model, at: now)
        let action = lifecycle.reconcile(snapshot, at: now, choices: &choices,
            active: active && app.applicationState == .active,
            supported: app.supportsAlternateIcons, current: app.alternateIconName, retry: retry)
        if choices != settings { settings = choices }
        if feedback != lifecycle.feedback { feedback = lifecycle.feedback }
        guard case let .change(target)? = action, let ticket = lifecycle.requestID else { return }
        // A missing callback must not leave the settings page spinning indefinitely.
        // Read the OS state again; a mismatch requires a deliberate manual retry.
        pendingReadback = Task { @MainActor [weak self] in
            do { try await Task.sleep(for: .seconds(16)) }
            catch { return }
            self?.finish(ticket, accepted: false)
        }
        app.setAlternateIconName(target) { error in
            let accepted = error == nil
            Task { @MainActor [weak self] in self?.finish(ticket, accepted: accepted) }
        }
    }

    private func finish(_ ticket: UUID, accepted: Bool) {
        guard lifecycle.finish(ticket, accepted: accepted, observed: UIApplication.shared.alternateIconName) else { return }
        pendingReadback?.cancel()
        pendingReadback = nil
        // Never use the tier captured when the system prompt was opened.
        if let boundAccount { reconcile(boundAccount, active: true) }
    }
}

struct AppearancePanel: View {
    @EnvironmentObject var appearance: AppearancePresentation
    @EnvironmentObject private var account: AccountPresentation
    let isPro: Bool

    var body: some View {
        let snapshot = appearance.review(account, at: Date())
        let currentTier = snapshot.tier
        VStack(alignment: .leading, spacing: CGFloat(QFDesignTokens.sp3)) {
            PanelHeading("外观模式") {
                Picker("外观模式", selection: Binding(
                    get: { appearance.visible(account, at: Date()).mode },
                    set: { mode in
                        guard !snapshot.checking, snapshot == appearance.review(account, at: Date()) else { return }
                        appearance.settings.mode = mode
                    }
                )) {
                    Text("随系统").tag(LocalAppearanceSettings.Mode.system)
                    Text("浅色").tag(LocalAppearanceSettings.Mode.light)
                    Text("深色").tag(LocalAppearanceSettings.Mode.dark)
                }
                .pickerStyle(.menu)
                .frame(minHeight: 44)
                .disabled(appearance.restoring || account.busy)
                .accessibilityIdentifier("appearance.mode")
            }
            Divider()
            if isPro && currentTier == .pro {
                VStack(alignment: .leading, spacing: CGFloat(QFDesignTokens.sp2)) {
                    Toggle(isOn: Binding(
                        get: { appearance.visible(account, at: Date()).obsidian },
                        set: { value in
                            guard snapshot == appearance.review(account, at: Date()) else { return }
                            appearance.settings.setObsidian(value, tier: currentTier)
                        }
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
            } else if !appearance.restoring && !account.busy {
                Label("曜石强调色需要已核验的 Pro 权益。", systemImage: "lock")
                    .font(.footnote)
                    .foregroundStyle(Color.qf(.textSecondary))
                    .accessibilityIdentifier("appearance.obsidianLocked")
            }
            let feedback: AppearanceLifecycle.Feedback = appearance.restoring || account.busy ? .checking : appearance.feedback
            if let issue = feedback.message {
                let waiting = feedback == .checking || feedback == .changing
                VStack(alignment: .leading, spacing: CGFloat(QFDesignTokens.sp2)) {
                    Label {
                        Text(issue).foregroundStyle(Color.qf(.textPrimary))
                            .fixedSize(horizontal: false, vertical: true)
                    } icon: {
                        if waiting {
                            ProgressView().accessibilityHidden(true)
                        } else {
                            Image(systemName: "exclamationmark.circle").foregroundStyle(Color.qf(.warning))
                        }
                    }
                    .font(.footnote.weight(.medium))
                    .accessibilityLabel(issue)
                    .accessibilityIdentifier(waiting ? "appearance.pending" : "appearance.iconIssue")
                    if feedback == .retry && UIApplication.shared.supportsAlternateIcons {
                        Button("重新尝试") {
                            guard snapshot == appearance.review(account, at: Date()) else { return }
                            appearance.reconcile(account, active: true, retry: true)
                        }
                        .panelButtonStyle()
                        .accessibilityLabel("重新尝试更换 App 图标")
                        .accessibilityIdentifier("appearance.retryIcon")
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
