import SwiftUI

struct MainView: View {
    @EnvironmentObject var sync: SyncManager
    @State private var showLog = false

    var body: some View {
        VStack(spacing: 0) {
            headerView
                .padding(.horizontal, 20)
                .padding(.vertical, 16)
                .background(.ultraThinMaterial)

            if let runtimeErrorMessage = sync.runtimeErrorMessage {
                Divider()
                runtimeErrorBanner(runtimeErrorMessage)
            }

            Divider()

            if sync.items.isEmpty {
                emptyView
            } else {
                fileListView
            }

            Divider()

            bottomBar
                .padding(.horizontal, 20)
                .padding(.vertical, 12)
                .background(.ultraThinMaterial)
        }
        .sheet(isPresented: $sync.isAuthorizationPresented) {
            AuthView()
                .environmentObject(sync)
        }
    }

    // MARK: - Header

    private var headerView: some View {
        HStack(spacing: 16) {
            ZStack {
                Circle()
                    .fill(.blue.gradient)
                    .frame(width: 44, height: 44)
                Image(systemName: "cloud.fill")
                    .font(.title2)
                    .foregroundStyle(.white)
            }

            VStack(alignment: .leading, spacing: 4) {
                if sync.isAuthorized {
                    Text(sync.userName.isEmpty ? "华为云盘" : sync.userName)
                        .font(.headline)
                    if !sync.usedSpace.isEmpty {
                        Text("\(sync.usedSpace) / \(sync.totalSpace)")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                } else {
                    Text("未授权")
                        .font(.headline)
                    Text("请先完成华为账号授权")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }

            Spacer()

            statusBadge
        }
    }

    private var statusBadge: some View {
        HStack(spacing: 6) {
            Circle()
                .fill(statusColor)
                .frame(width: 8, height: 8)
            Text(statusText)
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 5)
        .background(statusColor.opacity(0.1))
        .clipShape(Capsule())
    }

    private var statusColor: Color {
        if sync.isPreparing { return .blue }
        if sync.isSyncing { return .blue }
        if sync.isWatching { return .green }
        if sync.hasRuntimeError { return .orange }
        if !sync.isAuthorized { return .red }
        return .gray
    }

    private var statusText: String {
        if sync.isPreparing { return "初始化" }
        if sync.isSyncing { return "同步中" }
        if sync.isWatching { return "监听中" }
        if sync.hasRuntimeError { return "异常" }
        if !sync.isAuthorized { return "未授权" }
        return "就绪"
    }

    // MARK: - Empty

    private var emptyView: some View {
        VStack(spacing: 12) {
            Spacer()
            Image(systemName: "tray")
                .font(.system(size: 40))
                .foregroundStyle(.tertiary)
            Text(sync.isPreparing ? "同步引擎初始化中" : (sync.hasRuntimeError ? "同步引擎未就绪" : "暂无同步记录"))
                .foregroundStyle(sync.hasRuntimeError ? .orange : .secondary)
            if let runtimeErrorMessage = sync.runtimeErrorMessage {
                Text(runtimeErrorMessage)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 24)
            } else if sync.isAuthorized {
                Text("点击「同步」将本地文件上传到云盘")
                    .font(.caption)
                    .foregroundStyle(.tertiary)
            }
            Spacer()
        }
        .frame(maxWidth: .infinity)
    }

    // MARK: - File List

    private var fileListView: some View {
        VStack(spacing: 0) {
            // 统计栏
            HStack {
                Text("\(sync.totalFiles) 个文件")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Spacer()
                if sync.skippedFiles > 0 {
                    Button {
                        sync.showSkipped.toggle()
                    } label: {
                        Label("\(sync.skippedFiles) 跳过", systemImage: "minus.circle")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    .buttonStyle(.plain)
                    .help(sync.showSkipped ? "隐藏跳过的文件" : "显示跳过的文件")
                }
                if sync.uploadedFiles > 0 {
                    Label("\(sync.uploadedFiles) 已上传", systemImage: "checkmark.circle.fill")
                        .font(.caption)
                        .foregroundStyle(.green)
                }
                if sync.failedFiles > 0 {
                    Label("\(sync.failedFiles) 失败", systemImage: "xmark.circle.fill")
                        .font(.caption)
                        .foregroundStyle(.red)
                }
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 8)
            .background(Color(nsColor: .controlBackgroundColor))

            Divider()

            // 失败项操作栏
            if sync.failedFiles > 0 && !sync.isSyncing {
                HStack {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .foregroundStyle(.orange)
                    Text("\(sync.failedFiles) 个文件上传失败")
                        .font(.caption)
                    Spacer()
                    Button("重试全部") { sync.retryFailed() }
                        .controlSize(.small)
                    Button("忽略") { sync.dismissFailed() }
                        .controlSize(.small)
                        .foregroundStyle(.secondary)
                }
                .padding(.horizontal, 20)
                .padding(.vertical, 8)
                .background(Color.orange.opacity(0.08))

                Divider()
            }

            // 当前上传进度条
            if sync.isSyncing || sync.isWatching, !sync.currentFile.isEmpty, sync.currentProgress < 1.0 {
                VStack(spacing: 4) {
                    HStack {
                        Text(sync.currentFile)
                            .font(.caption)
                            .lineLimit(1)
                            .truncationMode(.middle)
                        Spacer()
                        if !sync.currentSpeedStr.isEmpty {
                            Text(sync.currentSpeedStr)
                                .font(.caption)
                                .monospacedDigit()
                                .foregroundStyle(.blue)
                        }
                        Text("\(Int(sync.currentProgress * 100))%")
                            .font(.caption)
                            .monospacedDigit()
                    }
                    ProgressView(value: sync.currentProgress)
                        .tint(.blue)
                }
                .padding(.horizontal, 20)
                .padding(.vertical, 8)
                .background(Color.blue.opacity(0.05))

                Divider()
            }

            let filteredItems = sync.showSkipped ? sync.items : sync.items.filter { $0.status != .skipped }
            List(filteredItems) { item in
                SyncItemRow(item: item)
                    .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 16))
            }
            .listStyle(.plain)
        }
    }

    // MARK: - Bottom Bar

    private var bottomBar: some View {
        HStack(spacing: 12) {
            Text(sync.statusMessage)
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .truncationMode(.middle)

            Spacer()

            if sync.isPreparing {
                ProgressView()
                    .controlSize(.small)
            } else if sync.hasRuntimeError {
                Button("重试初始化") { sync.retrySetup() }
                    .controlSize(.small)
            } else if !sync.isAuthorized {
                Button("授权") { sync.beginAuthorization() }
                    .controlSize(.small)
                Button { sync.checkAuth() } label: {
                    Image(systemName: "arrow.clockwise")
                }
                .controlSize(.small)
                .help("刷新授权状态")
            } else {
                if sync.isSyncing {
                    Button("停止") { sync.stopSync() }
                        .controlSize(.small)
                } else if sync.isWatching {
                    Button("停止监听") { sync.stopWatch() }
                        .controlSize(.small)
                } else {
                    Button {
                        sync.startSync()
                    } label: {
                        Label("同步", systemImage: "arrow.triangle.2.circlepath")
                    }
                    .controlSize(.small)

                    Button {
                        sync.startWatch()
                    } label: {
                        Label("监听", systemImage: "arrow.triangle.2.circlepath.circle")
                    }
                    .controlSize(.small)
                    .help("监听目录变化，自动上传")
                }

                Button {
                    showLog.toggle()
                } label: {
                    Image(systemName: "doc.text")
                }
                .controlSize(.small)
                .help("查看日志")
                .popover(isPresented: $showLog, arrowEdge: .bottom) {
                    LogView()
                        .environmentObject(sync)
                        .frame(width: 500, height: 400)
                }
            }
        }
    }

    private func runtimeErrorBanner(_ message: String) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(.orange)
            VStack(alignment: .leading, spacing: 4) {
                Text("同步引擎初始化失败")
                    .font(.caption.weight(.semibold))
                Text(message)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            Button("重试") { sync.retrySetup() }
                .controlSize(.small)
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 10)
        .background(Color.orange.opacity(0.08))
    }
}

// MARK: - SyncItemRow

struct SyncItemRow: View {
    let item: SyncItem
    @State private var showError = false

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: iconName)
                .font(.title3)
                .foregroundStyle(iconColor)
                .frame(width: 24)

            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(item.fileName)
                        .font(.system(.body, design: .default))
                        .lineLimit(1)
                    if !item.reason.isEmpty {
                        Text(item.reason)
                            .font(.caption2)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1)
                            .background(Color.blue.opacity(0.1))
                            .clipShape(Capsule())
                            .foregroundStyle(.blue)
                    }
                }

                HStack(spacing: 8) {
                    Text(item.relativePath)
                        .font(.caption2)
                        .foregroundStyle(.tertiary)
                        .lineLimit(1)
                    if !item.sizeStr.isEmpty {
                        Text(item.sizeStr)
                            .font(.caption2)
                            .foregroundStyle(.tertiary)
                    }
                }

                // 进度条（上传中时显示）
                if item.status == .uploading {
                    ProgressView(value: item.progress)
                        .tint(.blue)
                        .scaleEffect(y: 0.6)
                }
            }

            Spacer()

            statusView
        }
        .padding(.vertical, 2)
    }

    private var iconName: String {
        let ext = (item.fileName as NSString).pathExtension.lowercased()
        switch ext {
        case "pdf": return "doc.fill"
        case "xlsx", "xls", "csv": return "tablecells.fill"
        case "doc", "docx": return "doc.text.fill"
        case "pptx", "ppt": return "rectangle.fill.on.rectangle.fill"
        case "jpg", "jpeg", "png", "gif", "webp": return "photo.fill"
        case "mp4", "mov", "avi": return "film.fill"
        case "mp3", "wav", "flac": return "music.note"
        case "zip", "rar", "7z": return "doc.zipper"
        case "txt": return "doc.plaintext.fill"
        default: return "doc.fill"
        }
    }

    private var iconColor: Color {
        let ext = (item.fileName as NSString).pathExtension.lowercased()
        switch ext {
        case "pdf": return .red
        case "xlsx", "xls", "csv": return .green
        case "doc", "docx": return .blue
        case "pptx", "ppt": return .orange
        case "jpg", "jpeg", "png", "gif", "webp": return .purple
        case "mp4", "mov", "avi": return .pink
        default: return .gray
        }
    }

    @ViewBuilder
    private var statusView: some View {
        switch item.status {
        case .uploading:
            HStack(spacing: 6) {
                ProgressView()
                    .controlSize(.small)
                Text("\(Int(item.progress * 100))%")
                    .font(.caption)
                    .monospacedDigit()
                    .foregroundStyle(.blue)
            }
        case .uploaded:
            Image(systemName: "checkmark.circle.fill")
                .foregroundStyle(.green)
        case .failed:
            VStack(alignment: .trailing, spacing: 2) {
                HStack(spacing: 4) {
                    Image(systemName: "xmark.circle.fill")
                        .foregroundStyle(.red)
                    Text("失败")
                        .font(.caption2)
                        .foregroundStyle(.red)
                }
                .onTapGesture { showError = true }
                .popover(isPresented: $showError, arrowEdge: .leading) {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack {
                            Image(systemName: "exclamationmark.triangle.fill")
                                .foregroundStyle(.orange)
                            Text("上传失败")
                                .font(.headline)
                        }
                        Text("文件: \(item.fileName)")
                            .font(.caption)
                        Text("路径: \(item.relativePath)")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        if !item.sizeStr.isEmpty {
                            Text("大小: \(item.sizeStr)")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        Divider()
                        Text("原因: \(item.errorMessage.isEmpty ? "未知错误" : item.errorMessage)")
                            .font(.callout)
                            .foregroundStyle(.red)
                            .textSelection(.enabled)
                    }
                    .padding(12)
                    .frame(minWidth: 250, maxWidth: 350)
                }
                if !item.errorMessage.isEmpty {
                    Text(item.errorMessage)
                        .font(.caption2)
                        .foregroundStyle(.red)
                        .lineLimit(1)
                        .frame(maxWidth: 180, alignment: .trailing)
                }
            }
            .help("点击查看详情")
        case .pending:
            Image(systemName: "clock")
                .foregroundStyle(.secondary)
        case .skipped:
            Text(item.reason.isEmpty ? "已跳过" : item.reason)
                .font(.caption2)
                .foregroundStyle(.secondary)
        }
    }
}
