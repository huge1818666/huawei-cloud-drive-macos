import SwiftUI

struct SettingsView: View {
    @EnvironmentObject var sync: SyncManager
    @Environment(\.openWindow) private var openWindow

    @State private var syncOnLaunch = false
    @State private var watchOnLaunch = true
    @State private var safeMode = true
    @State private var syncRoots: [SyncRootConfiguration] = [.default]
    @State private var versionText = ""
    @State private var saveErrorMessage: String?

    var body: some View {
        Form {
            Section("同步设置") {
                Toggle("登录时自动打开华为云盘", isOn: launchAtLoginBinding)
                Toggle("启动时自动同步一次", isOn: $syncOnLaunch)
                Toggle("启动时自动开始监听", isOn: $watchOnLaunch)
                Toggle("安全模式：不删除云端文件", isOn: $safeMode)
            }

            Section("同步目录") {
                ForEach(syncRoots.indices, id: \.self) { index in
                    VStack(alignment: .leading, spacing: 8) {
                        HStack {
                            Text("本地目录")
                            Spacer()
                            Text(syncRoots[index].localDir)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                                .truncationMode(.middle)
                            Button {
                                chooseLocalDir(for: index)
                            } label: {
                                Image(systemName: "folder")
                            }
                            .controlSize(.small)
                            .help("选择本地目录")
                        }

                        HStack {
                            Text("云盘目录")
                            Spacer()
                            TextField("Desktop", text: remoteFolderBinding(for: index))
                                .textFieldStyle(.roundedBorder)
                                .frame(width: 180)
                            Button {
                                removeRoot(at: index)
                            } label: {
                                Image(systemName: "minus.circle")
                            }
                            .controlSize(.small)
                            .disabled(syncRoots.count == 1)
                            .help("删除此同步目录")
                        }
                    }
                }

                HStack {
                    Button {
                        addRoot()
                    } label: {
                        Label("添加目录", systemImage: "plus.circle")
                    }
                    .controlSize(.small)

                    Spacer()
                    Button {
                        saveConfig()
                    } label: {
                        Label("保存", systemImage: "checkmark.circle")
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
                        beginAuthorization()
                    }
                } else {
                    Text("未授权")
                        .foregroundStyle(.secondary)
                    Button("授权登录") {
                        beginAuthorization()
                    }
                }
            }

            Section("关于") {
                LabeledContent("同步目录", value: "\(syncRoots.count) 个")
                LabeledContent("安全模式", value: safeMode ? "开启" : "关闭")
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
        .frame(width: 540, height: 520)
        .onAppear { loadConfig() }
    }

    private func beginAuthorization() {
        openWindow(id: "main")
        NSApp.activate(ignoringOtherApps: true)
        sync.beginAuthorization()
    }

    private func chooseLocalDir(for index: Int) {
        guard syncRoots.indices.contains(index) else { return }
        let panel = NSOpenPanel()
        panel.title = "选择本地同步目录"
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = false
        if let current = expandTilde(syncRoots[index].localDir) {
            panel.directoryURL = URL(fileURLWithPath: current)
        }
        if panel.runModal() == .OK, let url = panel.url {
            let localDir = collapseTilde(url.path)
            syncRoots[index].localDir = localDir
            if syncRoots[index].remoteFolder.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                syncRoots[index].remoteFolder = defaultRemoteFolder(for: localDir)
            }
        }
    }

    private func loadConfig() {
        sync.refreshLaunchAtLoginStatus()
        let snapshot = sync.settingsSnapshot()
        syncRoots = snapshot.configuration.syncRoots.isEmpty ? [.default] : snapshot.configuration.syncRoots
        safeMode = snapshot.configuration.safeMode
        syncOnLaunch = snapshot.syncOnLaunch
        watchOnLaunch = snapshot.watchOnLaunch
        versionText = snapshot.versionText
        saveErrorMessage = nil
    }

    private func saveConfig() {
        do {
            try sync.saveSettings(
                syncRoots: syncRoots,
                safeMode: safeMode,
                syncOnLaunch: syncOnLaunch,
                watchOnLaunch: watchOnLaunch
            )
            saveErrorMessage = nil
        } catch {
            saveErrorMessage = error.localizedDescription
        }
    }

    private var launchAtLoginBinding: Binding<Bool> {
        Binding(
            get: { sync.launchAtLogin },
            set: { enabled in
                do {
                    try sync.setLaunchAtLogin(enabled)
                    saveErrorMessage = nil
                } catch {
                    sync.refreshLaunchAtLoginStatus()
                    saveErrorMessage = "开机自启动设置失败：\(error.localizedDescription)"
                }
            }
        )
    }

    private func addRoot() {
        let panel = NSOpenPanel()
        panel.title = "添加本地同步目录"
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = true
        if panel.runModal() == .OK {
            let newRoots = panel.urls.map { url in
                let localDir = collapseTilde(url.path)
                return SyncRootConfiguration(localDir: localDir, remoteFolder: defaultRemoteFolder(for: localDir))
            }
            syncRoots.append(contentsOf: newRoots)
        }
    }

    private func removeRoot(at index: Int) {
        guard syncRoots.count > 1, syncRoots.indices.contains(index) else { return }
        syncRoots.remove(at: index)
    }

    private func remoteFolderBinding(for index: Int) -> Binding<String> {
        Binding(
            get: {
                guard syncRoots.indices.contains(index) else { return "" }
                return syncRoots[index].remoteFolder
            },
            set: { value in
                guard syncRoots.indices.contains(index) else { return }
                syncRoots[index].remoteFolder = value
            }
        )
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

    private func defaultRemoteFolder(for localDir: String) -> String {
        let expanded = expandTilde(localDir) ?? localDir
        let name = URL(fileURLWithPath: expanded).lastPathComponent
        return name.isEmpty ? "HuaweiDrive" : name
    }
}
