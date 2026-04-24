import Foundation
import Combine
import AppKit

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
    @Published var logs: [LogEntry] = []

    private let configService: SyncConfigService
    private let preferences: SyncPreferences
    private let processRunner: ScriptProcessRunning
    private let eventReducer: SyncEventReducer

    private var reducerState = SyncEventReducer.State()
    private var didHandleInitialLaunch = false
    private var userStoppedCommands: Set<ScriptCommand> = []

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

        prepareRuntime()
        syncPublishedState()
        refreshAuthorization()
    }

    var isSyncing: Bool { runtimeMode.isSyncing }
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
        didHandleInitialLaunch = true

        guard !hasRuntimeError, isAuthorized else { return }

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
        runtimeMode = .idle
        runtimeErrorMessage = nil
        prepareRuntime()
        syncPublishedState()
        refreshAuthorization()
    }

    func settingsSnapshot() -> SyncSettingsSnapshot {
        let configuration = SyncConfiguration(localDir: configLocalDir, remoteFolder: configRemoteFolder)
        return preferences.snapshot(configuration: configuration, versionText: configService.displayVersionText)
    }

    func saveSettings(
        localDir: String,
        remoteFolder: String,
        syncOnLaunch: Bool,
        watchOnLaunch: Bool
    ) throws {
        let configuration = SyncConfiguration(
            localDir: localDir.isEmpty ? SyncConfiguration.default.localDir : localDir,
            remoteFolder: remoteFolder.isEmpty ? SyncConfiguration.default.remoteFolder : remoteFolder
        )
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

    func openAuthInTerminal() {
        guard !hasRuntimeError else { return }

        let command = processRunner.shellCommand(
            args: [ScriptCommand.auth.rawValue],
            scriptDirectoryURL: configService.scriptDirectoryURL,
            scriptPathURL: configService.scriptPathURL
        )
        let script = """
        tell application "Terminal"
            activate
            do script "\(appleScriptEscaped(command))"
        end tell
        """

        if let appleScript = NSAppleScript(source: script) {
            var errorInfo: NSDictionary?
            appleScript.executeAndReturnError(&errorInfo)
            if let errorInfo {
                applyRuntimeError("无法打开授权终端：\(errorInfo)")
            }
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
            applyRuntimeError("获取云盘信息失败：\(error.localizedDescription)")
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

    private func prepareRuntime() {
        do {
            try configService.prepareRuntime(using: processRunner)
            loadConfiguration()
        } catch {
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
    }

    private func handleProcessLine(_ line: String) {
        eventReducer.applyLine(line, state: &reducerState)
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

            if let retryDelay = transition.retryDelay, case .watching(let nextRetryCount) = transition.mode {
                try? await Task.sleep(nanoseconds: UInt64(retryDelay * 1_000_000_000))
                guard runtimeMode == .watching(retryCount: nextRetryCount) else { return }
                launchWatch(retryCount: nextRetryCount)
            }

        case .auth, .info:
            break
        }
    }

    private func applyRuntimeError(_ message: String) {
        runtimeMode = .error(message)
        runtimeErrorMessage = message
        eventReducer.applyRuntimeError(message, state: &reducerState)
        syncPublishedState()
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

    private func appleScriptEscaped(_ value: String) -> String {
        value.replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "\"", with: "\\\"")
    }
}
