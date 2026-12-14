import SwiftUI
import UIKit
import UniformTypeIdentifiers
import AppleClientServices

/// 文件与剪贴板（线 B）：真服务 files/send·inbox·sent·download·ack，
/// 设备经 stats+resolve 最小拉取。下载≠ack：用户确认已保存后才标记送达；
/// 剪贴板回填须用户点按并确认覆盖，不静默写 UIPasteboard。
struct SystemIntegrationPanel: View {
    @EnvironmentObject private var account: AccountPresentation
    private let api = LiveTransferAPI()

    // nil = not confirmed (signed out, loading or failed); [] = verified empty.
    @State private var devices: [TransferDevice]?
    @State private var selectedNodeID = ""
    @State private var manualNode = ""
    @State private var inboxItems: [TransferFileItem]?
    @State private var sentItems: [TransferFileItem]?
    @State private var maxBytes: Int64 = LiveTransferAPI.defaultMaxBytes

    @State private var picking = false
    @State private var pickedName = ""
    @State private var pickedURL: URL?
    @State private var pickedSize: Int64 = 0
    @State private var textDraft = TransferTextDraft()
    private var clipboardDraft: String { textDraft.readyText }

    @State private var loading = false
    @State private var activity = TransferActivity()
    private var busy: Bool { activity.busy }
    @State private var status = ""
    @State private var downloaded: [String: URL] = [:]
    @State private var pendingClipboard: PendingClipboard?
    @State private var showClipboardConfirm = false

    private struct PendingClipboard: Identifiable {
        let id: String
        let text: String
    }

    private var loggedIn: Bool { account.account != nil }
    private var targetNode: String {
        let manual = manualNode.trimmingCharacters(in: .whitespacesAndNewlines)
        return manual.isEmpty ? selectedNodeID : manual
    }
    private var selectableDevices: [TransferDevice] { (devices ?? []).filter { !$0.nodeID.isEmpty && !$0.stale } }

    private func listNotice(_ title: String) -> String {
        if !loggedIn { return "登录后可查看" + title + "。" }
        if loading { return "正在核对" + title + "…" }
        return title + "尚未确认，请点上方「刷新」重试。"
    }

    var body: some View {
        let labels = TransferDeviceLabels(devices)
        VStack(alignment: .leading, spacing: 14) {
            if !loggedIn {
                Text("请先在「登录」页登录，再发送或接收文件。")
                    .foregroundStyle(.secondary)
            }
            PanelHeading("目标设备") {
                Button(loading ? "刷新中…" : "刷新") { Task { await load() } }
                    .panelButtonStyle()
                    .disabled(loading || busy || !loggedIn)
            }
            if devices == nil {
                Text(listNotice("设备列表")).font(.footnote).foregroundStyle(.secondary)
            } else if selectableDevices.isEmpty {
                Text(devices?.isEmpty == true ? "暂无设备，可手动填写目标节点。"
                                              : "设备节点尚未核实，请刷新后重试。")
                    .font(.footnote).foregroundStyle(.secondary)
            } else {
                Picker("目标设备", selection: $selectedNodeID) {
                    Text("请选择目标设备").tag("")
                    ForEach(selectableDevices) { device in
                        Text(labels.option(device))
                            .tag(device.nodeID)
                    }
                }
                .pickerStyle(.menu)
                if labels.hasNamesakes {
                    Text("同名编号仅用于区分当前列表中的设备。无法辨认时，请先核对目标设备。")
                        .font(.footnote).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("files.target.namesakes")
                }
            }
            VStack(alignment: .leading, spacing: 6) {
                TextField("目标节点", text: $manualNode)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                Text("可选。手动填写的节点会覆盖上方选择，清空后恢复使用所选设备。")
                    .font(.footnote).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Divider()
            Text("发送本机文件").font(.headline).accessibilityAddTraits(.isHeader)
            Button("从文件 App 选择") { picking = true }
                .disabled(busy)
                .panelButtonStyle()
                .fileImporter(isPresented: $picking, allowedContentTypes: [.data],
                              allowsMultipleSelection: false) { result in
                    switch result {
                    case let .success(urls):
                        if let url = urls.first { Task { await importPicked(url) } }
                    case .failure:
                        status = "未能读取选中文件。"
                    }
                }
            if let pickedURL {
                Text("已选：\(pickedName)（\(Self.sizeText(pickedSize))）")
                    .fixedSize(horizontal: false, vertical: true)
                Button(activity.fileTitle(refreshing: loading)) { Task { await sendPicked(pickedURL) } }
                    .panelButtonStyle()
                    .disabled(busy || loading || !loggedIn || targetNode.isEmpty)
                if targetNode.isEmpty {
                    Text("请先选择或填写目标设备。").font(.footnote).foregroundStyle(.secondary)
                }
            }
            Text("单文件上限 \(Self.sizeText(maxBytes))，暂存期限以服务端为准；收到保存回执后才标记送达。")
                .font(.footnote).foregroundStyle(.secondary)

            Divider()
            PanelHeading("待接收") {
                if let inboxItems { Text("\(inboxItems.count) 件").foregroundStyle(.secondary) }
            }
            if inboxItems == nil {
                Text(devices?.isEmpty == true ? "暂无可核对收件箱的设备。" : listNotice("收件箱"))
                    .font(.footnote).foregroundStyle(.secondary)
            } else if inboxItems?.isEmpty == true {
                Text("暂无待接收文件。其他设备发送的文件将显示在这里。")
                    .font(.footnote).foregroundStyle(.secondary)
            }
<<<<<<< HEAD
            ForEach(inboxItems ?? []) { item in
                inboxRow(item)
=======
            ForEach(inboxItems) { item in
                inboxRow(item, labels: labels)
>>>>>>> 25bd627 (Batch 29: clarify chat lists, update progress, device labels and final review counts)
            }

            Divider()
            Text("我发出的").font(.headline).accessibilityAddTraits(.isHeader)
            if sentItems == nil {
                Text(listNotice("发出记录")).font(.footnote).foregroundStyle(.secondary)
            } else if sentItems?.isEmpty == true {
                Text("暂无发出记录。").font(.footnote).foregroundStyle(.secondary)
            }
            ForEach((sentItems ?? []).prefix(10)) { item in
                VStack(alignment: .leading, spacing: 2) {
                    Text(item.isClipboard ? "剪贴板文字" : item.filename)
                        .fixedSize(horizontal: false, vertical: true)
                    sentDetails(item)
                }
                .accessibilityElement(children: .combine)
                .panelCard()
            }
            earlierSentRows(sentItems)

            Divider()
            Text("剪贴板").font(.headline).accessibilityAddTraits(.isHeader)
            Text("只在你点系统粘贴按钮时读取本机文字；发送到远端后，对方在待接收列表拉取。")
                .font(.footnote).foregroundStyle(.secondary)
            PasteButton(payloadType: String.self) { values in
                textDraft.paste(values)
            }
            TextField("要发送的文字", text: Binding(
                get: { textDraft.text },
                set: { textDraft.edit($0) }
            ), axis: .vertical)
            .lineLimit(2...5)
            if let issue = textDraft.issue {
                VStack(alignment: .leading, spacing: CGFloat(QFDesignTokens.sp2)) {
                    Label(issue.message, systemImage: "exclamationmark.circle")
                        .font(.footnote)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("files.paste.issue")
                    if !textDraft.text.isEmpty {
                        Text("已保留原草稿。请先核对或编辑，再发送或分享。")
                            .font(.footnote).foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                        Button("继续使用原草稿") { textDraft.keepDraft() }
                            .panelButtonStyle()
                            .accessibilityHint("仅恢复发送和分享选项，不会直接发送。")
                            .accessibilityIdentifier("files.paste.keep")
                    }
                }
                .panelCard()
            }
            PanelActions {
                Button(activity.textTitle(refreshing: loading)) { Task { await sendClipboard() } }
                    .disabled(busy || loading || !loggedIn || targetNode.isEmpty
                              || clipboardDraft.isEmpty)
                if !clipboardDraft.isEmpty {
                    ShareLink(item: clipboardDraft) {
                        Label("用系统分享文字", systemImage: "square.and.arrow.up")
                    }
                }
            }
            .panelButtonStyle()
            Text("从远端拉取剪贴板：在上方待接收列表点「拉取到本机剪贴板」，确认后才覆盖本机剪贴板，不会静默覆盖。")
                .font(.footnote).foregroundStyle(.secondary)

            if !status.isEmpty {
                Text(status).font(.footnote)
            }
        }
        .task { if loggedIn { await load() } }
        // An alert is not anchored to the entire scrolling pane like an iPad popover.
        .alert("覆盖本机剪贴板？", isPresented: $showClipboardConfirm,
               presenting: pendingClipboard) { pending in
            Button("确认覆盖", role: .destructive) {
                UIPasteboard.general.string = pending.text
                status = "已写入本机剪贴板。"
                Task { await ack(itemID: pending.id) }
            }
            Button("取消", role: .cancel) { pendingClipboard = nil }
        } message: { pending in
            Text("远端文字（\(pending.text.count) 字）：\(String(pending.text.prefix(200)))\(pending.text.count > 200 ? "…" : "")")
        }
    }

    // The server sends the newest 30 records. Keep ten visible by default
    // without discarding older entries or re-fetching when a disclosure opens.
    @ViewBuilder
    private func earlierSentRows(_ items: [TransferFileItem]?) -> some View {
        if let items, items.count > 10 {
            let earlier = items.dropFirst(10)
            DisclosureGroup {
                ForEach(earlier) { item in
                    VStack(alignment: .leading, spacing: 2) {
                        Text(item.isClipboard ? "剪贴板文字" : item.filename)
                            .fixedSize(horizontal: false, vertical: true)
                        sentDetails(item)
                    }
                    .accessibilityElement(children: .combine)
                    .panelCard()
                }
            } label: {
                Text("更早的发出记录（\(earlier.count) 件）")
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            }
            .accessibilityIdentifier("files.sent.earlier")
        }
    }

    private func sentDetails(_ item: TransferFileItem) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Label(item.statusText, systemImage: recordSymbol(item.recordState))
                .font(.subheadline)
            Text("\(Self.sizeText(item.size)) · 发送到 \(deviceName(for: item.toNode))")
                .font(.footnote).foregroundStyle(.secondary)
            if item.recordState == .unverified {
                Text("请刷新核对记录，不要重复发送。")
                    .font(.footnote).foregroundStyle(.secondary)
            } else if let sent = item.createdAt {
                Text("发出于 \(sent.formatted(date: .numeric, time: .shortened))")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            if item.recordState == .delivered, let acknowledged = item.deliveredAt {
                Text("回执于 \(acknowledged.formatted(date: .numeric, time: .shortened))")
                    .font(.footnote).foregroundStyle(.secondary)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private func recordSymbol(_ state: TransferRecordState) -> String {
        switch state {
        case .staged: return "tray"
        case .requested: return "clock"
        case .delivered: return "checkmark.circle"
        case .expired: return "clock.arrow.circlepath"
        case .unverified: return "questionmark.circle"
        }
    }

    @ViewBuilder
    private func inboxRow(_ item: TransferFileItem, labels: TransferDeviceLabels) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(item.isClipboard ? "剪贴板文字（\(item.filename)）" : item.filename)
                .fixedSize(horizontal: false, vertical: true)
            Text("\(Self.sizeText(item.size)) · 来源标注：\(labels.source(item.fromNode)) · 接收设备：\(labels.destination(item.toNode))\(expiryText(item))")
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("files.inbox.route")
                .font(.footnote).foregroundStyle(.secondary)
            if item.recordState == .unverified {
                Text("这条记录的状态尚未确认，请刷新核对。")
                    .font(.footnote).fixedSize(horizontal: false, vertical: true)
            } else if item.recordState == .requested && downloaded[item.id] == nil {
                Text("有下载请求记录，不代表已保存。请先核对本机内容。")
                    .font(.footnote).fixedSize(horizontal: false, vertical: true)
            }
            PanelActions {
                if item.isClipboard {
                    Button("拉取到本机剪贴板") { Task { await pullClipboard(item) } }
                        .accessibilityLabel(Text("拉取到本机剪贴板：\(item.filename)"))
                        .accessibilityHint(Text("先预览，确认后才会覆盖本机剪贴板。"))
                        .disabled(busy || loading || !loggedIn)
                } else {
                    Button("下载到本机") { Task { await download(item) } }
                        .accessibilityLabel(Text("下载到本机：\(item.filename)"))
                        .disabled(busy || loading || !loggedIn)
                }
                if let url = downloaded[item.id] {
                    ShareLink(item: url) {
                        Label("分享/保存", systemImage: "square.and.arrow.up")
                    }
                }
                if item.canConfirmSaved(hasLocalDownload: downloaded[item.id] != nil) {
                    Button("已保存，标记送达") { Task { await ack(itemID: item.id) } }
                        .accessibilityLabel(Text("已保存，标记送达：\(item.filename)"))
                        .accessibilityHint(Text("仅在已保存后确认。送达后不能再次下载。"))
                        .disabled(busy || loading || !loggedIn)
                }
            }
            .font(.subheadline)
            .panelButtonStyle()
            if let progress = activity.progress(for: item.id, refreshing: loading) {
                ProgressView {
                    Text(progress)
                        .font(.footnote)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityLabel(Text("\(item.filename)：\(progress)"))
                .accessibilityIdentifier("files.inbox.progress")
            }
        }
        .panelCard()
    }

    // MARK: - 动作（MainActor：状态回写安全）

    @MainActor
    private func cookie() -> String? {
        guard let credential = account.coordinator.currentCredential(),
              credential.isUsable(at: Date()) else { return nil }
        return credential.bearer
    }

    @MainActor
    private func load() async {
        guard !loading else { return }
        let previousNode = selectedNodeID
        selectedNodeID = ""
        devices = nil
        inboxItems = nil
        sentItems = nil
        if !busy { status = "" }
        guard let credential = cookie() else {
            status = "登录已过期，请重新登录后再试。"
            return
        }
        loading = true
        defer { loading = false }
        do {
            let roster = try await api.fetchDevices(cookie: credential)
            guard !Task.isCancelled, cookie() == credential else { return }
            devices = roster
            if selectableDevices.contains(where: { $0.nodeID == previousNode }) {
                selectedNodeID = previousNode
            }
            // An incomplete roster cannot prove an empty combined inbox.
            let nodes = selectableDevices.map(\.nodeID)
            if !nodes.isEmpty, nodes.count == roster.count {
                let inbox = try await api.inbox(cookie: credential, nodes: nodes)
                guard !Task.isCancelled, cookie() == credential else { return }
                inboxItems = inbox.files
                if let limits = inbox.limits { maxBytes = limits.maxBytes }
            }
        } catch TransferAPIError.unauthorized {
            status = TransferAPIError.unauthorized.userMessage
            return
        } catch {
            // Keep the affected lists unconfirmed. Sent history has its own read.
        }
        guard !Task.isCancelled, cookie() == credential else { return }
        do {
            let sent = try await api.sent(cookie: credential)
            guard !Task.isCancelled, cookie() == credential else { return }
            sentItems = sent
        } catch TransferAPIError.unauthorized {
            status = TransferAPIError.unauthorized.userMessage
        } catch {
            // Pending is not empty; the section carries its own retry message.
        }
    }

    @MainActor
    private func importPicked(_ url: URL) async {
        let limit = maxBytes
        do {
            let copied = try await Task.detached(priority: .userInitiated) { () -> (URL, Int64) in
                let scoped = url.startAccessingSecurityScopedResource()
                defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                let size = Int64((try url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
                if size > limit { throw TransferAPIError.tooLarge(limit: limit) }
                if size <= 0 { throw TransferAPIError.emptyContent }
                let dir = FileManager.default.temporaryDirectory
                    .appendingPathComponent("qf-transfer/picked/\(UUID().uuidString)", isDirectory: true)
                try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                let dest = dir.appendingPathComponent(
                    LiveTransferAPI.sanitizedFilename(url.lastPathComponent))
                try FileManager.default.copyItem(at: url, to: dest)
                return (dest, size)
            }.value
            if let old = pickedURL {
                try? FileManager.default.removeItem(at: old.deletingLastPathComponent())
            }
            pickedURL = copied.0
            pickedName = url.lastPathComponent
            pickedSize = copied.1
            status = ""
        } catch let error as TransferAPIError {
            status = error.userMessage
        } catch {
            status = "未能读取选中文件。"
        }
    }

    @MainActor
    private func sendPicked(_ url: URL) async {
        guard let cookie = cookie() else { status = "登录已过期，请重新登录后再试。"; return }
        let target = targetNode
        let name = pickedName
        guard activity.begin(.sendFile) else { return }
        defer { activity.finish() }
        do {
            let data = try await Task.detached(priority: .userInitiated) {
                try Data(contentsOf: url)
            }.value
            guard self.cookie() == cookie, pickedURL == url, !Task.isCancelled else { return }
            let receipt = try await api.send(cookie: cookie, filename: name, data: data,
                                             toNode: target, maxBytes: maxBytes)
            status = "已发送到「\(deviceName(for: target))」的待接收列表\(receipt.expiresAt.map { "，有效期至 \(Self.dateText($0))" } ?? "")。"
            try? FileManager.default.removeItem(at: url.deletingLastPathComponent())
            pickedURL = nil
            pickedName = ""
            pickedSize = 0
            await load()
        } catch let error as TransferAPIError {
            status = error.userMessage
        } catch {
            status = "发送失败，请检查网络后重试。"
        }
    }

    @MainActor
    private func sendClipboard() async {
        guard !clipboardDraft.isEmpty else { return }
        guard let cookie = cookie() else { status = "登录已过期，请重新登录后再试。"; return }
        guard activity.begin(.sendText) else { return }
        defer { activity.finish() }
        do {
            let target = targetNode
            _ = try await api.sendClipboardText(cookie: cookie, text: clipboardDraft,
                                                toNode: target)
            status = "剪贴板文字已发送到「\(deviceName(for: target))」的待接收列表。"
            await load()
        } catch let error as TransferAPIError {
            status = error.userMessage
        } catch {
            status = "发送失败，请检查网络后重试。"
        }
    }

    @MainActor
    private func download(_ item: TransferFileItem) async {
        guard let cookie = cookie() else { status = "登录已过期，请重新登录后再试。"; return }
        guard activity.begin(.download(item.id)) else { return }
        defer { activity.finish() }
        do {
            let data = try await api.download(cookie: cookie, id: item.id)
            guard item.size == Int64(data.count) else { throw TransferAPIError.invalidResponse }
            let url = try await Task.detached(priority: .userInitiated) { () -> URL in
                let dir = FileManager.default.temporaryDirectory
                    .appendingPathComponent("qf-transfer/downloads/\(item.id)", isDirectory: true)
                try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                let dest = dir.appendingPathComponent(
                    LiveTransferAPI.sanitizedFilename(item.filename))
                try data.write(to: dest, options: .atomic)
                return dest
            }.value
            downloaded[item.id] = url
            status = "已下载「\(item.filename)」。请用「分享/保存」存好后，再点「已保存，标记送达」。"
        } catch let error as TransferAPIError {
            status = error.userMessage
        } catch {
            status = "下载失败，请检查网络后重试。"
        }
    }

    @MainActor
    private func pullClipboard(_ item: TransferFileItem) async {
        guard let cookie = cookie() else { status = "登录已过期，请重新登录后再试。"; return }
        guard activity.begin(.previewText(item.id)) else { return }
        defer { activity.finish() }
        do {
            let data = try await api.download(cookie: cookie, id: item.id)
            guard item.size == Int64(data.count) else { throw TransferAPIError.invalidResponse }
            guard let text = String(data: data, encoding: .utf8), !text.isEmpty else {
                status = "剪贴板文件内容不是有效文字，未写入本机剪贴板。"
                return
            }
            // 只弹窗待确认：用户点「确认覆盖」才写 UIPasteboard 并 ack。
            pendingClipboard = PendingClipboard(id: item.id, text: text)
            showClipboardConfirm = true
        } catch let error as TransferAPIError {
            status = error.userMessage
        } catch {
            status = "拉取失败，请检查网络后重试。"
        }
    }

    @MainActor
    private func ack(itemID: String) async {
        guard let cookie = cookie() else { status = "登录已过期，请重新登录后再试。"; return }
        guard activity.begin(.confirmSave(itemID)) else { return }
        defer { activity.finish() }
        do {
            _ = try await api.ack(cookie: cookie, id: itemID)
            downloaded[itemID] = nil
            if pendingClipboard?.id == itemID { pendingClipboard = nil }
            status = "送达回执已确认。"
            await load()
        } catch TransferAPIError.unauthorized {
            status = TransferAPIError.unauthorized.userMessage
        } catch {
            status = "送达回执尚未确认，请刷新待接收列表核对。不要重复发送。"
        }
    }

    // MARK: - 展示辅助

    private func deviceName(for node: String) -> String {
<<<<<<< HEAD
        if node.isEmpty { return "网页端" }
        if node == LiveTransferAPI.localFromNode { return "本机" }
        return devices?.first { $0.nodeID == node }?.name ?? "其他设备"
=======
        TransferDeviceLabels(devices).destination(node)
>>>>>>> 25bd627 (Batch 29: clarify chat lists, update progress, device labels and final review counts)
    }

    private func expiryText(_ item: TransferFileItem) -> String {
        guard let expiresAt = item.expiresAt else { return "" }
        return " · 有效期至 \(Self.dateText(expiresAt))"
    }

    private static func sizeText(_ bytes: Int64) -> String {
        ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file)
    }

    private static func dateText(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.dateFormat = "MM-dd HH:mm"
        return formatter.string(from: date)
    }
}
