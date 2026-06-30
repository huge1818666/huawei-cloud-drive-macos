import Foundation

enum SyncConfigServiceError: LocalizedError {
    case missingBundleScripts
    case missingResource(String)
    case invalidConfiguration(String)
    case dependencyInstallFailed(String)

    var errorDescription: String? {
        switch self {
        case .missingBundleScripts:
            return "应用内置脚本资源缺失，无法启动同步引擎。"
        case .missingResource(let name):
            return "缺少运行所需资源：\(name)"
        case .invalidConfiguration(let detail):
            return "配置文件无效：\(detail)"
        case .dependencyInstallFailed(let detail):
            return "同步引擎初始化失败：\(detail)"
        }
    }
}

// SyncConfigService is used from background setup tasks, but it keeps no mutable
// shared state after initialization; file operations are scoped to each method call.
final class SyncConfigService: @unchecked Sendable {
    private let fileManager: FileManager
    private let bundle: Bundle

    let scriptDirectoryURL: URL

    init(
        fileManager: FileManager = .default,
        bundle: Bundle = .main,
        appSupportURL: URL? = nil
    ) {
        self.fileManager = fileManager
        self.bundle = bundle

        let resolvedAppSupportURL: URL
        if let appSupportURL {
            resolvedAppSupportURL = appSupportURL
        } else {
            let appSupportPath = NSSearchPathForDirectoriesInDomains(.applicationSupportDirectory, .userDomainMask, true).first ?? NSHomeDirectory()
            resolvedAppSupportURL = URL(fileURLWithPath: appSupportPath, isDirectory: true)
        }

        self.scriptDirectoryURL = resolvedAppSupportURL.appendingPathComponent("HuaweiDrive", isDirectory: true)
    }

    var scriptPathURL: URL {
        scriptDirectoryURL.appendingPathComponent("hw-drive.js", isDirectory: false)
    }

    var configURL: URL {
        scriptDirectoryURL.appendingPathComponent("config.json", isDirectory: false)
    }

    var tokenURL: URL {
        scriptDirectoryURL.appendingPathComponent("ACCESS_TOKEN.DATA", isDirectory: false)
    }

    var displayVersionText: String {
        let shortVersion = bundle.infoDictionary?["CFBundleShortVersionString"] as? String
        let buildVersion = bundle.infoDictionary?["CFBundleVersion"] as? String

        switch (shortVersion, buildVersion) {
        case let (short?, build?) where short != build:
            return "\(short) (\(build))"
        case let (short?, _):
            return short
        case let (_, build?):
            return build
        default:
            return "未知版本"
        }
    }

    func prepareRuntime(using processRunner: ScriptProcessRunning) throws {
        guard let bundleScriptsURL = bundle.resourceURL?.appendingPathComponent("scripts", isDirectory: true),
              fileManager.fileExists(atPath: bundleScriptsURL.path) else {
            throw SyncConfigServiceError.missingBundleScripts
        }

        let markerURL = scriptDirectoryURL.appendingPathComponent(".installed", isDirectory: false)
        let currentVersion = bundle.infoDictionary?["CFBundleVersion"] as? String ?? "0"

        if isRuntimeReady(markerURL: markerURL, expectedVersion: currentVersion) {
            if !fileManager.fileExists(atPath: configURL.path) {
                try saveConfiguration(.default)
            }
            return
        }

        try fileManager.createDirectory(at: scriptDirectoryURL, withIntermediateDirectories: true, attributes: nil)

        try copyRequiredResource(named: "hw-drive.js", from: bundleScriptsURL)
        try copyRequiredResource(named: "package.json", from: bundleScriptsURL)
        try copyRequiredResource(named: "package-lock.json", from: bundleScriptsURL)
        try copyDirectory(named: "lib", from: bundleScriptsURL)

        do {
            try processRunner.installProductionDependencies(in: scriptDirectoryURL)
        } catch {
            throw SyncConfigServiceError.dependencyInstallFailed(error.localizedDescription)
        }

        if !fileManager.fileExists(atPath: configURL.path) {
            try saveConfiguration(.default)
        }

        try currentVersion.write(to: markerURL, atomically: true, encoding: .utf8)
    }

    func loadConfiguration() throws -> SyncConfiguration {
        if !fileManager.fileExists(atPath: configURL.path) {
            try saveConfiguration(.default)
            return .default
        }

        let data = try Data(contentsOf: configURL)
        do {
            let decoded = try JSONDecoder().decode(SyncConfiguration.self, from: data)
            return SyncConfiguration(syncRoots: decoded.syncRoots, safeMode: decoded.safeMode)
        } catch {
            throw SyncConfigServiceError.invalidConfiguration(error.localizedDescription)
        }
    }

    func saveConfiguration(_ configuration: SyncConfiguration) throws {
        try fileManager.createDirectory(at: scriptDirectoryURL, withIntermediateDirectories: true, attributes: nil)
        let data = try JSONEncoder.prettySorted.encode(configuration)
        try data.write(to: configURL, options: [.atomic])
    }

    func authorizationTokenExists() -> Bool {
        fileManager.fileExists(atPath: tokenURL.path)
    }

    private func isRuntimeReady(markerURL: URL, expectedVersion: String) -> Bool {
        let requiredPaths = [
            scriptPathURL,
            scriptDirectoryURL.appendingPathComponent("package.json", isDirectory: false),
            scriptDirectoryURL.appendingPathComponent("package-lock.json", isDirectory: false),
            scriptDirectoryURL.appendingPathComponent("lib/api.js", isDirectory: false),
            scriptDirectoryURL.appendingPathComponent("lib/sync-engine.js", isDirectory: false),
            scriptDirectoryURL.appendingPathComponent("lib/runtime.js", isDirectory: false),
            scriptDirectoryURL.appendingPathComponent("node_modules/chokidar", isDirectory: true),
        ]

        guard fileManager.fileExists(atPath: markerURL.path),
              requiredPaths.allSatisfy({ fileManager.fileExists(atPath: $0.path) }),
              let installedVersion = try? String(contentsOf: markerURL, encoding: .utf8)
                .trimmingCharacters(in: .whitespacesAndNewlines),
              installedVersion == expectedVersion else {
            return false
        }
        return true
    }

    private func copyRequiredResource(named name: String, from scriptsURL: URL) throws {
        let sourceURL = scriptsURL.appendingPathComponent(name, isDirectory: false)
        guard fileManager.fileExists(atPath: sourceURL.path) else {
            throw SyncConfigServiceError.missingResource(name)
        }

        let destinationURL = scriptDirectoryURL.appendingPathComponent(name, isDirectory: false)
        try? fileManager.removeItem(at: destinationURL)
        try fileManager.copyItem(at: sourceURL, to: destinationURL)
    }

    private func copyDirectory(named name: String, from scriptsURL: URL) throws {
        let sourceURL = scriptsURL.appendingPathComponent(name, isDirectory: true)
        guard fileManager.fileExists(atPath: sourceURL.path) else {
            throw SyncConfigServiceError.missingResource(name)
        }

        let destinationURL = scriptDirectoryURL.appendingPathComponent(name, isDirectory: true)
        try? fileManager.removeItem(at: destinationURL)
        try fileManager.copyItem(at: sourceURL, to: destinationURL)
    }
}

private extension JSONEncoder {
    static var prettySorted: JSONEncoder {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        return encoder
    }
}
