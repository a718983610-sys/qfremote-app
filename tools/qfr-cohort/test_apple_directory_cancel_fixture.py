"""Compile the actual directory methods with an offline, non-cooperative gateway."""
import subprocess
import sys
import tempfile
from pathlib import Path

root, swiftc = map(Path, sys.argv[1:])
code = (root / "AppleApp/Sources/RemotePanel.swift").read_text()
def methods(start, stop):
    return code[code.index("    " + start):code.index("    " + stop, code.index("    " + start))]
directory = methods("func cancelDirectoryRefresh()", "func pick(")
kill = methods("private func killOperations()", "private func dropControl()")
harness = r"""import Foundation
struct ProductNativeReadOnlyDevice {
    let id: String
    let label: String
    var scope: String { id }
}
enum ProductNativeWire {
    enum Failure: Error { case notAdmitted }
}
@MainActor final class FixtureGateway {
    var pending: [CheckedContinuation<[ProductNativeReadOnlyDevice], any Error>] = []
    var invalidations = 0
    func verifiedDevices() async throws -> [ProductNativeReadOnlyDevice] {
        try await withCheckedThrowingContinuation { pending.append($0) }
    }
    func isCurrent(_ scope: String) -> Bool { true }
    func invalidateIntent() { invalidations += 1 }
    func waitForCalls(_ count: Int) async {
        for _ in 0..<5000 {
            if pending.count == count { return }
            await Task.yield()
        }
        fatalError("expected \(count) directory requests")
    }
}
@MainActor final class FixtureSurface {
    enum Phase { case idle }
    struct Lifecycle { let phase = Phase.idle }
    let lifecycle = Lifecycle()
    let gateway: FixtureGateway?
    var foreground = true, busy = false
    var viewRetrySuggested = true
    var epoch = UUID()
    var openTask, checkTask, deadline: Task<Void, Never>?
    var devices: [ProductNativeReadOnlyDevice] = []
    var presentationScope: String?
    var deadlineOperation: ProductDirectoryFeedback.Operation?
    var directoryFeedback: ProductDirectoryFeedback = .needsRefresh
    var message = ProductDirectoryFeedback.needsRefresh.message
    init(_ gateway: FixtureGateway) { self.gateway = gateway }
    func armDeadline(_ id: UUID?, ticket: UUID, operation: ProductDirectoryFeedback.Operation) {
        deadlineOperation = operation
    }
""" + directory + kill + r"""
}
@main struct Runner {
    @MainActor static func main() async {
        for oldFailure in [false, true] {
            let gateway = FixtureGateway()
            let surface = FixtureSurface(gateway)
            surface.refreshDevices()
            await gateway.waitForCalls(1)
            let old = surface.checkTask!
            let before = surface.epoch
            surface.refreshDevices()
            precondition(surface.epoch == before)
            precondition(gateway.pending.count == 1 && surface.deadlineOperation == .directory)
            surface.presentationScope = "obsolete-fixture-presentation"
            surface.cancelDirectoryRefresh()
            precondition(!surface.busy && surface.checkTask == nil && old.isCancelled)
            precondition(!surface.viewRetrySuggested)
            precondition(surface.epoch != before && surface.directoryFeedback == .cancelled)
            precondition(gateway.invalidations == 1 && surface.devices.isEmpty)
            precondition(surface.message == "已取消设备核对，可重新核对设备。" && surface.presentationScope == nil)
            surface.refreshDevices()
            await gateway.waitForCalls(2)
            let current = surface.checkTask!
            if oldFailure {
                gateway.pending[0].resume(throwing: URLError(.timedOut))
            } else {
                gateway.pending[0].resume(returning: [.init(id: "old", label: "Old")])
            }
            await old.value
            precondition(surface.busy && surface.directoryFeedback == .checking && surface.devices.isEmpty)
            gateway.pending[1].resume(returning: [.init(id: "new", label: "New")])
            await current.value
            precondition(!surface.busy && surface.directoryFeedback == .available(count: 1))
            precondition(surface.devices.map(\.id) == ["new"])
            surface.cancelDirectoryRefresh()
            precondition(gateway.invalidations == 1)
            print("PASS: duplicate suppressed; cancel retires old \(oldFailure ? "failure" : "success"); retry completes; idle cancel has no effect")
        }
    }
}
"""
with tempfile.TemporaryDirectory() as tmp:
    stage = Path(tmp)
    entry = stage / "CancelFixture.swift"
    entry.write_text(harness)
    subprocess.run([
        str(swiftc), "-module-cache-path", str(stage/"modules"),
        str(entry), str(root/"AppleApp/Services/Sources/AppleClientServices/ProductDirectoryFeedback.swift"),
        "-o", str(stage/"cancel-fixture")
    ], check=True)
    subprocess.run([str(stage/"cancel-fixture")], check=True, timeout=15)
