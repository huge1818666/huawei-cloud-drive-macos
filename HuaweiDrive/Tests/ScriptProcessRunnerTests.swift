import Foundation
import Testing
@testable import HuaweiDrive

struct ScriptProcessRunnerTests {
    @Test("runOutput 在脚本非零退出时抛出包含退出码的错误")
    func runOutputThrowsOnNonZeroExit() async throws {
        let tempRoot = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempRoot) }

        let scriptURL = tempRoot.appendingPathComponent("fail.js", isDirectory: false)
        try "console.error('boom'); process.exit(7);\n".write(to: scriptURL, atomically: true, encoding: .utf8)

        let runner = ScriptProcessRunner()
        do {
            _ = try await runner.runOutput(args: [], scriptDirectoryURL: tempRoot, scriptPathURL: scriptURL)
            Issue.record("Expected runOutput to throw for a non-zero exit")
        } catch {
            let message = error.localizedDescription
            #expect(message.contains("退出码 7"))
            #expect(message.contains("boom"))
        }
    }
}
