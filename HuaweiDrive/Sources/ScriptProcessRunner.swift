import Foundation

enum ScriptCommand: String, Hashable {
    case auth
    case authURL = "auth-url"
    case exchange
    case info
    case sync
    case watch
}

struct ScriptProcessExit: Equatable {
    let exitCode: Int32
    let reason: Process.TerminationReason
    let launchError: String?
}

protocol ScriptProcessRunning: AnyObject, Sendable {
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

// The runner is shared across main/background tasks. Mutable process tracking is
// guarded by processLock; the remaining stored properties are immutable after init.
final class ScriptProcessRunner: ScriptProcessRunning, @unchecked Sendable {
    enum RunnerError: LocalizedError {
        case installFailed(code: Int32, output: String)
        case processLaunchFailed(String)
        case processFailed(code: Int32, output: String)

        var errorDescription: String? {
            switch self {
            case .installFailed(let code, let output):
                if output.isEmpty {
                    return "npm install --omit=dev 失败（退出码 \(code)）。"
                }
                return "npm install --omit=dev 失败（退出码 \(code)）：\(output)"
            case .processLaunchFailed(let message):
                return "无法启动脚本进程：\(message)"
            case .processFailed(let code, let output):
                if output.isEmpty {
                    return "脚本进程失败（退出码 \(code)）。"
                }
                return "脚本进程失败（退出码 \(code)）：\(output)"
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
        let invocation = npmInvocation(arguments: ["install", "--omit=dev"])
        let process = Process()
        let pipe = Pipe()

        process.executableURL = invocation.executableURL
        process.arguments = invocation.arguments
        process.currentDirectoryURL = directoryURL
        process.standardOutput = pipe
        process.standardError = pipe
        process.environment = mergedEnvironment()

        let result = try runProcessAndCaptureOutput(process, pipe: pipe)
        guard result.exitCode == 0 else {
            throw RunnerError.installFailed(code: result.exitCode, output: result.output)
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
                    let result = try self.runProcessAndCaptureOutput(process, pipe: pipe)
                    guard result.exitCode == 0 else {
                        throw RunnerError.processFailed(code: result.exitCode, output: result.output)
                    }
                    continuation.resume(returning: result.output)
                } catch {
                    continuation.resume(throwing: error)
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
                let bufferLock = NSLock()

                func extractLines(appending data: Data = Data(), isFinal: Bool = false) -> [String] {
                    bufferLock.lock()
                    defer { bufferLock.unlock() }

                    if !data.isEmpty {
                        buffer.append(data)
                    }

                    var lines: [String] = []
                    while let range = buffer.range(of: Data([0x0A])) {
                        let lineData = buffer.subdata(in: buffer.startIndex..<range.lowerBound)
                        buffer.removeSubrange(buffer.startIndex...range.lowerBound)
                        if let line = String(data: lineData, encoding: .utf8) {
                            lines.append(line)
                        }
                    }

                    if isFinal, !buffer.isEmpty {
                        if let line = String(data: buffer, encoding: .utf8) {
                            lines.append(line)
                        }
                        buffer.removeAll(keepingCapacity: false)
                    }

                    return lines
                }

                func emitLines(_ lines: [String]) {
                    for line in lines {
                        onLine(line)
                    }
                }

                handle.readabilityHandler = { fileHandle in
                    let data = fileHandle.availableData
                    guard !data.isEmpty else { return }
                    emitLines(extractLines(appending: data))
                }

                self.setProcess(process, for: command)

                do {
                    try process.run()
                    process.waitUntilExit()
                    handle.readabilityHandler = nil
                    let remainingData = handle.readDataToEndOfFile()
                    emitLines(extractLines(appending: remainingData, isFinal: true))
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
        candidateExecutableDirectories()
            .map { URL(fileURLWithPath: $0).appendingPathComponent(name).path }
            .first(where: { fileManager.isExecutableFile(atPath: $0) })
    }

    private func mergedEnvironment() -> [String: String] {
        var merged = environment
        let preferredPath = candidateExecutableDirectories().joined(separator: ":")
        if let currentPath = merged["PATH"], !currentPath.isEmpty {
            merged["PATH"] = "\(preferredPath):\(currentPath)"
        } else {
            merged["PATH"] = preferredPath
        }
        return merged
    }

    private func candidateExecutableDirectories() -> [String] {
        let home = fileManager.homeDirectoryForCurrentUser.path
        var directories = [
            "/opt/homebrew/bin",
            "/usr/local/bin",
            "\(home)/.volta/bin",
            "\(home)/.asdf/shims",
            "\(home)/Library/pnpm",
            "/usr/bin",
        ]

        for root in [
            "\(home)/.nvm/versions/node",
            "\(home)/.fnm/node-versions",
            "\(home)/.local/share/fnm/node-versions",
        ] {
            directories.append(contentsOf: nodeVersionDirectories(under: root))
        }

        var seen = Set<String>()
        return directories.filter { directory in
            guard !seen.contains(directory) else { return false }
            seen.insert(directory)
            var isDirectory: ObjCBool = false
            return fileManager.fileExists(atPath: directory, isDirectory: &isDirectory) && isDirectory.boolValue
        }
    }

    private func nodeVersionDirectories(under root: String) -> [String] {
        guard let versions = try? fileManager.contentsOfDirectory(atPath: root) else { return [] }
        return versions
            .sorted(by: isNodeVersionNewer)
            .flatMap { version -> [String] in
                [
                    "\(root)/\(version)/bin",
                    "\(root)/\(version)/installation/bin",
                ]
            }
    }

    private func isNodeVersionNewer(_ lhs: String, than rhs: String) -> Bool {
        let left = nodeVersionComponents(lhs)
        let right = nodeVersionComponents(rhs)
        for index in 0..<max(left.count, right.count) {
            let leftValue = index < left.count ? left[index] : 0
            let rightValue = index < right.count ? right[index] : 0
            if leftValue != rightValue {
                return leftValue > rightValue
            }
        }
        return lhs > rhs
    }

    private func nodeVersionComponents(_ value: String) -> [Int] {
        value
            .trimmingCharacters(in: CharacterSet(charactersIn: "v"))
            .split(separator: ".")
            .map { Int($0) ?? 0 }
    }

    private func runProcessAndCaptureOutput(_ process: Process, pipe: Pipe) throws -> (exitCode: Int32, output: String) {
        let outputLock = NSLock()
        var outputData = Data()
        let handle = pipe.fileHandleForReading

        func append(_ data: Data) {
            guard !data.isEmpty else { return }
            outputLock.lock()
            outputData.append(data)
            outputLock.unlock()
        }

        handle.readabilityHandler = { fileHandle in
            append(fileHandle.availableData)
        }

        do {
            try process.run()
            process.waitUntilExit()
        } catch {
            handle.readabilityHandler = nil
            throw RunnerError.processLaunchFailed(error.localizedDescription)
        }

        handle.readabilityHandler = nil
        append(handle.readDataToEndOfFile())

        outputLock.lock()
        let data = outputData
        outputLock.unlock()

        let output = String(data: data, encoding: .utf8)?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return (process.terminationStatus, output)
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
