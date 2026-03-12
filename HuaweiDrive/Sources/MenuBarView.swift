import SwiftUI

struct MenuBarView: View {
    @EnvironmentObject var sync: SyncManager
    @Environment(\.openWindow) var openWindow

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if sync.isAuthorized {
                if !sync.userName.isEmpty {
                    Text(sync.userName)
                        .font(.headline)
                }
                if !sync.usedSpace.isEmpty {
                    Text("容量: \(sync.usedSpace) / \(sync.totalSpace)")
                        .font(.caption)
                }
                Divider()
            }

            // 状态
            Label(sync.statusMessage, systemImage: statusIcon)
                .font(.caption)

            if sync.isSyncing && !sync.currentFile.isEmpty {
                Text(sync.currentFile)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }

            Divider()

            if sync.isAuthorized {
                if sync.isSyncing {
                    Button("停止同步") { sync.stopSync() }
                } else if sync.isWatching {
                    Button("停止监听") { sync.stopWatch() }
                } else {
                    Button("立即同步") { sync.startSync() }
                    Button("开始监听") { sync.startWatch() }
                }
            } else {
                Button("授权登录") { sync.openAuthInTerminal() }
                Button("刷新状态") { sync.checkAuth() }
            }

            Divider()

            Button("打开主窗口") {
                openWindow(id: "main")
                NSApp.activate(ignoringOtherApps: true)
            }

            if let time = sync.lastSyncTime {
                Text("上次同步: \(time.formatted(.dateTime.hour().minute()))")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }

            Divider()

            Button("退出") {
                sync.stopWatch()
                sync.stopSync()
                NSApp.terminate(nil)
            }
        }
        .padding(4)
    }

    private var statusIcon: String {
        if sync.isSyncing { return "arrow.triangle.2.circlepath" }
        if sync.isWatching { return "eye.fill" }
        if !sync.isAuthorized { return "exclamationmark.triangle" }
        return "checkmark.circle"
    }
}
