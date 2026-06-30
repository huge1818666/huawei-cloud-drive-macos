import Foundation

struct SyncEventReducer {
    struct State {
        var items: [SyncItem] = []
        var lastSyncTime: Date?
        var totalFiles = 0
        var uploadedFiles = 0
        var failedFiles = 0
        var skippedFiles = 0
        var currentFile = ""
        var currentProgress: Double = 0
        var currentSizeStr = ""
        var currentSpeedStr = ""
        var statusMessage = "就绪"
        var userName = ""
        var usedSpace = ""
        var totalSpace = ""
        var logs: [LogEntry] = []

        fileprivate var fileSent: [String: Int64] = [:]
        fileprivate var fileTotal: [String: Int64] = [:]
        fileprivate var uploadingIndex: [String: Int] = [:]
        fileprivate var failedPaths: Set<String> = []
    }

    func resetForNewRun(state: inout State, statusMessage: String) {
        state.items.removeAll()
        state.totalFiles = 0
        state.uploadedFiles = 0
        state.failedFiles = 0
        state.skippedFiles = 0
        state.currentFile = ""
        state.currentProgress = 0
        state.currentSizeStr = ""
        state.currentSpeedStr = ""
        state.statusMessage = statusMessage
        state.fileSent.removeAll()
        state.fileTotal.removeAll()
        state.uploadingIndex.removeAll()
        state.failedPaths.removeAll()
    }

    func clearLogs(state: inout State) {
        state.logs.removeAll()
    }

    func clearAuthorizationFailures(state: inout State) {
        let failedAuthPaths = Set(
            state.items
                .filter { $0.status == .failed && isAuthorizationError($0.errorMessage) }
                .map(\.relativePath)
        )
        guard !failedAuthPaths.isEmpty || state.logs.contains(where: { isAuthorizationError($0.message) }) else {
            return
        }

        state.items.removeAll { item in
            item.status == .failed && failedAuthPaths.contains(item.relativePath)
        }
        state.failedPaths.subtract(failedAuthPaths)
        state.failedFiles = max(0, state.failedFiles - failedAuthPaths.count)
        state.logs.removeAll { log in
            isAuthorizationError(log.message) || (log.path.map { failedAuthPaths.contains($0) } ?? false)
        }
    }

    func applyInfoOutput(_ output: String, state: inout State) {
        for line in output.split(separator: "\n") {
            let content = String(line)
            if content.hasPrefix("用户:") {
                state.userName = content.replacingOccurrences(of: "用户: ", with: "")
            } else if content.hasPrefix("容量:") {
                let parts = content.replacingOccurrences(of: "容量: ", with: "").split(separator: "/")
                if parts.count == 2 {
                    state.usedSpace = parts[0].trimmingCharacters(in: .whitespaces)
                    state.totalSpace = parts[1].trimmingCharacters(in: .whitespaces)
                }
            }
        }
    }

    func applyLine(_ line: String, state: inout State) {
        let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }

        guard let data = trimmed.data(using: .utf8),
              let event = try? JSONDecoder().decode(SyncEvent.self, from: data) else {
            appendLog(
                LogEntry(time: Date(), type: "stderr", message: trimmed, isError: true),
                to: &state
            )
            return
        }

        apply(event, state: &state)
    }

    func recordProcessExit(command: ScriptCommand, args: [String], exit: ScriptProcessExit, state: inout State) {
        let commandLabel = ([command.rawValue] + args).joined(separator: " ")
        let message: String
        let isError: Bool

        if let launchError = exit.launchError {
            message = "进程启动失败: \(launchError) args=\(commandLabel)"
            isError = true
        } else {
            let reason = exit.reason == .exit ? "exit" : "signal"
            message = "进程退出: code=\(exit.exitCode) reason=\(reason) args=\(commandLabel)"
            isError = exit.exitCode != 0
        }

        appendLog(LogEntry(time: Date(), type: "debug", message: message, isError: isError), to: &state)
    }

    func syncSummary(for state: State) -> String {
        var message = "同步完成 — \(state.uploadedFiles) 上传, \(state.skippedFiles) 跳过"
        if state.failedFiles > 0 {
            message += ", \(state.failedFiles) 失败"
        }
        return message
    }

    func applyRuntimeError(_ message: String, state: inout State) {
        state.statusMessage = message
        appendLog(LogEntry(time: Date(), type: "runtime", message: message, isError: true), to: &state)
    }

    private func apply(_ event: SyncEvent, state: inout State) {
        let logMessage: String
        let isError: Bool
        let displayPath = displayPath(for: event)

        switch event.type {
        case "upload_start":
            logMessage = "开始上传: \(displayPath)"
            isError = false
        case "upload_done":
            logMessage = "上传完成: \(displayPath) (\(event.elapsed ?? "")s)"
            isError = false
        case "upload_fail":
            logMessage = "上传失败: \(displayPath) — \(event.error ?? "未知")"
            isError = true
        case "auth_expired":
            logMessage = "登录已失效: \(event.error ?? "请重新授权")"
            isError = true
        case "skip":
            logMessage = "跳过: \(displayPath) (\(event.detail ?? event.reason ?? ""))"
            isError = false
        case "mkdir":
            logMessage = "创建文件夹: \(event.path ?? "")"
            isError = false
        case "sync_start":
            logMessage = "开始同步"
            isError = false
        case "sync_done":
            logMessage = "同步完成"
            isError = false
        case "watch_start":
            logMessage = "开始监听"
            isError = false
        case "watch_stop":
            logMessage = "停止监听"
            isError = false
        case "download_start":
            logMessage = "开始下载: \(event.name ?? "")"
            isError = false
        case "download_done":
            logMessage = "下载完成: \(event.name ?? "")"
            isError = false
        default:
            logMessage = ""
            isError = false
        }

        if !logMessage.isEmpty
            && event.type != "upload_progress"
            && event.type != "download_progress"
            && event.type != "auth_expired" {
            appendLog(LogEntry(time: Date(), type: event.type, message: logMessage, isError: isError, path: event.path), to: &state)
        }

        switch event.type {
        case "sync_start":
            state.statusMessage = "正在同步..."

        case "upload_start":
            guard let path = event.path, let name = event.name else { return }
            state.totalFiles += 1
            state.currentFile = path
            state.currentSizeStr = event.sizeStr ?? ""
            state.fileTotal[path] = event.size ?? 0
            state.fileSent[path] = 0

            let reasonText: String
            switch event.reason {
            case "new":
                reasonText = "新文件"
            case "modified":
                reasonText = "已修改"
            case "diff":
                reasonText = "内容不同"
            case "size_diff":
                reasonText = "大小不同"
            default:
                reasonText = ""
            }

            let item = SyncItem(
                fileName: name,
                relativePath: path,
                size: event.size ?? 0,
                sizeStr: event.sizeStr ?? "",
                status: .uploading,
                progress: 0,
                reason: reasonText,
                errorMessage: "",
                timestamp: Date()
            )
            state.items.insert(item, at: 0)
            state.uploadingIndex[path] = 0
            for (existingPath, index) in state.uploadingIndex where existingPath != path {
                state.uploadingIndex[existingPath] = index + 1
            }
            state.statusMessage = "上传: \(name) (\(event.sizeStr ?? ""))"

        case "upload_progress":
            guard let path = event.path,
                  let index = state.uploadingIndex[path],
                  index < state.items.count else { return }

            let progress = Double(event.percent ?? 0) / 100.0
            state.items[index].progress = progress
            state.fileSent[path] = event.sent ?? 0

            let totalSent = state.fileSent.values.reduce(Int64(0), +)
            let totalSize = state.fileTotal.values.reduce(Int64(0), +)
            state.currentProgress = totalSize > 0 ? Double(totalSent) / Double(totalSize) : 0
            state.currentSpeedStr = event.speedStr ?? ""

            if let sent = event.sent, let total = event.total {
                state.statusMessage = "↑ \(state.items[index].fileName) — \(formatBytes(sent))/\(formatBytes(total))  \(event.speedStr ?? "")"
            }

        case "upload_done":
            guard let path = event.path else { return }
            let itemIndex = state.uploadingIndex[path] ?? state.items.firstIndex { $0.relativePath == path }
            let wasUploaded = itemIndex.map { state.items[$0].status == .uploaded } ?? false

            if let index = itemIndex, index < state.items.count {
                state.items[index].status = .uploaded
                state.items[index].progress = 1.0
                state.items[index].errorMessage = ""
            }
            if !wasUploaded {
                state.uploadedFiles += 1
            }
            state.fileSent[path] = state.fileTotal[path] ?? state.fileSent[path] ?? 0
            state.uploadingIndex.removeValue(forKey: path)
            resolveFailedPath(path, state: &state)
            state.currentSpeedStr = ""

        case "upload_fail":
            guard let path = event.path else { return }
            if let index = state.uploadingIndex[path], index < state.items.count {
                state.items[index].status = .failed
                state.items[index].errorMessage = event.error ?? "未知错误"
            }
            if state.failedPaths.insert(path).inserted {
                state.failedFiles += 1
            }
            state.uploadingIndex.removeValue(forKey: path)
            state.statusMessage = "上传失败: \(event.name ?? path)"

        case "auth_expired":
            clearAuthorizationFailures(state: &state)
            state.currentSpeedStr = ""
            state.statusMessage = event.error ?? "登录已失效，请重新授权"
            appendLog(
                LogEntry(time: Date(), type: event.type, message: logMessage, isError: true),
                to: &state
            )

        case "skip":
            state.skippedFiles += 1
            guard let path = event.path, let name = event.name else { return }
            let itemIndex = state.uploadingIndex[path] ?? state.items.firstIndex { $0.relativePath == path }
            if let index = itemIndex, index < state.items.count {
                state.items[index].status = .skipped
                state.items[index].progress = 1.0
                state.items[index].reason = event.detail ?? "已跳过"
                state.items[index].errorMessage = ""
                state.uploadingIndex.removeValue(forKey: path)
                if state.fileTotal[path] != nil {
                    state.totalFiles = max(0, state.totalFiles - 1)
                }
            } else {
                state.items.append(
                    SyncItem(
                        fileName: name,
                        relativePath: path,
                        size: event.size ?? 0,
                        sizeStr: event.sizeStr ?? "",
                        status: .skipped,
                        progress: 1.0,
                        reason: event.detail ?? "已跳过",
                        errorMessage: "",
                        timestamp: Date()
                    )
                )
            }
            if event.reason == "cloud_current" {
                resolveFailedPath(path, state: &state)
            }

        case "mkdir":
            if let path = event.path {
                state.statusMessage = "创建文件夹: \(path)/"
            }

        case "watch_start":
            state.statusMessage = "监听中，等待文件变化..."

        case "watch_stop":
            state.statusMessage = "监听已停止"

        case "sync_done":
            state.statusMessage = "同步完成"

        case "download_start":
            if let name = event.name {
                state.currentFile = name
                state.currentProgress = 0
                state.currentSpeedStr = ""
                state.statusMessage = "下载: \(name) (\(event.sizeStr ?? ""))"
            }

        case "download_progress":
            let progress = Double(event.percent ?? 0) / 100.0
            state.currentProgress = progress
            state.currentSpeedStr = event.speedStr ?? ""
            if let received = event.received, let total = event.total {
                state.statusMessage = "↓ \(event.path ?? "") — \(formatBytes(received))/\(formatBytes(total))  \(event.speedStr ?? "")"
            }

        case "download_done":
            state.currentProgress = 1.0
            state.currentSpeedStr = ""
            state.statusMessage = "下载完成: \(event.name ?? "") (\(event.elapsed ?? "")s)"

        default:
            break
        }
    }

    private func appendLog(_ entry: LogEntry, to state: inout State) {
        if entry.type == "upload_fail", let path = entry.path {
            state.logs.removeAll { $0.type == "upload_fail" && $0.path == path }
        }
        state.logs.insert(entry, at: 0)
        if state.logs.count > 2_000 {
            state.logs.removeLast(500)
        }
    }

    private func resolveFailedPath(_ path: String, state: inout State) {
        if state.failedPaths.remove(path) != nil {
            state.failedFiles = max(0, state.failedFiles - 1)
        }
        state.logs.removeAll { $0.type == "upload_fail" && $0.path == path }
    }

    private func displayPath(for event: SyncEvent) -> String {
        if let path = event.path, !path.isEmpty { return path }
        if let name = event.name, !name.isEmpty { return name }
        return ""
    }

    private func isAuthorizationError(_ message: String) -> Bool {
        message.contains("登录已过期")
            || message.contains("请重新授权")
            || message.contains("HTTP 401")
    }

    private func formatBytes(_ bytes: Int64) -> String {
        if bytes < 1024 { return "\(bytes) B" }
        if bytes < 1024 * 1024 { return String(format: "%.1f KB", Double(bytes) / 1024) }
        if bytes < 1024 * 1024 * 1024 { return String(format: "%.1f MB", Double(bytes) / 1024 / 1024) }
        return String(format: "%.2f GB", Double(bytes) / 1024 / 1024 / 1024)
    }
}
