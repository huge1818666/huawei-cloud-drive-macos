import Foundation

struct LogEntry: Identifiable, Equatable {
    let id: UUID
    let time: Date
    let type: String
    let message: String
    let isError: Bool
    let path: String?

    init(id: UUID = UUID(), time: Date, type: String, message: String, isError: Bool, path: String? = nil) {
        self.id = id
        self.time = time
        self.type = type
        self.message = message
        self.isError = isError
        self.path = path
    }
}

struct SyncItem: Identifiable, Equatable {
    let id: UUID
    let fileName: String
    let relativePath: String
    let size: Int64
    let sizeStr: String
    var status: SyncStatus
    var progress: Double
    var reason: String
    var errorMessage: String
    let timestamp: Date

    init(
        id: UUID = UUID(),
        fileName: String,
        relativePath: String,
        size: Int64,
        sizeStr: String,
        status: SyncStatus,
        progress: Double,
        reason: String,
        errorMessage: String,
        timestamp: Date
    ) {
        self.id = id
        self.fileName = fileName
        self.relativePath = relativePath
        self.size = size
        self.sizeStr = sizeStr
        self.status = status
        self.progress = progress
        self.reason = reason
        self.errorMessage = errorMessage
        self.timestamp = timestamp
    }

    enum SyncStatus: String {
        case pending = "等待中"
        case uploading = "上传中"
        case uploaded = "已上传"
        case failed = "失败"
        case skipped = "已跳过"
    }
}

struct SyncRootConfiguration: Codable, Equatable {
    var localDir: String
    var remoteFolder: String

    static let `default` = SyncRootConfiguration(localDir: "~/Desktop", remoteFolder: "Desktop")

    init(localDir: String, remoteFolder: String) {
        self.localDir = localDir
        self.remoteFolder = remoteFolder
    }

    func normalized(fallback: SyncRootConfiguration = .default) -> SyncRootConfiguration {
        SyncRootConfiguration(
            localDir: localDir.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? fallback.localDir : localDir,
            remoteFolder: remoteFolder.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? fallback.remoteFolder : remoteFolder
        )
    }
}

struct SyncConfiguration: Codable, Equatable {
    var localDir: String
    var remoteFolder: String
    var syncRoots: [SyncRootConfiguration]
    var safeMode: Bool

    static let `default` = SyncConfiguration(syncRoots: [.default], safeMode: true)

    init(localDir: String, remoteFolder: String, safeMode: Bool = true) {
        self.init(syncRoots: [SyncRootConfiguration(localDir: localDir, remoteFolder: remoteFolder)], safeMode: safeMode)
    }

    init(syncRoots: [SyncRootConfiguration], safeMode: Bool = true) {
        let normalizedRoots = syncRoots.map { $0.normalized() }
        let roots = normalizedRoots.isEmpty ? [SyncRootConfiguration.default] : normalizedRoots
        self.syncRoots = roots
        self.localDir = roots[0].localDir
        self.remoteFolder = roots[0].remoteFolder
        self.safeMode = safeMode
    }

    enum CodingKeys: String, CodingKey {
        case localDir
        case remoteFolder
        case syncRoots
        case safeMode
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let safeMode = try container.decodeIfPresent(Bool.self, forKey: .safeMode) ?? Self.default.safeMode
        let decodedRoots = try container.decodeIfPresent([SyncRootConfiguration].self, forKey: .syncRoots)
        if let decodedRoots, !decodedRoots.isEmpty {
            self.init(syncRoots: decodedRoots, safeMode: safeMode)
            return
        }

        let localDir = try container.decodeIfPresent(String.self, forKey: .localDir) ?? Self.default.localDir
        let remoteFolder = try container.decodeIfPresent(String.self, forKey: .remoteFolder) ?? Self.default.remoteFolder
        self.init(localDir: localDir, remoteFolder: remoteFolder, safeMode: safeMode)
    }
}

struct SyncSettingsSnapshot: Equatable {
    var configuration: SyncConfiguration
    var syncOnLaunch: Bool
    var watchOnLaunch: Bool
    var versionText: String
}

struct SyncEvent: Decodable, Equatable {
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
