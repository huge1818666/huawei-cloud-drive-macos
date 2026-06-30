import Testing
@testable import HuaweiDrive

struct SyncEventReducerTests {
    @Test("上传成功会消解同路径旧失败")
    func uploadDoneResolvesPreviousFailure() {
        let reducer = SyncEventReducer()
        var state = SyncEventReducer.State()

        reducer.applyLine(#"{"type":"upload_start","path":"dir/libheif.d.ts","name":"libheif.d.ts","size":38668,"sizeStr":"37.8 KB","reason":"new"}"#, state: &state)
        reducer.applyLine(#"{"type":"upload_fail","path":"dir/libheif.d.ts","name":"libheif.d.ts","error":"请求格式错误，请重试（HTTP 400；API 22034040；Invalid upload metadata）"}"#, state: &state)

        #expect(state.failedFiles == 1)
        #expect(state.logs.first?.message.contains("dir/libheif.d.ts") == true)

        reducer.applyLine(#"{"type":"upload_done","path":"dir/libheif.d.ts","name":"libheif.d.ts","size":38668,"sizeStr":"37.8 KB","elapsed":"1.2"}"#, state: &state)

        #expect(state.failedFiles == 0)
        #expect(state.uploadedFiles == 1)
        #expect(state.items.first?.status == .uploaded)
        #expect(!state.logs.contains { $0.type == "upload_fail" && $0.path == "dir/libheif.d.ts" })
    }

    @Test("cloud_current 跳过会消解同路径旧失败")
    func cloudCurrentSkipResolvesPreviousFailure() {
        let reducer = SyncEventReducer()
        var state = SyncEventReducer.State()

        reducer.applyLine(#"{"type":"upload_start","path":"dir/report.xlsx","name":"report.xlsx","size":42,"sizeStr":"42 B","reason":"modified"}"#, state: &state)
        reducer.applyLine(#"{"type":"upload_fail","path":"dir/report.xlsx","name":"report.xlsx","error":"上传确认超时，将在下次同步时自动重试"}"#, state: &state)
        reducer.applyLine(#"{"type":"skip","path":"dir/report.xlsx","name":"report.xlsx","size":42,"sizeStr":"42 B","reason":"cloud_current","detail":"云端已是最新"}"#, state: &state)

        #expect(state.failedFiles == 0)
        #expect(state.skippedFiles == 1)
        #expect(state.items.first?.status == .skipped)
        #expect(!state.logs.contains { $0.isError && $0.path == "dir/report.xlsx" })
    }

    @Test("授权成功清理登录过期造成的旧失败")
    func clearAuthorizationFailuresRemovesExpiredLoginErrors() {
        let reducer = SyncEventReducer()
        var state = SyncEventReducer.State()

        reducer.applyLine(#"{"type":"upload_start","path":"scripts/__pycache__/browser_client.cpython-314.pyc","name":"browser_client.cpython-314.pyc","size":42,"sizeStr":"42 B","reason":"new"}"#, state: &state)
        reducer.applyLine(#"{"type":"upload_fail","path":"scripts/__pycache__/browser_client.cpython-314.pyc","name":"browser_client.cpython-314.pyc","error":"同步文件变化失败: 登录已过期，请重新授权（HTTP 401）"}"#, state: &state)

        #expect(state.failedFiles == 1)
        #expect(state.logs.contains { $0.isError && $0.message.contains("登录已过期") })

        reducer.clearAuthorizationFailures(state: &state)

        #expect(state.failedFiles == 0)
        #expect(state.items.isEmpty)
        #expect(!state.logs.contains { $0.message.contains("登录已过期") })
    }

    @Test("auth_expired 清理旧登录失败并保留单条授权提示")
    func authExpiredEventClearsOldFailuresAndKeepsPrompt() {
        let reducer = SyncEventReducer()
        var state = SyncEventReducer.State()

        reducer.applyLine(#"{"type":"upload_start","path":"tests/import-member-export.test.mjs","name":"import-member-export.test.mjs","size":42,"sizeStr":"42 B","reason":"new"}"#, state: &state)
        reducer.applyLine(#"{"type":"upload_fail","path":"tests/import-member-export.test.mjs","name":"import-member-export.test.mjs","error":"同步文件变化失败: 登录已过期，请重新授权（HTTP 401；API 21000401）"}"#, state: &state)

        reducer.applyLine(#"{"type":"auth_expired","error":"登录已失效，请重新授权"}"#, state: &state)

        #expect(state.failedFiles == 0)
        #expect(state.items.isEmpty)
        #expect(state.statusMessage == "登录已失效，请重新授权")
        #expect(state.logs.first?.type == "auth_expired")
        #expect(state.logs.first?.isError == true)
        #expect(!state.logs.dropFirst().contains { $0.message.contains("登录已过期") })
    }
}
