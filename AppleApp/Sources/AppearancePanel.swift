import SwiftUI
import UIKit
import AppleClientServices
import QFRemoteAppleCore

@MainActor final class AppearancePresentation: ObservableObject {
    enum Preference: String, CaseIterable { case system, light, dark }
    @Published var preference: Preference = .system
    @Published var wantsObsidian = false
    @Published var themeId = "classic"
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
        // Reconcile paid appearance on every entitlement transition, even outside Settings.
        if !AppearancePolicy.allowsObsidian(for: tier) {
            wantsObsidian = false
        }
        if themeId == "custom" || !AppearancePolicy.allowsTheme(themeId, tier: tier) {
            themeId = "classic"
            preference = .light
        }
        let app = UIApplication.shared
        intendedIcon = AppearancePolicy.alternateIcon(for: tier, platformAllows: app.supportsAlternateIcons)
        applyIconIfNeeded()
    }

    func retryIconChange() { applyIconIfNeeded() }

    private func applyIconIfNeeded() {
        let app = UIApplication.shared
        guard !switching else { return }
        guard app.supportsAlternateIcons else {
            iconIssue = intendedIcon == nil ? nil : "当前系统不支持更换 App 图标。"
            return
        }
        guard app.alternateIconName != intendedIcon else {
            iconIssue = nil
            return
        }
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
    let isPro: Bool
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            PanelHeading("外观") {
                Picker("外观", selection: $appearance.preference) {
                    Text("随系统").tag(AppearancePresentation.Preference.system)
                    Text("浅色").tag(AppearancePresentation.Preference.light)
                    Text("深色").tag(AppearancePresentation.Preference.dark)
                }
                .pickerStyle(.menu)
            }
            Divider()
            PanelHeading("主题") {
                Picker("主题", selection: $appearance.themeId) {
                    ForEach(AppearancePolicy.catalog.filter { $0.id != "custom" && (!$0.pro || isPro) }, id: \.id) { t in
                        Text(t.name).tag(t.id)
                    }
                }
                .pickerStyle(.menu)
            }
            .onAppear { reconcileSelection() }
            .onChange(of: isPro) { _ in reconcileSelection() }
            .onChange(of: appearance.themeId) { id in
                if !AppearancePolicy.allowsTheme(id, tier: isPro ? .pro : .standard) { appearance.themeId = "classic" }
                else if let t = AppearancePolicy.catalog.first(where: { $0.id == id }) { appearance.preference = t.dark ? .dark : .light }
            }
            if isPro { Toggle("曜石配色", isOn: $appearance.wantsObsidian) }
            else {
                Label("黑金主题与曜石配色需要已核验的 Pro 权益。", systemImage: "lock")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            if let issue = appearance.iconIssue {
                VStack(alignment: .leading, spacing: 8) {
                    Label {
                        Text(issue).foregroundStyle(.primary)
                    } icon: {
                        Image(systemName: "exclamationmark.circle").foregroundStyle(Color.orange)
                    }
                    .font(.footnote.weight(.medium))
                    .accessibilityLabel(issue)
                    if UIApplication.shared.supportsAlternateIcons {
                        Button("重新尝试") { appearance.retryIconChange() }
                            .panelButtonStyle()
                    }
                }
                .panelCard()
            }
            Text("外观只在本机变化。自定义主题生成、上传、保存及同步均未接入。")
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
    }

    private func reconcileSelection() {
        if appearance.themeId == "custom" ||
            !AppearancePolicy.allowsTheme(appearance.themeId, tier: isPro ? .pro : .standard) {
            appearance.themeId = "classic"
        }
    }
}
