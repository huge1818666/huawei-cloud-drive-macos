import Foundation
import Testing
@testable import HuaweiDrive

struct SyncConfigServiceTests {
    @Test("配置文件不存在时会创建默认配置")
    func loadConfigurationCreatesDefaultConfigWhenMissing() throws {
        let tempRoot = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tempRoot) }

        let service = SyncConfigService(appSupportURL: tempRoot)
        let configuration = try service.loadConfiguration()

        #expect(configuration == .default)
        #expect(FileManager.default.fileExists(atPath: service.configURL.path))
    }

    @Test("保存后的配置可以被正确读回")
    func saveConfigurationRoundTripsValues() throws {
        let tempRoot = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tempRoot) }

        let service = SyncConfigService(appSupportURL: tempRoot)
        let expected = SyncConfiguration(localDir: "~/Documents", remoteFolder: "Work")

        try service.saveConfiguration(expected)
        let loaded = try service.loadConfiguration()

        #expect(loaded == expected)
    }

    @Test("旧配置缺少 safeMode 时默认开启安全模式")
    func loadConfigurationDefaultsSafeModeWhenMissing() throws {
        let tempRoot = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tempRoot) }

        let service = SyncConfigService(appSupportURL: tempRoot)
        try FileManager.default.createDirectory(at: service.scriptDirectoryURL, withIntermediateDirectories: true)
        let legacyJSON = """
        {
          "localDir": "~/Documents",
          "remoteFolder": "Work"
        }
        """
        try legacyJSON.write(to: service.configURL, atomically: true, encoding: .utf8)

        let loaded = try service.loadConfiguration()

        #expect(loaded == SyncConfiguration(localDir: "~/Documents", remoteFolder: "Work", safeMode: true))
    }

    @Test("旧配置会迁移为单个 syncRoots 项")
    func loadConfigurationCreatesSyncRootsForLegacyConfig() throws {
        let tempRoot = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tempRoot) }

        let service = SyncConfigService(appSupportURL: tempRoot)
        try FileManager.default.createDirectory(at: service.scriptDirectoryURL, withIntermediateDirectories: true)
        let legacyJSON = """
        {
          "localDir": "~/Desktop",
          "remoteFolder": "Desktop",
          "safeMode": true
        }
        """
        try legacyJSON.write(to: service.configURL, atomically: true, encoding: .utf8)

        let loaded = try service.loadConfiguration()

        #expect(loaded.syncRoots == [SyncRootConfiguration(localDir: "~/Desktop", remoteFolder: "Desktop")])
    }

    @Test("多同步目录配置可以被正确读回")
    func saveConfigurationRoundTripsMultipleRoots() throws {
        let tempRoot = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tempRoot) }

        let service = SyncConfigService(appSupportURL: tempRoot)
        let expected = SyncConfiguration(
            syncRoots: [
                SyncRootConfiguration(localDir: "~/Desktop", remoteFolder: "Desktop"),
                SyncRootConfiguration(localDir: "~/Documents", remoteFolder: "Documents")
            ],
            safeMode: false
        )

        try service.saveConfiguration(expected)
        let loaded = try service.loadConfiguration()

        #expect(loaded == expected)
        #expect(loaded.localDir == "~/Desktop")
        #expect(loaded.remoteFolder == "Desktop")
    }
}
