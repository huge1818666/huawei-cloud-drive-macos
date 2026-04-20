import Testing
@testable import HuaweiDrive

struct SyncRuntimeModeTests {
    @Test("watch 失败时会进入退避重试")
    func watchFailureSchedulesRetry() {
        let transition = SyncRuntimeMode.transitionAfterProcessExit(
            from: .watching(retryCount: 0),
            operation: .watch,
            exitCode: 2,
            wasStoppedByUser: false
        )

        #expect(transition.mode == .watching(retryCount: 1))
        #expect(transition.retryDelay == 2)
        #expect(transition.statusMessage.contains("第1次重启"))
    }

    @Test("watch 达到最大重试次数后进入错误态")
    func watchFailureStopsAfterMaxRetries() {
        let transition = SyncRuntimeMode.transitionAfterProcessExit(
            from: .watching(retryCount: SyncRuntimeMode.maxWatchRetries),
            operation: .watch,
            exitCode: 3,
            wasStoppedByUser: false
        )

        #expect(transition.mode == .error("监听连续失败\(SyncRuntimeMode.maxWatchRetries)次，已停止"))
        #expect(transition.retryDelay == nil)
    }

    @Test("用户主动停止 sync 时恢复到 idle")
    func syncStopTransitionsBackToIdle() {
        let transition = SyncRuntimeMode.transitionAfterProcessExit(
            from: .syncing,
            operation: .sync,
            exitCode: 15,
            wasStoppedByUser: true
        )

        #expect(transition.mode == .idle)
        #expect(transition.statusMessage == "同步已取消")
    }
}
