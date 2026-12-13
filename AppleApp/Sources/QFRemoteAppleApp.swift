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
            .onChange(of: tier) { next in
                appearance.reconcileMembership(tier: next)
                if scene == .active { appearance.reconcileIcon(tier: next) }
            }
            .onChange(of: scene) { next in
                if next == .active {
                    let current = account.account?.effectiveTier(at: Date()) ?? .none
                    appearance.reconcileMembership(tier: current)
                    appearance.reconcileIcon(tier: current)
                }
            }
            .onAppear {
                appearance.reconcileMembership(tier: tier)
                if scene == .active { appearance.reconcileIcon(tier: tier) }
            }
        }
    }
}
