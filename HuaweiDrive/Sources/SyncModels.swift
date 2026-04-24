import Foundation

struct LogEntry: Identifiable, Equatable {
    let id: UUID
    let time: Date
    let type: String
    let message: String
    let isError: Bool

    init(id: UUID = UUID(), time: Date, type: String, message: String, isError: Bool) {
        self.id = id
        self.time = time
        self.type = type
        self.message = message
        self.isError = isError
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

struct SyncConfiguration: Codable, Equatable {
    var localDir: String
    var remoteFolder: String

    static let `default` = SyncConfiguration(localDir: "~/Desktop", remoteFolder: "Desktop")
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
