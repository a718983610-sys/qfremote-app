import SwiftUI
import UIKit
import AppleClientServices
import QFRemoteAppleCore

@main
@MainActor
struct QFRemoteAppleApp: App {
    @StateObject private var account: AccountPresentation
    @StateObject private var appearance = AppearancePresentation()

    private let verifiedProduct: NativeProductComposition?

    init() {
        verifiedProduct = nil
        _account = StateObject(wrappedValue: Self.makeAccount(UnconfiguredNativeAccountAPI()))
    }

    /// Trusted assembly must inject native authority; never convert a web Cookie into a bearer.
    init(verifiedProduct: NativeProductComposition, accountAPI: any NativeAccountAPI) {
        self.verifiedProduct = verifiedProduct
        _account = StateObject(wrappedValue: Self.makeAccount(accountAPI))
    }

    private static func makeAccount(_ api: any NativeAccountAPI) -> AccountPresentation {
        AccountPresentation(coordinator: AccountCoordinator(
            api: api, vault: KeychainVault(service: "top.qfremote.apple.p0.native-session.v1")
        ))
    }

    var body: some Scene {
        WindowGroup {
            AppleRoot()
                .environmentObject(account)
                .environmentObject(appearance)
                .environment(\.nativeProductBootstrap, verifiedProduct?.view)
                .environment(\.nativeProductInput, verifiedProduct?.input)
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
            .onChange(of: tier) { _ in
                if scene == .active { appearance.reconcileIcon(tier: tier) }
            }
            .onChange(of: scene) { next in
                if next == .active { appearance.reconcileIcon(tier: account.account?.effectiveTier(at: Date()) ?? .none) }
            }
            .onAppear {
                if scene == .active { appearance.reconcileIcon(tier: tier) }
            }
        }
    }
}
