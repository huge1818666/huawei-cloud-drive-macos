import SwiftUI
import WebKit

struct AuthView: View {
    @EnvironmentObject var sync: SyncManager
    @Environment(\.dismiss) private var dismiss

    @State private var authorizeURL: URL?
    @State private var message = "正在打开授权页面..."
    @State private var isExchanging = false
    @State private var errorMessage: String?

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text("华为账号授权")
                        .font(.headline)
                    Text(statusText)
                        .font(.caption)
                        .foregroundStyle(errorMessage == nil ? Color.secondary : Color.red)
                        .lineLimit(2)
                }

                Spacer()

                if isExchanging || authorizeURL == nil {
                    ProgressView()
                        .controlSize(.small)
                }

                Button("关闭") {
                    dismiss()
                }
                .keyboardShortcut(.cancelAction)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .background(.ultraThinMaterial)

            Divider()

            if let authorizeURL {
                AuthBrowserView(
                    url: authorizeURL,
                    onCode: { code in
                        handleAuthorizationCode(code)
                    },
                    onError: { error in
                        errorMessage = error
                    }
                )
            } else {
                VStack(spacing: 10) {
                    Spacer()
                    if let errorMessage {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .font(.title)
                            .foregroundStyle(.orange)
                        Text(errorMessage)
                            .font(.callout)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                    } else {
                        ProgressView()
                    }
                    Spacer()
                }
                .padding(24)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .frame(width: 760, height: 640)
        .task {
            await loadAuthorizeURL()
        }
    }

    private var statusText: String {
        if let errorMessage { return errorMessage }
        return message
    }

    private func loadAuthorizeURL() async {
        do {
            authorizeURL = try await sync.authorizationURL()
            message = "请在页面中完成登录授权"
            errorMessage = nil
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func handleAuthorizationCode(_ code: String) {
        guard !isExchanging else { return }
        isExchanging = true
        message = "正在完成授权..."
        errorMessage = nil

        Task {
            do {
                try await sync.completeAuthorization(code: code)
                message = "授权成功"
                dismiss()
            } catch {
                errorMessage = error.localizedDescription
                isExchanging = false
            }
        }
    }
}

struct AuthBrowserView: NSViewRepresentable {
    let url: URL
    let onCode: (String) -> Void
    let onError: (String) -> Void

    func makeNSView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = context.coordinator
        webView.load(URLRequest(url: url))
        return webView
    }

    func updateNSView(_ webView: WKWebView, context: Context) {
        guard webView.url == nil else { return }
        webView.load(URLRequest(url: url))
    }

    func makeCoordinator() -> Coordinator {
        Coordinator(onCode: onCode, onError: onError)
    }

    final class Coordinator: NSObject, WKNavigationDelegate {
        private let onCode: (String) -> Void
        private let onError: (String) -> Void
        private var didFinish = false

        init(onCode: @escaping (String) -> Void, onError: @escaping (String) -> Void) {
            self.onCode = onCode
            self.onError = onError
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
            guard let url = navigationAction.request.url else {
                decisionHandler(.allow)
                return
            }

            if let code = Self.authorizationCode(from: url) {
                didFinish = true
                onCode(code)
                decisionHandler(.cancel)
                return
            }

            if let message = Self.authorizationError(from: url) {
                onError(message)
            }

            decisionHandler(.allow)
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            guard !didFinish else { return }
            onError(error.localizedDescription)
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            guard !didFinish else { return }
            onError(error.localizedDescription)
        }

        private static func authorizationCode(from url: URL) -> String? {
            queryValue(named: "code", in: url)
        }

        private static func authorizationError(from url: URL) -> String? {
            guard let error = queryValue(named: "error", in: url) else { return nil }
            if let description = queryValue(named: "error_description", in: url) {
                return "\(error): \(description)"
            }
            return error
        }

        private static func queryValue(named name: String, in url: URL) -> String? {
            if let value = URLComponents(url: url, resolvingAgainstBaseURL: false)?
                .queryItems?
                .first(where: { $0.name == name })?
                .value {
                return value
            }

            guard let fragment = url.fragment,
                  let components = URLComponents(string: "callback?\(fragment)") else {
                return nil
            }
            return components.queryItems?
                .first(where: { $0.name == name })?
                .value
        }
    }
}
