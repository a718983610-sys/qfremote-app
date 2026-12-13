import SwiftUI
import UIKit
import AppleClientServices
import QFRemoteAppleCore

@main
@MainActor
struct QFRemoteAppleApp: App {
    @StateObject private var account = AccountPresentation(coordinator: AccountCoordinator(
        api: LiveNativeAccountAPI(deviceID: UIDevice.current.identifierForVendor?.uuidString ?? ""), vault: KeychainVault(service: "top.qfremote.apple.p0.session")
    ))
    @StateObject private var appearance = AppearancePresentation()

    var body: some Scene {
        WindowGroup {
            AppleRoot()
                .environmentObject(account)
                .environmentObject(appearance)
                .task { await account.refresh() }
        }
    }
}

private struct AppleRoot: View {
    @EnvironmentObject private var account: AccountPresentation
    @EnvironmentObject private var appearance: AppearancePresentation
    @Environment(\.scenePhase) private var scene

    var body: some View {
        TimelineView(.periodic(from: .now, by: 60)) { moment in
            let tier = account.account?.effectiveTier(at: moment.date) ?? .none
            let obsidian = appearance.wantsObsidian && AppearancePolicy.allowsObsidian(for: tier)
            Group {
                if UIDevice.current.userInterfaceIdiom == .pad { PadWorkspace() }
                else { PhoneNavigation() }
            }
            .preferredColorScheme(appearance.scheme)
            .tint(obsidian ? Color.qf(.obsidianAccent) : Color.qf(.brand))
            .onChange(of: account.account?.session.accountID) { _ in
                // Even two Pro accounts must not inherit one another's selections.
                appearance.settings.reconcile(tier: tier, accountChanged: true)
            }
            .onChange(of: tier) { nextTier in
                appearance.settings.reconcile(tier: nextTier, accountChanged: false)
                if scene == .active { appearance.reconcileIcon(tier: nextTier) }
            }
            .onChange(of: scene) { next in
                if next == .active {
                    let currentTier = account.account?.effectiveTier(at: Date()) ?? .none
                    appearance.settings.reconcile(tier: currentTier, accountChanged: false)
                    appearance.reconcileIcon(tier: currentTier)
                }
            }
            .onAppear {
                if scene == .active { appearance.reconcileIcon(tier: tier) }
            }
        }
    }
}

extension Color {
    /// Resolve at the rendered view's traits, not a cached device-wide appearance.
    static func qf(_ role: QFDesignTokens.ColorKey) -> Color {
        Color(uiColor: UIColor { traits in
            let rgb = role.sRGB(dark: traits.userInterfaceStyle == .dark,
                                increasedContrast: traits.accessibilityContrast == .high)
            return UIColor(red: CGFloat(rgb.red), green: CGFloat(rgb.green),
                           blue: CGFloat(rgb.blue), alpha: 1)
        })
    }
}
