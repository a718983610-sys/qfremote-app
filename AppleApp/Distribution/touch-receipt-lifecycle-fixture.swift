// Combined with the existing app gate by the Linux-only test runner.
@MainActor private final class FixturePort: NativeTouchPort {
    let scope: ProductViewForeground.Scope
    var session = "fixture-session"
    var mediaID = "fixture-media"
    var permissions: Set<String> = ["clipboard:read-host", "clipboard:write-host"]
    var beginCount = 0
    var finishCount = 0
    var reply: CheckedContinuation<NativeTouchReceipt, Never>?
    var entered: CheckedContinuation<Void, Never>?

    init(_ device: String) {
        scope = .init(accountID: "fixture", loginGeneration: "one", deviceID: device,
                      bindingRevision: "one", accessRevision: "one")
    }
    func permits(_ permission: String) -> Bool { permissions.contains(permission) }
    func begin(_ action: NativeTouchAction, expires: ContinuousClock.Instant) async throws -> UUID {
        beginCount += 1
        return UUID(uuidString: "b045294a-88a9-4418-88ee-bda417b7e973")!
    }
    func finish(_ id: UUID, _ action: NativeTouchAction, _ payload: NativeTouchPayload,
                expires: ContinuousClock.Instant) async throws -> NativeTouchReceipt {
        finishCount += 1
        return await withCheckedContinuation {
            reply = $0
            entered?.resume()
            entered = nil
        }
    }
    func waitForFinish() async {
        if reply == nil { await withCheckedContinuation { entered = $0 } }
    }
    func release(_ action: NativeTouchAction, session label: String = "fixture-session") {
        reply!.resume(returning: .init(scope:scope, session:label,
            id:UUID(uuidString: "b045294a-88a9-4418-88ee-bda417b7e973")!, action:action,
            applied:true, editable:false, text:"in-memory fixture only"))
        reply = nil
    }
    var stream: ProductViewForeground.Stream {
        .init(scope:scope, mediaID:mediaID,
              grantedUntil:ContinuousClock().now.advanced(by:.seconds(10)), proof:nil)
    }
}
@main @MainActor private struct ClipboardReceiptFixture {
    static func main() async {
        for mode in ["matching", "withdraw-read", "invalidated", "left-view", "cancelled", "wrong-session"] {
            let port = FixturePort("one")
            var alive = true
            let gate = NativeTouchGate(port,stream:port.stream,alive:{ alive })!
            let op = Task { await gate.perform(.copy) }
            await port.waitForFinish()
            if mode == "withdraw-read" { port.permissions.remove("clipboard:read-host") }
            if mode == "invalidated" { gate.invalidate() }
            if mode == "left-view" { alive = false }
            if mode == "cancelled" { op.cancel() }
            port.release(.copy,session:mode == "wrong-session" ? "foreign" : "fixture-session")
            let reply = await op.value
            precondition(reply?.text == (mode == "matching" ? "in-memory fixture only" : nil), mode)
            precondition(port.beginCount == 1 && port.finishCount == 1, mode)
            print("PASS",mode)
        }
        let readonly = FixturePort("two")
        readonly.permissions = ["clipboard:read-host"]
        let gate = NativeTouchGate(readonly,stream:readonly.stream,alive:{ true })!
        let result = await gate.perform(.paste,.init(text:"in-memory fixture only"))
        precondition(result == nil && readonly.beginCount == 0 && readonly.finishCount == 0)
        print("PASS read permission cannot start paste")
    }
}
