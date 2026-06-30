import Foundation

enum SyncRuntimeMode: Equatable {
    case preparing
    case idle
    case syncing
    case watching(retryCount: Int)
    case error(String)

    static let watchRetryDelays: [TimeInterval] = [2, 5, 10]
    static let maxWatchRetries = 3

    enum Operation {
        case sync
        case watch
    }

    struct Transition: Equatable {
        let mode: SyncRuntimeMode
        let statusMessage: String
        let retryDelay: TimeInterval?
    }

    var isSyncing: Bool {
        if case .syncing = self { return true }
        return false
    }

    var isPreparing: Bool {
        if case .preparing = self { return true }
        return false
    }

    var isWatching: Bool {
        if case .watching = self { return true }
        return false
    }

    var isError: Bool {
        if case .error = self { return true }
        return false
    }

    static func transitionAfterProcessExit(
        from mode: SyncRuntimeMode,
        operation: Operation,
        exitCode: Int32,
        wasStoppedByUser: Bool
    ) -> Transition {
        switch operation {
        case .sync:
            if wasStoppedByUser {
                return Transition(mode: .idle, statusMessage: "同步已取消", retryDelay: nil)
            }
            if exitCode == 0 {
                return Transition(mode: .idle, statusMessage: "同步完成", retryDelay: nil)
            }
            let message = "同步异常退出(code=\(exitCode))"
            return Transition(mode: .error(message), statusMessage: message, retryDelay: nil)

        case .watch:
            if wasStoppedByUser || exitCode == 0 {
                return Transition(mode: .idle, statusMessage: "监听已停止", retryDelay: nil)
            }

            let currentRetryCount: Int
            if case .watching(let retryCount) = mode {
                currentRetryCount = retryCount
            } else {
                currentRetryCount = 0
            }

            if currentRetryCount < maxWatchRetries {
                let delay = watchRetryDelays[min(currentRetryCount, watchRetryDelays.count - 1)]
                let nextRetryCount = currentRetryCount + 1
                let message = "监听异常退出(code=\(exitCode))，\(Int(delay))秒后第\(nextRetryCount)次重启..."
                return Transition(mode: .watching(retryCount: nextRetryCount), statusMessage: message, retryDelay: delay)
            }

            let message = "监听连续失败\(currentRetryCount)次，已停止"
            return Transition(mode: .error(message), statusMessage: message, retryDelay: nil)
        }
    }
}
