import SwiftUI

struct SettingsView: View {
    @EnvironmentObject var sync: SyncManager

    @State private var syncOnLaunch = false
    @State private var watchOnLaunch = true
    @State private var localDir: String = ""
    @State private var remoteFolder: String = ""
    @State private var versionText = ""
    @State private var saveErrorMessage: String?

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

            if let runtimeErrorMessage = sync.runtimeErrorMessage {
                Section("运行状态") {
                    Label(runtimeErrorMessage, systemImage: "exclamationmark.triangle.fill")
                        .foregroundStyle(.orange)
                    Button("重试初始化") {
                        sync.retrySetup()
                        loadConfig()
                    }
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
                LabeledContent("版本", value: versionText.isEmpty ? sync.appVersionText : versionText)
            }

            if let saveErrorMessage {
                Section {
                    Label(saveErrorMessage, systemImage: "exclamationmark.triangle.fill")
                        .foregroundStyle(.red)
                }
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
        let snapshot = sync.settingsSnapshot()
        localDir = snapshot.configuration.localDir
        remoteFolder = snapshot.configuration.remoteFolder
        syncOnLaunch = snapshot.syncOnLaunch
        watchOnLaunch = snapshot.watchOnLaunch
        versionText = snapshot.versionText
        saveErrorMessage = nil
    }

    private func saveConfig() {
        do {
            try sync.saveSettings(
                localDir: localDir,
                remoteFolder: remoteFolder,
                syncOnLaunch: syncOnLaunch,
                watchOnLaunch: watchOnLaunch
            )
            saveErrorMessage = nil
        } catch {
            saveErrorMessage = error.localizedDescription
        }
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
