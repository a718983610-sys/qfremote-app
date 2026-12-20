import SwiftUI
import UIKit
import AppleClientServices
import QFRemoteAppleCore

@MainActor final class AppearancePresentation: ObservableObject {
    enum Preference: String, CaseIterable { case system, light, dark }
    @Published var preference: Preference = .system
    @Published var wantsObsidian = false
    @Published private(set) var iconIssue: String?
    private var switching = false
    private var intendedIcon: String?

    var scheme: ColorScheme? {
        switch preference {
        case .system: return nil
        case .light: return .light
        case .dark: return .dark
        }
    }

    func reconcileIcon(tier: MembershipTier) {
        let app = UIApplication.shared
        intendedIcon = AppearancePolicy.alternateIcon(for: tier, platformAllows: app.supportsAlternateIcons)
        applyIconIfNeeded()
    }

    private func applyIconIfNeeded() {
        let app = UIApplication.shared
        guard app.supportsAlternateIcons, !switching, app.alternateIconName != intendedIcon else { return }
        let attempted = intendedIcon
        switching = true
        app.setAlternateIconName(attempted) { error in
            let failed = error != nil
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.switching = false
                self.iconIssue = failed ? "系统未确认更换 App 图标。" : nil
                if self.intendedIcon != attempted { self.applyIconIfNeeded() }
            }
        }
    }
}

struct AppearancePanel: View {
    @EnvironmentObject var appearance: AppearancePresentation
    @EnvironmentObject private var account: AccountPresentation
    let isPro: Bool
    var body: some View {
        let currentTier = account.account?.effectiveTier(at: Date())
        VStack(alignment: .leading, spacing: 8) {
            Picker("外观", selection: $appearance.preference) {
                Text("随系统").tag(AppearancePresentation.Preference.system)
                Text("浅色").tag(AppearancePresentation.Preference.light)
                Text("深色").tag(AppearancePresentation.Preference.dark)
            }
            if isPro && currentTier == .pro {
                Toggle("曜石配色", isOn: $appearance.wantsObsidian)
                    .panelCard(selected: appearance.wantsObsidian)
            } else {
                Text("曜石配色需要已核验的 Pro 权益。")
            }
            if let issue = appearance.iconIssue { Text(issue).foregroundStyle(.secondary) }
            Text("外观只在本机变化。自定义主题生成、上传、保存及同步均未接入。")
                .font(.footnote)
            Text("远程连接与权限").font(.subheadline.weight(.semibold))
                .accessibilityAddTraits(.isHeader)
            Text("QFCore 候选按设备与会话核对授权。查看、操作与剪贴板权限分开。AI 桥接暂未开放。")
                .font(.footnote).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}
