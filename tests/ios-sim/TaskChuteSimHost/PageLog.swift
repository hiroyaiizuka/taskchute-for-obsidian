import Foundation
import WebKit

/// What became of the page since it was asked for. The tests print it only after a failure.
/// Without UIKit, so that it can also be compiled and tried on a Mac.
final class PageLog: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
    static let messageName = "tcPageLog"
    private static let firstKept = 40
    private static let lastKept = 20

    private let start = Date()
    private let onFinish: () -> Void
    private weak var webView: WKWebView?
    private var events: [String] = []
    private var dropped = 0
    private var process = 0
    private var metrics: [String: Any] = [:]
    private var metricsCount = 0
    private var metricsAt = "never"

    init(onFinish: @escaping () -> Void) {
        self.onFinish = onFinish
    }

    func watch(_ webView: WKWebView) {
        self.webView = webView
        webView.navigationDelegate = self
    }

    func add(_ what: String, _ error: Error? = nil) {
        noteProcess()
        append(error.map { "\(what): \($0 as NSError)" } ?? what)
    }

    func received(_ metrics: [String: Any]) {
        self.metrics = metrics
        metricsCount += 1
        metricsAt = now()
    }

    /// As it is at this moment.
    func json() -> String {
        noteProcess()
        let state: [String: Any] = [
            "askedAt": ISO8601DateFormatter().string(from: start),
            "readAt": now(),
            "events": events,
            "eventsDropped": dropped,
            "isLoading": webView?.isLoading ?? false,
            "progress": webView?.estimatedProgress ?? -1,
            "webProcess": process,
            "lastMetricsAt": metricsAt,
            "metricsCount": metricsCount,
            "lastMetrics": metrics,
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: state, options: [.sortedKeys]) else { return "{}" }
        return String(data: data, encoding: .utf8) ?? "{}"
    }

    private func now() -> String {
        String(format: "+%.2fs", Date().timeIntervalSince(start))
    }

    private func append(_ event: String) {
        if events.count == PageLog.firstKept + PageLog.lastKept {
            events.remove(at: PageLog.firstKept)
            dropped += 1
        }
        events.append("\(now()) \(event.prefix(600))")
    }

    /// Seen by its number: WebKit loads a page whose process died once more by itself, but
    /// not when the delegate has webViewWebContentProcessDidTerminate.
    private func noteProcess() {
        guard let webView, webView.responds(to: Selector(("_webProcessIdentifier"))),
              let current = webView.value(forKey: "_webProcessIdentifier") as? Int, current != process else { return }
        append(current == 0 ? "web process \(process) is gone" : "web process is \(current), was \(process)")
        process = current
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        add("load started")
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        add("load committed")
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        add("load finished")
        onFinish()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        add("load failed before the page", error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        add("load failed", error)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        add("page: \(message.body)")
    }
}
