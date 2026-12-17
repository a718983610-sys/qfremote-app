import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// One ephemeral TLS request. Its body remains gated when the app receives the
/// headers; callers can check their current authorization before enabling it.
final class NativeHTTPSExchange:NSObject,URLSessionDataDelegate,@unchecked Sendable {
    private let lock=NSLock()
    private let stream:AsyncThrowingStream<Data,Error>
    private let sink:AsyncThrowingStream<Data,Error>.Continuation
    private var session:URLSession?, pending:CheckedContinuation<NativeHTTPSReply,Error>?
    private var gate:((URLSession.ResponseDisposition)->Void)?
    private var terminal=false

    private override init() {
        var writer:AsyncThrowingStream<Data,Error>.Continuation!
        stream=AsyncThrowingStream(bufferingPolicy:.bufferingOldest(64)) { writer=$0 }
        sink=writer
        super.init()
        sink.onTermination={ [weak self] _ in self?.finish(CancellationError()) }
    }
    static func send(_ request:URLRequest,protocolClasses:[AnyClass]?=nil) async throws -> NativeHTTPSReply {
        let exchange=NativeHTTPSExchange()
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { exchange.run(request,$0,protocolClasses) }
        } onCancel: { exchange.finish(CancellationError()) }
    }
    private func run(_ request:URLRequest,_ completion:CheckedContinuation<NativeHTTPSReply,Error>,_ classes:[AnyClass]?) {
        lock.lock()
        guard !terminal else { lock.unlock(); completion.resume(throwing:CancellationError()); return }
        let config=URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies=false;config.httpCookieStorage=nil;config.urlCache=nil;config.urlCredentialStorage=nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.timeoutIntervalForRequest=21;config.timeoutIntervalForResource=22
        if let classes { config.protocolClasses=classes } // only internal URLProtocol test fixture
        let queue=OperationQueue();queue.maxConcurrentOperationCount=1
        let session=URLSession(configuration:config,delegate:self,delegateQueue:queue)
        self.session=session;pending=completion
        let task=session.dataTask(with:request)
        lock.unlock()
        task.resume()
    }
    private func readBody() {
        lock.lock();let proceed=gate;gate=nil;lock.unlock()
        proceed?(.allow)
    }
    private func finish(_ error:Error?) {
        lock.lock()
        guard !terminal else { lock.unlock(); return }
        terminal=true
        let before=pending,proceed=gate,ending=session
        pending=nil;gate=nil;session=nil;lock.unlock()
        proceed?(.cancel)
        before?.resume(throwing:error ?? ProductNativeWire.Failure.notAdmitted)
        if let error { sink.finish(throwing:error);ending?.invalidateAndCancel() }
        else { sink.finish();ending?.finishTasksAndInvalidate() }
    }
    func urlSession(_ session:URLSession,task:URLSessionTask,willPerformHTTPRedirection response:HTTPURLResponse,
                    newRequest request:URLRequest,completionHandler:@escaping (URLRequest?)->Void) {
        completionHandler(nil)
        finish(ProductNativeWire.Failure.notAdmitted)
    }
    func urlSession(_ session:URLSession,dataTask:URLSessionDataTask,didReceive response:URLResponse,
                    completionHandler:@escaping @Sendable (URLSession.ResponseDisposition)->Void) {
        lock.lock()
        guard !terminal,let before=pending,let http=response as? HTTPURLResponse else {
            lock.unlock();completionHandler(.cancel);finish(ProductNativeWire.Failure.notAdmitted);return
        }
        pending=nil;gate=completionHandler;lock.unlock()
        before.resume(returning:.init(response:http,bytes:stream,start:{ self.readBody() },
                                      close:{ self.finish(CancellationError()) }))
    }
    func urlSession(_ session:URLSession,dataTask:URLSessionDataTask,didReceive data:Data) {
        for offset in stride(from:0,to:data.count,by:64*1024) {
            let chunk=data.dropFirst(offset).prefix(64*1024)
            switch sink.yield(Data(chunk)) {
            case .enqueued: break
            default: finish(ProductNativeWire.Failure.notAdmitted);return // bounded, no silently dropped bytes
            }
        }
    }
    func urlSession(_ session:URLSession,task:URLSessionTask,didCompleteWithError error:Error?) { finish(error) }
}
