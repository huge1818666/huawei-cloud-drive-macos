import Foundation

enum ScriptCommand: String, Hashable {
    case auth
    case info
    case sync
    case watch
}

struct ScriptProcessExit: Equatable {
    let exitCode: Int32
    let reason: Process.TerminationReason
    let launchError: String?
}

protocol ScriptProcessRunning: AnyObject {
    func installProductionDependencies(in directoryURL: URL) throws
    func runOutput(args: [String], scriptDirectoryURL: URL, scriptPathURL: URL) async throws -> String
    func runStreaming(
        command: ScriptCommand,
        args: [String],
        scriptDirectoryURL: URL,
        scriptPathURL: URL,
        onLine: @escaping @Sendable (String) -> Void
    ) async -> ScriptProcessExit
    func terminate(command: ScriptCommand)
    func shellCommand(args: [String], scriptDirectoryURL: URL, scriptPathURL: URL) -> String
}

final class ScriptProcessRunner: ScriptProcessRunning, @unchecked Sendable {
    enum RunnerError: LocalizedError {
        case installFailed(code: Int32, output: String)
        case processLaunchFailed(String)

        var errorDescription: String? {
            switch self {
            case .installFailed(let code, let output):
                if output.isEmpty {
                    return "npm install --production 失败（退出码 \(code)）。"
                }
                return "npm install --production 失败（退出码 \(code)）：\(output)"
            case .processLaunchFailed(let message):
                return "无法启动脚本进程：\(message)"
            }
        }
    }

    private struct Invocation {
        let executableURL: URL
        let arguments: [String]
    }

    private let fileManager: FileManager
    private let environment: [String: String]
    private let processLock = NSLock()
    private var processes: [ScriptCommand: Process] = [:]

    init(fileManager: FileManager = .default, environment: [String: String] = ProcessInfo.processInfo.environment) {
        self.fileManager = fileManager
        self.environment = environment
    }

    func installProductionDependencies(in directoryURL: URL) throws {
        let invocation = npmInvocation(arguments: ["install", "--production"])
        let process = Process()
        let pipe = Pipe()

        process.executableURL = invocation.executableURL
        process.arguments = invocation.arguments
        process.currentDirectoryURL = directoryURL
        process.standardOutput = pipe
        process.standardError = pipe
        process.environment = mergedEnvironment()

        do {
            try process.run()
            process.waitUntilExit()
        } catch {
            throw RunnerError.processLaunchFailed(error.localizedDescription)
        }

        let output = String(data: pipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8)?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""

        guard process.terminationStatus == 0 else {
            throw RunnerError.installFailed(code: process.terminationStatus, output: output)
        }
    }

    func runOutput(args: [String], scriptDirectoryURL: URL, scriptPathURL: URL) async throws -> String {
        let invocation = nodeInvocation(scriptPathURL: scriptPathURL, args: args)

        return try await withCheckedThrowingContinuation { continuation in
            DispatchQueue.global().async {
                let process = Process()
                let pipe = Pipe()

                process.executableURL = invocation.executableURL
                process.arguments = invocation.arguments
                process.currentDirectoryURL = scriptDirectoryURL
                process.standardOutput = pipe
                process.standardError = pipe
                process.environment = self.mergedEnvironment()

                do {
                    try process.run()
                    process.waitUntilExit()
                    let data = pipe.fileHandleForReading.readDataToEndOfFile()
                    continuation.resume(returning: String(data: data, encoding: .utf8) ?? "")
                } catch {
                    continuation.resume(throwing: RunnerError.processLaunchFailed(error.localizedDescription))
                }
            }
        }
    }

    func runStreaming(
        command: ScriptCommand,
        args: [String],
        scriptDirectoryURL: URL,
        scriptPathURL: URL,
        onLine: @escaping @Sendable (String) -> Void
    ) async -> ScriptProcessExit {
        let invocation = nodeInvocation(scriptPathURL: scriptPathURL, args: args)

        return await withCheckedContinuation { continuation in
            DispatchQueue.global().async {
                let process = Process()
                let pipe = Pipe()

                process.executableURL = invocation.executableURL
                process.arguments = invocation.arguments
                process.currentDirectoryURL = scriptDirectoryURL
                process.standardOutput = pipe
                process.standardError = pipe
                process.environment = self.mergedEnvironment()

                let handle = pipe.fileHandleForReading
                var buffer = Data()

                func flushBuffer(isFinal: Bool = false) {
                    while let range = buffer.range(of: Data([0x0A])) {
                        let lineData = buffer.subdata(in: buffer.startIndex..<range.lowerBound)
                        buffer.removeSubrange(buffer.startIndex...range.lowerBound)
                        if let line = String(data: lineData, encoding: .utf8) {
                            onLine(line)
                        }
                    }

                    if isFinal, !buffer.isEmpty {
                        if let line = String(data: buffer, encoding: .utf8) {
                            onLine(line)
                        }
                        buffer.removeAll(keepingCapacity: false)
                    }
                }

                handle.readabilityHandler = { fileHandle in
                    let data = fileHandle.availableData
                    guard !data.isEmpty else { return }
                    buffer.append(data)
                    flushBuffer()
                }

                self.setProcess(process, for: command)

                do {
                    try process.run()
                    process.waitUntilExit()
                    flushBuffer(isFinal: true)
                    handle.readabilityHandler = nil
                    self.clearProcess(for: command, matching: process)
                    continuation.resume(
                        returning: ScriptProcessExit(
                            exitCode: process.terminationStatus,
                            reason: process.terminationReason,
                            launchError: nil
                        )
                    )
                } catch {
                    handle.readabilityHandler = nil
                    self.clearProcess(for: command, matching: process)
                    continuation.resume(
                        returning: ScriptProcessExit(
                            exitCode: -1,
                            reason: .exit,
                            launchError: error.localizedDescription
                        )
                    )
                }
            }
        }
    }

    func terminate(command: ScriptCommand) {
        processLock.lock()
        let process = processes[command]
        processLock.unlock()
        process?.terminate()
    }

    func shellCommand(args: [String], scriptDirectoryURL: URL, scriptPathURL: URL) -> String {
        let invocation = nodeInvocation(scriptPathURL: scriptPathURL, args: args)
        let executable = shellQuoted(invocation.executableURL.path)
        let arguments = invocation.arguments.map(shellQuoted).joined(separator: " ")
        let directory = shellQuoted(scriptDirectoryURL.path)
        return "cd \(directory) && \(executable) \(arguments)"
    }

    private func nodeInvocation(scriptPathURL: URL, args: [String]) -> Invocation {
        if let nodePath = preferredExecutablePath(named: "node") {
            return Invocation(executableURL: URL(fileURLWithPath: nodePath), arguments: [scriptPathURL.path] + args)
        }
        return Invocation(executableURL: URL(fileURLWithPath: "/usr/bin/env"), arguments: ["node", scriptPathURL.path] + args)
    }

    private func npmInvocation(arguments: [String]) -> Invocation {
        if let npmPath = preferredExecutablePath(named: "npm") {
            return Invocation(executableURL: URL(fileURLWithPath: npmPath), arguments: arguments)
        }
        return Invocation(executableURL: URL(fileURLWithPath: "/usr/bin/env"), arguments: ["npm"] + arguments)
    }

    private func preferredExecutablePath(named name: String) -> String? {
        let candidates = [
            "/opt/homebrew/bin/\(name)",
            "/usr/local/bin/\(name)"
        ]

        return candidates.first(where: { fileManager.fileExists(atPath: $0) })
    }

    private func mergedEnvironment() -> [String: String] {
        var merged = environment
        let preferredPath = "/opt/homebrew/bin:/usr/local/bin"
        if let currentPath = merged["PATH"], !currentPath.isEmpty {
            merged["PATH"] = "\(preferredPath):\(currentPath)"
        } else {
            merged["PATH"] = preferredPath
        }
        return merged
    }

    private func shellQuoted(_ value: String) -> String {
        "'\(value.replacingOccurrences(of: "'", with: "'\\''"))'"
    }

    private func setProcess(_ process: Process, for command: ScriptCommand) {
        processLock.lock()
        processes[command] = process
        processLock.unlock()
    }

    private func clearProcess(for command: ScriptCommand, matching process: Process) {
        processLock.lock()
        defer { processLock.unlock() }
        guard processes[command] === process else { return }
        processes.removeValue(forKey: command)
    }
}
