import SwiftUI

struct LogView: View {
    @EnvironmentObject var sync: SyncManager
    @State private var filterErrors = false
    @State private var searchText = ""

    var body: some View {
        VStack(spacing: 0) {
            // 工具栏
            HStack(spacing: 12) {
                Image(systemName: "doc.text.magnifyingglass")
                    .foregroundStyle(.secondary)
                TextField("搜索日志…", text: $searchText)
                    .textFieldStyle(.roundedBorder)

                Toggle("仅错误", isOn: $filterErrors)
                    .toggleStyle(.checkbox)
                    .controlSize(.small)

                Spacer()

                Text("\(filteredLogs.count) 条")
                    .font(.caption)
                    .foregroundStyle(.secondary)

                Button("清除") { sync.clearLogs() }
                    .controlSize(.small)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .background(.ultraThinMaterial)

            Divider()

            if filteredLogs.isEmpty {
                VStack(spacing: 8) {
                    Spacer()
                    Image(systemName: "text.page")
                        .font(.system(size: 36))
                        .foregroundStyle(.tertiary)
                    Text("暂无日志")
                        .foregroundStyle(.secondary)
                    Spacer()
                }
                .frame(maxWidth: .infinity)
            } else {
                List(filteredLogs) { entry in
                    LogRow(entry: entry)
                        .listRowInsets(EdgeInsets(top: 2, leading: 12, bottom: 2, trailing: 12))
                }
                .listStyle(.plain)
            }
        }
    }

    private var filteredLogs: [LogEntry] {
        sync.logs.filter { entry in
            if filterErrors && !entry.isError { return false }
            if !searchText.isEmpty && !entry.message.localizedCaseInsensitiveContains(searchText) { return false }
            return true
        }
    }
}

struct LogRow: View {
    let entry: LogEntry

    private static let timeFmt: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "HH:mm:ss"
        return f
    }()

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            Text(Self.timeFmt.string(from: entry.time))
                .font(.system(.caption, design: .monospaced))
                .foregroundStyle(.tertiary)
                .frame(width: 55, alignment: .leading)

            Image(systemName: iconName)
                .font(.caption)
                .foregroundStyle(iconColor)
                .frame(width: 14)

            Text(entry.message)
                .font(.caption)
                .foregroundStyle(entry.isError ? .red : .primary)
                .lineLimit(2)
                .textSelection(.enabled)
        }
        .padding(.vertical, 1)
    }

    private var iconName: String {
        switch entry.type {
        case "upload_start": return "arrow.up.circle"
        case "upload_done": return "checkmark.circle.fill"
        case "upload_fail": return "xmark.circle.fill"
        case "skip": return "minus.circle"
        case "mkdir": return "folder.badge.plus"
        case "sync_start", "sync_done": return "arrow.triangle.2.circlepath"
        case "watch_start", "watch_stop": return "eye"
        case "download_start", "download_done": return "arrow.down.circle"
        default: return "info.circle"
        }
    }

    private var iconColor: Color {
        switch entry.type {
        case "upload_done", "download_done", "sync_done": return .green
        case "upload_fail": return .red
        case "upload_start", "download_start": return .blue
        case "skip": return .secondary
        case "mkdir": return .orange
        default: return .secondary
        }
    }
}
