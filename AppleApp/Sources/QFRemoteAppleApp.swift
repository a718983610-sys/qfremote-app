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
            .tint(obsidian ? Color(red: 0.62, green: 0.47, blue: 0.24) : .primary)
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
