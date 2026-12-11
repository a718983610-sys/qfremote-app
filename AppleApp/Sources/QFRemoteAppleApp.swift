import SwiftUI
import UIKit
import AppleClientServices

@main
@MainActor
struct QFRemoteAppleApp: App {
    @StateObject private var account = AccountPresentation(coordinator: AccountCoordinator(
        api: UnconfiguredNativeAccountAPI(), vault: KeychainVault(service: "top.qfremote.apple.p0.session")
    ))

    var body: some Scene {
        WindowGroup {
            Group {
            if UIDevice.current.userInterfaceIdiom == .pad {
                PadWorkspace()
            } else {
                PhoneNavigation()
            }
            }
            .environmentObject(account)
            .task { await account.refresh() }
        }
    }
}
