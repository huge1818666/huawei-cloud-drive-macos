import Foundation
import Combine

/// 日志条目
struct LogEntry: Identifiable {
    let id = UUID()
    let time: Date
    let type: String
    let message: String
    let isError: Bool
}

/// 单个文件的同步状态
struct SyncItem: Identifiable {
    let id = UUID()
    let fileName: String
    let relativePath: String
    let size: Int64
    let sizeStr: String
    var status: SyncStatus
    var progress: Double
    var reason: String
    var errorMessage: String
    let timestamp: Date

    enum SyncStatus: String {
        case pending = "等待中"
        case uploading = "上传中"
        case uploaded = "已上传"
        case failed = "失败"
        case skipped = "已跳过"
    }
}

private struct SyncEvent: Decodable {
    let type: String
    let path: String?
    let name: String?
    let size: Int64?
    let sizeStr: String?
    let reason: String?
    let detail: String?
    let sent: Int64?
    let total: Int64?
    let received: Int64?
    let percent: Int?
    let speed: Int64?
    let speedStr: String?
    let error: String?
    let remoteId: String?
    let elapsed: String?
}

@MainActor
class SyncManager: ObservableObject {
    static let shared = SyncManager()

    @Published var isSyncing = false
    @Published var isWatching = false
    @Published var isAuthorized = false
    @Published var items: [SyncItem] = []
    @Published var lastSyncTime: Date?
    @Published var totalFiles = 0
    @Published var uploadedFiles = 0
    @Published var failedFiles = 0
    @Published var skippedFiles = 0
    @Published var currentFile = ""
    @Published var currentProgress: Double = 0
    @Published var currentSizeStr = ""
    @Published var currentSpeedStr = ""
    @Published var statusMessage = "就绪"
    @Published var userName = ""
    @Published var usedSpace = ""
    @Published var totalSpace = ""
    @Published var showSkipped = false
    @Published var configLocalDir = "~/Desktop"
    @Published var configRemoteFolder = "Desktop"
    @Published var logs: [LogEntry] = []

    // 跟踪每个文件的已传/总字节，用于计算整体进度
    private var fileSent: [String: Int64] = [:]   // path -> 已传字节
    private var fileTotal: [String: Int64] = [:]  // path -> 总字节

    private var syncProcess: Process?
    private var watchProcess: Process?
    let scriptDir: String
    private var uploadingIndex: [String: Int] = [:]
    private var configPath: String { scriptDir + "/config.json" }

    init() {
        scriptDir = NSString(string: "~/Projects/HuaweiDrive").expandingTildeInPath
        loadConfig()
        checkAuth()
    }

    var scriptPath: String { scriptDir + "/hw-drive.js" }

    // MARK: - Config

    func loadConfig() {
        guard let data = FileManager.default.contents(atPath: configPath),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
        configLocalDir = json["localDir"] as? String ?? "~/Desktop"
        configRemoteFolder = json["remoteFolder"] as? String ?? "Desktop"
    }

    func updateConfig(localDir: String, remoteFolder: String) {
        let json: [String: Any] = ["localDir": localDir, "remoteFolder": remoteFolder]
        if let data = try? JSONSerialization.data(withJSONObject: json, options: [.prettyPrinted, .sortedKeys]) {
            try? data.write(to: URL(fileURLWithPath: configPath))
            configLocalDir = localDir
            configRemoteFolder = remoteFolder
        }
    }

    func reloadConfig() { loadConfig() }

    func clearLogs() { logs.removeAll() }

    // MARK: - Auth

    func checkAuth() {
        let tokenFile = scriptDir + "/ACCESS_TOKEN.DATA"
        isAuthorized = FileManager.default.fileExists(atPath: tokenFile)
        if isAuthorized { Task { await fetchInfo() } }
    }

    func openAuthInTerminal() {
        let script = """
        tell application "Terminal"
            activate
            do script "cd '\(scriptDir)' && node hw-drive.js auth"
        end tell
        """
        if let s = NSAppleScript(source: script) {
            var err: NSDictionary?
            s.executeAndReturnError(&err)
        }
    }

    // MARK: - Info

    func fetchInfo() async {
        let output = await runScript(args: ["info"])
        for line in output.split(separator: "\n") {
            let s = String(line)
            if s.hasPrefix("用户:") {
                userName = s.replacingOccurrences(of: "用户: ", with: "")
            } else if s.hasPrefix("容量:") {
                let parts = s.replacingOccurrences(of: "容量: ", with: "").split(separator: "/")
                if parts.count == 2 {
                    usedSpace = parts[0].trimmingCharacters(in: .whitespaces)
                    totalSpace = parts[1].trimmingCharacters(in: .whitespaces)
                }
            }
        }
    }

    // MARK: - Actions

    func startSync() {
        guard !isSyncing else { return }
        isSyncing = true
        resetCounters()
        statusMessage = "正在同步..."
        Task {
            await runSyncWithOutput(args: ["sync"])
            isSyncing = false
            lastSyncTime = Date()
            statusMessage = "同步完成 — \(uploadedFiles) 上传, \(skippedFiles) 跳过"
            if failedFiles > 0 { statusMessage += ", \(failedFiles) 失败" }
            checkAuth()
        }
    }

    func startWatch() {
        guard !isWatching else { return }
        isWatching = true
        resetCounters()
        statusMessage = "监听中..."
        Task {
            await runSyncWithOutput(args: ["watch"])
            isWatching = false
            statusMessage = "监听已停止"
        }
    }

    func stopWatch() {
        watchProcess?.terminate(); watchProcess = nil
        isWatching = false; statusMessage = "已停止监听"
    }

    func stopSync() {
        syncProcess?.terminate(); syncProcess = nil
        isSyncing = false; statusMessage = "同步已取消"
    }

    /// 重试失败的文件（重新跑一次 sync）
    func retryFailed() {
        // 清掉失败项，重新同步
        items.removeAll(where: { $0.status == .failed })
        failedFiles = 0
        startSync()
    }

    /// 清除失败项
    func dismissFailed() {
        items.removeAll(where: { $0.status == .failed })
        failedFiles = 0
    }

    // MARK: - Internal

    private func resetCounters() {
        items.removeAll()
        uploadingIndex.removeAll()
        fileSent.removeAll()
        fileTotal.removeAll()
        uploadedFiles = 0; failedFiles = 0; skippedFiles = 0; totalFiles = 0
        currentProgress = 0; currentSpeedStr = ""
    }

    private func findNodePath() -> String {
        for p in ["/opt/homebrew/bin/node", "/usr/local/bin/node"] {
            if FileManager.default.fileExists(atPath: p) { return p }
        }
        return "/usr/bin/env"
    }

    private func runScript(args: [String]) async -> String {
        await withCheckedContinuation { continuation in
            DispatchQueue.global().async {
                let process = Process()
                let pipe = Pipe()
                let node = self.findNodePath()
                process.executableURL = URL(fileURLWithPath: node)
                process.arguments = node == "/usr/bin/env"
                    ? ["node", self.scriptPath] + args
                    : [self.scriptPath] + args
                process.currentDirectoryURL = URL(fileURLWithPath: self.scriptDir)
                process.standardOutput = pipe; process.standardError = pipe
                do {
                    try process.run(); process.waitUntilExit()
                    let data = pipe.fileHandleForReading.readDataToEndOfFile()
                    continuation.resume(returning: String(data: data, encoding: .utf8) ?? "")
                } catch {
                    continuation.resume(returning: "")
                }
            }
        }
    }

    private func runSyncWithOutput(args: [String]) async {
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            DispatchQueue.global().async { [weak self] in
                guard let self else { continuation.resume(); return }
                let process = Process()
                let pipe = Pipe()
                let node = self.findNodePath()
                process.executableURL = URL(fileURLWithPath: node)
                process.arguments = node == "/usr/bin/env"
                    ? ["node", self.scriptPath] + args
                    : [self.scriptPath] + args
                process.currentDirectoryURL = URL(fileURLWithPath: self.scriptDir)
                process.standardOutput = pipe; process.standardError = pipe

                if args.first == "watch" { self.watchProcess = process }
                else { self.syncProcess = process }

                let handle = pipe.fileHandleForReading
                var buffer = Data()
                handle.readabilityHandler = { fh in
                    let data = fh.availableData
                    guard !data.isEmpty else { return }
                    buffer.append(data)
                    while let range = buffer.range(of: Data([0x0A])) {
                        let lineData = buffer.subdata(in: buffer.startIndex..<range.lowerBound)
                        buffer.removeSubrange(buffer.startIndex...range.lowerBound)
                        if let line = String(data: lineData, encoding: .utf8) {
                            self.handleLine(line)
                        }
                    }
                }
                do { try process.run(); process.waitUntilExit() }
                catch { DispatchQueue.main.async { self.statusMessage = "错误: \(error.localizedDescription)" } }
                handle.readabilityHandler = nil
                continuation.resume()
            }
        }
    }

    private nonisolated func handleLine(_ line: String) {
        let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              let data = trimmed.data(using: .utf8),
              let event = try? JSONDecoder().decode(SyncEvent.self, from: data) else { return }
        DispatchQueue.main.async { [weak self] in self?.processEvent(event) }
    }

    private func processEvent(_ e: SyncEvent) {
        // 记录日志
        let logMsg: String
        let isError: Bool
        switch e.type {
        case "upload_start": logMsg = "开始上传: \(e.name ?? e.path ?? "")"; isError = false
        case "upload_done": logMsg = "上传完成: \(e.name ?? "") (\(e.elapsed ?? "")s)"; isError = false
        case "upload_fail": logMsg = "上传失败: \(e.name ?? "") — \(e.error ?? "未知")"; isError = true
        case "skip": logMsg = "跳过: \(e.name ?? "") (\(e.detail ?? e.reason ?? ""))"; isError = false
        case "mkdir": logMsg = "创建文件夹: \(e.path ?? "")"; isError = false
        case "sync_start": logMsg = "开始同步"; isError = false
        case "sync_done": logMsg = "同步完成"; isError = false
        case "watch_start": logMsg = "开始监听"; isError = false
        case "watch_stop": logMsg = "停止监听"; isError = false
        case "download_start": logMsg = "开始下载: \(e.name ?? "")"; isError = false
        case "download_done": logMsg = "下载完成: \(e.name ?? "")"; isError = false
        default: logMsg = ""; isError = false
        }
        if !logMsg.isEmpty && e.type != "upload_progress" && e.type != "download_progress" {
            let entry = LogEntry(time: Date(), type: e.type, message: logMsg, isError: isError)
            logs.insert(entry, at: 0) // 最新的排最前
            if logs.count > 2000 { logs.removeLast(500) } // 防止无限增长
        }

        switch e.type {

        case "sync_start":
            statusMessage = "正在同步..."

        case "upload_start":
            guard let path = e.path, let name = e.name else { return }
            totalFiles += 1
            currentFile = path; currentSizeStr = e.sizeStr ?? ""
            fileTotal[path] = e.size ?? 0
            fileSent[path] = 0

            let reasonText: String
            switch e.reason {
            case "new": reasonText = "新文件"
            case "modified": reasonText = "已修改"
            case "diff": reasonText = "内容不同"
            case "size_diff": reasonText = "大小不同"
            default: reasonText = ""
            }

            let item = SyncItem(fileName: name, relativePath: path, size: e.size ?? 0,
                                sizeStr: e.sizeStr ?? "", status: .uploading, progress: 0,
                                reason: reasonText, errorMessage: "", timestamp: Date())
            items.insert(item, at: 0)
            uploadingIndex[path] = 0
            for (k, v) in uploadingIndex where k != path { uploadingIndex[k] = v + 1 }
            statusMessage = "上传: \(name) (\(e.sizeStr ?? ""))"

        case "upload_progress":
            guard let path = e.path, let idx = uploadingIndex[path], idx < items.count else { return }
            let pct = Double(e.percent ?? 0) / 100.0
            items[idx].progress = pct
            fileSent[path] = e.sent ?? 0
            // 整体进度 = 所有文件已传字节之和 / 所有文件总字节之和
            let totalSent = fileSent.values.reduce(Int64(0), +)
            let totalSize = fileTotal.values.reduce(Int64(0), +)
            currentProgress = totalSize > 0 ? Double(totalSent) / Double(totalSize) : 0
            currentSpeedStr = e.speedStr ?? ""
            if let sent = e.sent, let total = e.total {
                statusMessage = "↑ \(items[idx].fileName) — \(formatBytes(sent))/\(formatBytes(total))  \(e.speedStr ?? "")"
            }

        case "upload_done":
            guard let path = e.path, let idx = uploadingIndex[path], idx < items.count else { return }
            items[idx].status = .uploaded; items[idx].progress = 1.0
            uploadedFiles += 1
            fileSent[path] = fileTotal[path] ?? fileSent[path] ?? 0
            uploadingIndex.removeValue(forKey: path)
            currentSpeedStr = ""

        case "upload_fail":
            guard let path = e.path else { return }
            if let idx = uploadingIndex[path], idx < items.count {
                items[idx].status = .failed
                items[idx].errorMessage = e.error ?? "未知错误"
            }
            failedFiles += 1
            uploadingIndex.removeValue(forKey: path)
            statusMessage = "上传失败: \(e.name ?? path)"

        case "skip":
            skippedFiles += 1
            guard let path = e.path, let name = e.name else { return }
            // 如果这个文件之前已经发了 upload_start，更新它的状态而不是新建
            if let idx = uploadingIndex[path], idx < items.count {
                items[idx].status = .skipped
                items[idx].progress = 1.0
                items[idx].reason = e.detail ?? "已跳过"
                uploadingIndex.removeValue(forKey: path)
                // 从 totalFiles 里减掉（因为 upload_start 时加了1）
                totalFiles = max(0, totalFiles - 1)
            } else {
                let item = SyncItem(fileName: name, relativePath: path, size: e.size ?? 0,
                                    sizeStr: e.sizeStr ?? "", status: .skipped, progress: 1.0,
                                    reason: e.detail ?? "已跳过", errorMessage: "", timestamp: Date())
                items.append(item) // 跳过的放最后
            }

        case "mkdir":
            if let path = e.path { statusMessage = "创建文件夹: \(path)/" }

        case "watch_start":
            statusMessage = "👀 监听中，等待文件变化..."

        case "watch_stop":
            statusMessage = "监听已停止"

        case "sync_done":
            statusMessage = "同步完成"

        case "download_start":
            if let name = e.name {
                currentFile = name; currentProgress = 0; currentSpeedStr = ""
                statusMessage = "下载: \(name) (\(e.sizeStr ?? ""))"
            }

        case "download_progress":
            let pct = Double(e.percent ?? 0) / 100.0
            currentProgress = pct; currentSpeedStr = e.speedStr ?? ""
            if let received = e.received, let total = e.total {
                statusMessage = "↓ \(e.path ?? "") — \(formatBytes(received))/\(formatBytes(total))  \(e.speedStr ?? "")"
            }

        case "download_done":
            currentProgress = 1.0; currentSpeedStr = ""
            statusMessage = "下载完成: \(e.name ?? "") (\(e.elapsed ?? "")s)"

        default: break
        }
    }

    private func formatBytes(_ bytes: Int64) -> String {
        if bytes < 1024 { return "\(bytes) B" }
        if bytes < 1024 * 1024 { return String(format: "%.1f KB", Double(bytes) / 1024) }
        if bytes < 1024 * 1024 * 1024 { return String(format: "%.1f MB", Double(bytes) / 1024 / 1024) }
        return String(format: "%.2f GB", Double(bytes) / 1024 / 1024 / 1024)
    }
}
