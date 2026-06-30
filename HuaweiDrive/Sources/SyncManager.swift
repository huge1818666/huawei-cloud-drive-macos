import Foundation
import Combine
import ServiceManagement

@MainActor
final class SyncManager: ObservableObject {
    static let shared = SyncManager()

    @Published private(set) var runtimeMode: SyncRuntimeMode = .idle
    @Published private(set) var runtimeErrorMessage: String?
    @Published private(set) var isAuthorized = false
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
    @Published private(set) var configLocalDir = SyncConfiguration.default.localDir
    @Published private(set) var configRemoteFolder = SyncConfiguration.default.remoteFolder
    @Published private(set) var configSyncRoots = SyncConfiguration.default.syncRoots
    @Published private(set) var configSafeMode = SyncConfiguration.default.safeMode
    @Published private(set) var launchAtLogin = false
    @Published var isAuthorizationPresented = false
    @Published var logs: [LogEntry] = []

    private let configService: SyncConfigService
    private let preferences: SyncPreferences
    private let processRunner: ScriptProcessRunning
    private let eventReducer: SyncEventReducer

    private var reducerState = SyncEventReducer.State()
    private var didHandleInitialLaunch = false
    private var userStoppedCommands: Set<ScriptCommand> = []
    private var shouldRestartWatchAfterAuthorization = false
    private var authorizationExpiredMessage: String?

    init(
        configService: SyncConfigService = SyncConfigService(),
        preferences: SyncPreferences = SyncPreferences(),
        processRunner: ScriptProcessRunning = ScriptProcessRunner(),
        eventReducer: SyncEventReducer = SyncEventReducer()
    ) {
        self.configService = configService
        self.preferences = preferences
        self.processRunner = processRunner
        self.eventReducer = eventReducer

        refreshLaunchAtLoginStatus()
        beginRuntimePreparation()
    }

    var isSyncing: Bool { runtimeMode.isSyncing }
    var isPreparing: Bool { runtimeMode.isPreparing }
    var isWatching: Bool { runtimeMode.isWatching }
    var hasRuntimeError: Bool { runtimeMode.isError }
    var scriptDir: String { configService.scriptDirectoryURL.path }
    var appVersionText: String { configService.displayVersionText }
    var menuBarSymbolName: String {
        if hasRuntimeError { return "exclamationmark.triangle.fill" }
        if isSyncing { return "arrow.triangle.2.circlepath" }
        if isWatching { return "arrow.triangle.2.circlepath.circle" }
        return "cloud.fill"
    }

    func performInitialLaunchActionsIfNeeded() {
        guard !didHandleInitialLaunch else { return }
        guard !isPreparing else { return }

        guard !hasRuntimeError, isAuthorized else { return }
        didHandleInitialLaunch = true

        switch preferences.startupAction() {
        case .watch:
            startWatch()
        case .sync:
            startSync()
        case .none:
            break
        }
    }

    func retrySetup() {
        didHandleInitialLaunch = false
        beginRuntimePreparation()
    }

    func refreshLaunchAtLoginStatus() {
        launchAtLogin = SMAppService.mainApp.status == .enabled
    }

    func setLaunchAtLogin(_ enabled: Bool) throws {
        if enabled {
            try SMAppService.mainApp.register()
        } else {
            try SMAppService.mainApp.unregister()
        }
        refreshLaunchAtLoginStatus()
    }

    func settingsSnapshot() -> SyncSettingsSnapshot {
        let configuration = SyncConfiguration(syncRoots: configSyncRoots, safeMode: configSafeMode)
        return preferences.snapshot(configuration: configuration, versionText: configService.displayVersionText)
    }

    func saveSettings(
        syncRoots: [SyncRootConfiguration],
        safeMode: Bool,
        syncOnLaunch: Bool,
        watchOnLaunch: Bool
    ) throws {
        let configuration = SyncConfiguration(
            syncRoots: syncRoots.isEmpty ? SyncConfiguration.default.syncRoots : syncRoots,
            safeMode: safeMode
        )
        try Self.validateSyncRoots(configuration.syncRoots)
        try configService.saveConfiguration(configuration)
        preferences.update(syncOnLaunch: syncOnLaunch, watchOnLaunch: watchOnLaunch)
        applyConfiguration(configuration)
    }

    func reloadConfig() {
        loadConfiguration()
    }

    func clearLogs() {
        eventReducer.clearLogs(state: &reducerState)
        syncPublishedState()
    }

    func checkAuth() {
        refreshAuthorization()
    }

    func beginAuthorization() {
        guard !isPreparing else { return }
        isAuthorizationPresented = true
    }

    func authorizationURL() async throws -> URL {
        guard !isPreparing else {
            throw SyncAuthorizationError.runtimeNotReady
        }

        let output = try await processRunner.runOutput(
            args: [ScriptCommand.authURL.rawValue],
            scriptDirectoryURL: configService.scriptDirectoryURL,
            scriptPathURL: configService.scriptPathURL
        )
        let value = output.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: value) else {
            throw SyncAuthorizationError.invalidAuthorizeURL(value)
        }
        return url
    }

    func completeAuthorization(code: String) async throws {
        guard !isPreparing else {
            throw SyncAuthorizationError.runtimeNotReady
        }

        let shouldResumeWatch = runtimeMode.isWatching || shouldRestartWatchAfterAuthorization
        _ = try await processRunner.runOutput(
            args: [ScriptCommand.exchange.rawValue, code],
            scriptDirectoryURL: configService.scriptDirectoryURL,
            scriptPathURL: configService.scriptPathURL
        )
        authorizationExpiredMessage = nil
        reducerState.statusMessage = "授权成功"
        eventReducer.clearAuthorizationFailures(state: &reducerState)
        isAuthorized = true
        syncPublishedState()
        refreshAuthorization()
        if shouldResumeWatch {
            if !runtimeMode.isWatching {
                shouldRestartWatchAfterAuthorization = false
                startWatch()
                return
            }
            restartWatchAfterAuthorization()
        }
    }

    func refreshAuthorization() {
        isAuthorized = configService.authorizationTokenExists()
        if isAuthorized {
            Task { await fetchInfo() }
        } else {
            reducerState.userName = ""
            reducerState.usedSpace = ""
            reducerState.totalSpace = ""
            syncPublishedState()
        }
    }

    func fetchInfo() async {
        guard !hasRuntimeError else { return }

        do {
            let output = try await processRunner.runOutput(
                args: [ScriptCommand.info.rawValue],
                scriptDirectoryURL: configService.scriptDirectoryURL,
                scriptPathURL: configService.scriptPathURL
            )
            eventReducer.applyInfoOutput(output, state: &reducerState)
            syncPublishedState()
        } catch {
            isAuthorized = false
            reducerState.userName = ""
            reducerState.usedSpace = ""
            reducerState.totalSpace = ""
            eventReducer.applyRuntimeError("获取云盘信息失败：\(error.localizedDescription)", state: &reducerState)
            syncPublishedState()
        }
    }

    func startSync() {
        guard runtimeMode == .idle, !hasRuntimeError else { return }
        userStoppedCommands.remove(.sync)
        runtimeMode = .syncing
        runtimeErrorMessage = nil
        eventReducer.resetForNewRun(state: &reducerState, statusMessage: "正在同步...")
        syncPublishedState()

        Task {
            let exit = await processRunner.runStreaming(
                command: .sync,
                args: [ScriptCommand.sync.rawValue],
                scriptDirectoryURL: configService.scriptDirectoryURL,
                scriptPathURL: configService.scriptPathURL,
                onLine: { [weak self] line in
                    Task { @MainActor in
                        self?.handleProcessLine(line)
                    }
                }
            )
            await handleCommandExit(.sync, args: [ScriptCommand.sync.rawValue], exit: exit)
        }
    }

    func startWatch() {
        guard runtimeMode == .idle, !hasRuntimeError else { return }
        userStoppedCommands.remove(.watch)
        runtimeMode = .watching(retryCount: 0)
        runtimeErrorMessage = nil
        eventReducer.resetForNewRun(state: &reducerState, statusMessage: "监听中...")
        syncPublishedState()
        launchWatch(retryCount: 0)
    }

    func stopWatch() {
        userStoppedCommands.insert(.watch)
        processRunner.terminate(command: .watch)
    }

    func stopSync() {
        userStoppedCommands.insert(.sync)
        processRunner.terminate(command: .sync)
    }

    func retryFailed() {
        items.removeAll(where: { $0.status == .failed })
        failedFiles = 0
        reducerState.items = items
        reducerState.failedFiles = failedFiles
        startSync()
    }

    func dismissFailed() {
        items.removeAll(where: { $0.status == .failed })
        failedFiles = 0
        reducerState.items = items
        reducerState.failedFiles = failedFiles
        syncPublishedState()
    }

    private func beginRuntimePreparation() {
        guard !isPreparing else { return }
        runtimeMode = .preparing
        runtimeErrorMessage = nil
        reducerState.statusMessage = "正在初始化同步引擎..."
        syncPublishedState()

        let configService = self.configService
        let processRunner = self.processRunner
        DispatchQueue.global(qos: .userInitiated).async {
            let result: Result<SyncConfiguration, Error>
            do {
                try configService.prepareRuntime(using: processRunner)
                result = .success(try configService.loadConfiguration())
            } catch {
                result = .failure(error)
            }

            Task { @MainActor [weak self] in
                self?.completeRuntimePreparation(result)
            }
        }
    }

    private func completeRuntimePreparation(_ result: Result<SyncConfiguration, Error>) {
        switch result {
        case .success(let configuration):
            runtimeMode = .idle
            runtimeErrorMessage = nil
            reducerState.statusMessage = "就绪"
            applyConfiguration(configuration)
            syncPublishedState()
            refreshAuthorization()
            performInitialLaunchActionsIfNeeded()
        case .failure(let error):
            applyRuntimeError(error.localizedDescription)
        }
    }

    private func loadConfiguration() {
        do {
            let configuration = try configService.loadConfiguration()
            applyConfiguration(configuration)
        } catch {
            applyRuntimeError(error.localizedDescription)
        }
    }

    private func applyConfiguration(_ configuration: SyncConfiguration) {
        configLocalDir = configuration.localDir
        configRemoteFolder = configuration.remoteFolder
        configSyncRoots = configuration.syncRoots
        configSafeMode = configuration.safeMode
    }

    private static func validateSyncRoots(_ roots: [SyncRootConfiguration]) throws {
        var seenLocal: [String: SyncRootConfiguration] = [:]
        var seenRemote: [String: SyncRootConfiguration] = [:]
        let expanded = roots.map { root in
            (root: root, localPath: canonicalLocalPath(root.localDir))
        }

        for item in expanded {
            let localKey = item.localPath.lowercased()
            if seenLocal[localKey] != nil {
                throw SyncSettingsValidationError.duplicateLocalRoot(item.root.localDir)
            }
            seenLocal[localKey] = item.root

            let remoteKey = item.root.remoteFolder.replacingOccurrences(of: ":", with: "-").lowercased()
            if seenRemote[remoteKey] != nil {
                throw SyncSettingsValidationError.duplicateRemoteFolder(item.root.remoteFolder)
            }
            seenRemote[remoteKey] = item.root
        }

        for leftIndex in expanded.indices {
            for rightIndex in expanded.indices where rightIndex > leftIndex {
                let left = expanded[leftIndex]
                let right = expanded[rightIndex]
                if isPath(left.localPath, insideOrEqualTo: right.localPath)
                    || isPath(right.localPath, insideOrEqualTo: left.localPath) {
                    throw SyncSettingsValidationError.nestedLocalRoots(left.root.localDir, right.root.localDir)
                }
            }
        }
    }

    private static func canonicalLocalPath(_ value: String) -> String {
        let expanded = NSString(string: value).expandingTildeInPath
        return NSString(string: expanded).standardizingPath
    }

    private static func isPath(_ child: String, insideOrEqualTo parent: String) -> Bool {
        if child == parent { return true }
        let normalizedParent = parent.hasSuffix("/") ? parent : parent + "/"
        return child.hasPrefix(normalizedParent)
    }

    private func handleProcessLine(_ line: String) {
        let event = decodeSyncEvent(from: line)
        eventReducer.applyLine(line, state: &reducerState)
        if event?.type == "auth_expired" {
            handleAuthorizationExpired(message: event?.error)
            return
        }
        syncPublishedState()
    }

    private func decodeSyncEvent(from line: String) -> SyncEvent? {
        let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let data = trimmed.data(using: .utf8) else { return nil }
        return try? JSONDecoder().decode(SyncEvent.self, from: data)
    }

    private func handleAuthorizationExpired(message: String?) {
        let displayMessage = message?.isEmpty == false ? message! : "登录已失效，请重新授权"
        authorizationExpiredMessage = displayMessage
        isAuthorized = false
        reducerState.userName = ""
        reducerState.usedSpace = ""
        reducerState.totalSpace = ""
        eventReducer.clearAuthorizationFailures(state: &reducerState)
        reducerState.statusMessage = displayMessage

        if runtimeMode.isWatching {
            shouldRestartWatchAfterAuthorization = true
            userStoppedCommands.insert(.watch)
            processRunner.terminate(command: .watch)
        }
        if runtimeMode.isSyncing {
            userStoppedCommands.insert(.sync)
            processRunner.terminate(command: .sync)
        }

        runtimeMode = .idle
        runtimeErrorMessage = nil
        syncPublishedState()
    }

    private func launchWatch(retryCount: Int) {
        Task {
            let exit = await processRunner.runStreaming(
                command: .watch,
                args: [ScriptCommand.watch.rawValue],
                scriptDirectoryURL: configService.scriptDirectoryURL,
                scriptPathURL: configService.scriptPathURL,
                onLine: { [weak self] line in
                    Task { @MainActor in
                        self?.handleProcessLine(line)
                    }
                }
            )
            await handleCommandExit(.watch, args: [ScriptCommand.watch.rawValue], exit: exit, currentRetryCount: retryCount)
        }
    }

    private func handleCommandExit(
        _ command: ScriptCommand,
        args: [String],
        exit: ScriptProcessExit,
        currentRetryCount: Int = 0
    ) async {
        eventReducer.recordProcessExit(command: command, args: args, exit: exit, state: &reducerState)

        let wasStoppedByUser = userStoppedCommands.contains(command)
        userStoppedCommands.remove(command)

        if let expiredMessage = authorizationExpiredMessage, command == .sync || command == .watch {
            authorizationExpiredMessage = nil
            runtimeMode = .idle
            runtimeErrorMessage = nil
            reducerState.statusMessage = expiredMessage
            syncPublishedState()
            return
        }

        if let launchError = exit.launchError {
            applyRuntimeError("启动同步引擎失败：\(launchError)")
            syncPublishedState()
            return
        }

        switch command {
        case .sync:
            let transition = SyncRuntimeMode.transitionAfterProcessExit(
                from: runtimeMode,
                operation: .sync,
                exitCode: exit.exitCode,
                wasStoppedByUser: wasStoppedByUser
            )
            runtimeMode = transition.mode
            runtimeErrorMessage = transition.mode.isError ? transition.statusMessage : nil
            if exit.exitCode == 0 && !wasStoppedByUser {
                reducerState.lastSyncTime = Date()
                reducerState.statusMessage = eventReducer.syncSummary(for: reducerState)
                refreshAuthorization()
            } else {
                reducerState.statusMessage = transition.statusMessage
            }
            syncPublishedState()

        case .watch:
            let transition = SyncRuntimeMode.transitionAfterProcessExit(
                from: .watching(retryCount: currentRetryCount),
                operation: .watch,
                exitCode: exit.exitCode,
                wasStoppedByUser: wasStoppedByUser
            )
            runtimeMode = transition.mode
            runtimeErrorMessage = transition.mode.isError ? transition.statusMessage : nil
            reducerState.statusMessage = transition.statusMessage
            syncPublishedState()

            if wasStoppedByUser && shouldRestartWatchAfterAuthorization {
                shouldRestartWatchAfterAuthorization = false
                runtimeMode = .idle
                runtimeErrorMessage = nil
                reducerState.statusMessage = "授权已更新，正在重启监听..."
                syncPublishedState()
                startWatch()
                return
            }

            if let retryDelay = transition.retryDelay, case .watching(let nextRetryCount) = transition.mode {
                try? await Task.sleep(nanoseconds: UInt64(retryDelay * 1_000_000_000))
                if userStoppedCommands.contains(.watch) {
                    userStoppedCommands.remove(.watch)
                    runtimeMode = .idle
                    runtimeErrorMessage = nil
                    reducerState.statusMessage = "监听已停止"
                    syncPublishedState()
                    return
                }
                guard runtimeMode == .watching(retryCount: nextRetryCount) else { return }
                launchWatch(retryCount: nextRetryCount)
            }

        case .auth, .authURL, .exchange, .info:
            break
        }
    }

    private func applyRuntimeError(_ message: String) {
        runtimeMode = .error(message)
        runtimeErrorMessage = message
        eventReducer.applyRuntimeError(message, state: &reducerState)
        syncPublishedState()
    }

    private func restartWatchAfterAuthorization() {
        guard runtimeMode.isWatching else { return }
        shouldRestartWatchAfterAuthorization = true
        userStoppedCommands.insert(.watch)
        reducerState.statusMessage = "授权已更新，正在重启监听..."
        syncPublishedState()
        processRunner.terminate(command: .watch)
    }

    private func syncPublishedState() {
        items = reducerState.items
        lastSyncTime = reducerState.lastSyncTime
        totalFiles = reducerState.totalFiles
        uploadedFiles = reducerState.uploadedFiles
        failedFiles = reducerState.failedFiles
        skippedFiles = reducerState.skippedFiles
        currentFile = reducerState.currentFile
        currentProgress = reducerState.currentProgress
        currentSizeStr = reducerState.currentSizeStr
        currentSpeedStr = reducerState.currentSpeedStr
        statusMessage = reducerState.statusMessage
        userName = reducerState.userName
        usedSpace = reducerState.usedSpace
        totalSpace = reducerState.totalSpace
        logs = reducerState.logs
    }

}

enum SyncAuthorizationError: LocalizedError {
    case runtimeNotReady
    case invalidAuthorizeURL(String)

    var errorDescription: String? {
        switch self {
        case .runtimeNotReady:
            return "同步引擎尚未就绪，请稍后重试。"
        case .invalidAuthorizeURL(let value):
            return "授权链接无效：\(value)"
        }
    }
}

enum SyncSettingsValidationError: LocalizedError {
    case duplicateLocalRoot(String)
    case nestedLocalRoots(String, String)
    case duplicateRemoteFolder(String)

    var errorDescription: String? {
        switch self {
        case .duplicateLocalRoot(let path):
            return "同步目录重复：\(path)"
        case .nestedLocalRoots(let left, let right):
            return "同步目录不能互相嵌套：\(left) 和 \(right)"
        case .duplicateRemoteFolder(let folder):
            return "云盘目录重复：\(folder)"
        }
    }
}
