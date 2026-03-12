import SwiftUI

struct SettingsView: View {
    @EnvironmentObject var sync: SyncManager
    @AppStorage("syncOnLaunch") var syncOnLaunch = false
    @AppStorage("watchOnLaunch") var watchOnLaunch = true

    @State private var localDir: String = ""
    @State private var remoteFolder: String = ""

    var body: some View {
        Form {
            Section("同步设置") {
                Toggle("启动时自动同步一次", isOn: $syncOnLaunch)
                Toggle("启动时自动开始监听", isOn: $watchOnLaunch)
            }

            Section("同步目录") {
                HStack {
                    Text("本地目录")
                    Spacer()
                    Text(localDir.isEmpty ? "~/Desktop" : localDir)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Button("选择…") {
                        chooseLocalDir()
                    }
                    .controlSize(.small)
                }

                HStack {
                    Text("云盘目录")
                    Spacer()
                    TextField("Desktop", text: $remoteFolder)
                        .textFieldStyle(.roundedBorder)
                        .frame(width: 160)
                }

                HStack {
                    Spacer()
                    Button("保存目录设置") {
                        saveConfig()
                    }
                    .controlSize(.small)
                }
            }

            Section("账号") {
                if sync.isAuthorized {
                    LabeledContent("用户", value: sync.userName.isEmpty ? "-" : sync.userName)
                    LabeledContent("容量", value: sync.usedSpace.isEmpty ? "-" : "\(sync.usedSpace) / \(sync.totalSpace)")
                    Button("重新授权") {
                        sync.openAuthInTerminal()
                    }
                } else {
                    Text("未授权")
                        .foregroundStyle(.secondary)
                    Button("授权登录") {
                        sync.openAuthInTerminal()
                    }
                }
            }

            Section("关于") {
                LabeledContent("本地目录", value: localDir.isEmpty ? "~/Desktop" : localDir)
                LabeledContent("云盘目录", value: remoteFolder.isEmpty ? "Desktop" : remoteFolder)
                LabeledContent("版本", value: "1.1.0")
            }
        }
        .formStyle(.grouped)
        .frame(width: 450, height: 400)
        .onAppear { loadConfig() }
    }

    private func chooseLocalDir() {
        let panel = NSOpenPanel()
        panel.title = "选择本地同步目录"
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = false
        if let current = expandTilde(localDir.isEmpty ? "~/Desktop" : localDir) {
            panel.directoryURL = URL(fileURLWithPath: current)
        }
        if panel.runModal() == .OK, let url = panel.url {
            localDir = collapseTilde(url.path)
        }
    }

    private func loadConfig() {
        let configPath = sync.scriptDir + "/config.json"
        guard let data = try? Data(contentsOf: URL(fileURLWithPath: configPath)),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: String] else { return }
        localDir = json["localDir"] ?? "~/Desktop"
        remoteFolder = json["remoteFolder"] ?? "Desktop"
    }

    private func saveConfig() {
        let configPath = sync.scriptDir + "/config.json"
        let cfg: [String: String] = [
            "localDir": localDir.isEmpty ? "~/Desktop" : localDir,
            "remoteFolder": remoteFolder.isEmpty ? "Desktop" : remoteFolder
        ]
        if let data = try? JSONSerialization.data(withJSONObject: cfg, options: [.prettyPrinted, .sortedKeys]) {
            try? data.write(to: URL(fileURLWithPath: configPath))
        }
        sync.reloadConfig()
    }

    private func expandTilde(_ p: String) -> String? {
        if p.hasPrefix("~") {
            return NSString(string: p).expandingTildeInPath
        }
        return p
    }

    private func collapseTilde(_ p: String) -> String {
        let home = NSHomeDirectory()
        if p.hasPrefix(home) {
            return "~" + p.dropFirst(home.count)
        }
        return p
    }
}
