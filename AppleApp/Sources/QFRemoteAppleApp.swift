import SwiftUI
import UIKit

@main
struct QFRemoteAppleApp: App {
    var body: some Scene {
        WindowGroup {
            if UIDevice.current.userInterfaceIdiom == .pad {
                PadWorkspace()
            } else {
                PhoneNavigation()
            }
        }
    }
}
