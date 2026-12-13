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
                .task {
                    await account.refresh()
                    appearance.restored()
                }
        }
    }
}

private struct AppleRoot: View {
    @EnvironmentObject private var account: AccountPresentation
    @EnvironmentObject private var appearance: AppearancePresentation
    @Environment(\.scenePhase) private var scene

    var body: some View {
        let start = Date()
        let dates = appearance.review(account, at: start).redrawDates(from: start)
        TimelineView(.explicit(dates)) { _ in
            // Re-evaluate wall time, not a cached timeline tick, after suspension.
            let now = Date()
            let review = appearance.review(account, at: now)
            let visible = appearance.visible(account, at: now)
            let obsidian = visible.obsidian && AppearancePolicy.allowsObsidian(for: review.tier)
            Group {
                if UIDevice.current.userInterfaceIdiom == .pad { PadWorkspace() }
                else { PhoneNavigation() }
            }
            .preferredColorScheme(visible.mode == .system ? nil : visible.mode == .dark ? .dark : .light)
            .tint(obsidian ? Color.qf(.obsidianAccent) : Color.qf(.brand))
            .onChange(of: review) { _ in
                appearance.reconcile(account, active: scene == .active)
            }
            .onChange(of: scene) { next in
                if next == .active { appearance.reconcile(account, active: true) }
            }
            .onAppear { appearance.reconcile(account, active: scene == .active) }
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
