import UIKit
import WebKit

/// Its value is made when a test reads it.
private final class PageLogView: UIView {
    var read: () -> String = { "{}" }
    override var accessibilityValue: String? {
        get { read() }
        set {}
    }
}

final class ViewController: UIViewController, WKScriptMessageHandler {
    private var webView: WKWebView!
    private let telemetryView = UIView()
    private let pageLogView = PageLogView()
    private lazy var pageLog = PageLog { [weak self] in self?.setLayout() }
    private let candidateOverlayBar = UIView()
    private var candidateOverlayBottomConstraint: NSLayoutConstraint?
    private var candidateOverlayHeightConstraint: NSLayoutConstraint?

    private var harnessMode: String {
        ProcessInfo.processInfo.environment["HARNESS_MODE"] ?? "capacitor_none"
    }

    private var layoutClass: String {
        ProcessInfo.processInfo.environment["LAYOUT_CLASS"] ?? "phone"
    }

    private var extraCandidateBarHeight: CGFloat {
        guard let raw = ProcessInfo.processInfo.environment["EXTRA_CANDIDATE_BAR_HEIGHT"],
              let val = Double(raw), val > 0 else {
            return 0
        }
        return CGFloat(val)
    }

    private var lastJsMetrics: [String: Any] = [:]
    private var lastKeyboardFrameInWindow: CGRect = .zero
    private var lastKeyboardOverlap: CGFloat = 0

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 0.118, green: 0.133, blue: 0.157, alpha: 1.0)

        let config = WKWebViewConfiguration()
        config.userContentController.add(self, name: "tcMetrics")
        config.userContentController.add(pageLog, name: PageLog.messageName)

        webView = WKWebView(frame: view.bounds, configuration: config)
        webView.translatesAutoresizingMaskIntoConstraints = false
        pageLog.watch(webView)
        webView.isOpaque = false
        webView.backgroundColor = view.backgroundColor

        if harnessMode == "capacitor_none" {
            // Mirrors Obsidian Mobile (Capacitor KeyboardResize.None):
            // WKWebView fills the screen and does not natively resize/pan its scrollView;
            // the native bridge communicates keyboard height via --keyboard-height CSS variable.
            webView.scrollView.contentInsetAdjustmentBehavior = .never
            webView.scrollView.isScrollEnabled = false
            webView.scrollView.bounces = false
        }

        view.addSubview(webView)
        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: view.topAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])

        // Optional physical native candidate-bar obstruction (simulates Japanese IME candidate bar
        // extending above the standard keyboard frame, physically intercepting touches).
        candidateOverlayBar.translatesAutoresizingMaskIntoConstraints = false
        candidateOverlayBar.backgroundColor = UIColor(white: 0.16, alpha: 0.96)
        candidateOverlayBar.isHidden = true
        candidateOverlayBar.isUserInteractionEnabled = true
        let barLabel = UILabel()
        barLabel.translatesAutoresizingMaskIntoConstraints = false
        barLabel.text = "変換候補バー (IME Candidate Bar)"
        barLabel.font = .systemFont(ofSize: 13, weight: .medium)
        barLabel.textColor = UIColor(white: 0.85, alpha: 1.0)
        candidateOverlayBar.addSubview(barLabel)
        NSLayoutConstraint.activate([
            barLabel.centerXAnchor.constraint(equalTo: candidateOverlayBar.centerXAnchor),
            barLabel.centerYAnchor.constraint(equalTo: candidateOverlayBar.centerYAnchor),
        ])
        view.addSubview(candidateOverlayBar)
        let bottomC = candidateOverlayBar.bottomAnchor.constraint(equalTo: view.bottomAnchor, constant: 0)
        let heightC = candidateOverlayBar.heightAnchor.constraint(equalToConstant: 0)
        candidateOverlayBottomConstraint = bottomC
        candidateOverlayHeightConstraint = heightC
        NSLayoutConstraint.activate([
            candidateOverlayBar.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            candidateOverlayBar.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            bottomC,
            heightC,
        ])

        // Non-interactive 1x1 accessibility node so XCUITest can read live JSON telemetry directly.
        telemetryView.frame = CGRect(x: 0, y: 0, width: 1, height: 1)
        telemetryView.isUserInteractionEnabled = false
        telemetryView.isAccessibilityElement = true
        telemetryView.accessibilityIdentifier = "tc-telemetry"
        telemetryView.accessibilityValue = "{}"
        view.addSubview(telemetryView)

        pageLogView.frame = telemetryView.frame
        pageLogView.isUserInteractionEnabled = false
        pageLogView.isAccessibilityElement = true
        pageLogView.accessibilityIdentifier = "tc-page-log"
        pageLogView.read = { [weak self] in self?.pageLog.json() ?? "{}" }
        view.addSubview(pageLogView)

        registerKeyboardNotifications()
        loadHarness()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        publishTelemetry()
    }

    private func loadHarness() {
        guard let indexURL = Bundle.main.url(
            forResource: "index",
            withExtension: "html",
            subdirectory: "WebAssets"
        ) else {
            fatalError("Missing WebAssets/index.html in app bundle")
        }
        pageLog.add("page asked for")
        webView.loadFileURL(indexURL, allowingReadAccessTo: indexURL.deletingLastPathComponent())
    }

    private func setLayout() {
        let escapedLayout = layoutClass == "tablet" ? "tablet" : "phone"
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [weak self] in
            self?.view.layoutIfNeeded()
            self?.webView.evaluateJavaScript("window.__tcSimSetLayout('\(escapedLayout)');") { _, error in
                self?.pageLog.add(error == nil ? "layout set" : "layout not set", error)
            }
        }
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        if message.name == "tcMetrics", let dict = message.body as? [String: Any] {
            lastJsMetrics = dict
            pageLog.received(dict)
            publishTelemetry()
        }
    }

    private func registerKeyboardNotifications() {
        let center = NotificationCenter.default
        center.addObserver(
            self,
            selector: #selector(handleKeyboardNotification(_:)),
            name: UIResponder.keyboardWillShowNotification,
            object: nil
        )
        center.addObserver(
            self,
            selector: #selector(handleKeyboardNotification(_:)),
            name: UIResponder.keyboardDidShowNotification,
            object: nil
        )
        center.addObserver(
            self,
            selector: #selector(handleKeyboardNotification(_:)),
            name: UIResponder.keyboardWillChangeFrameNotification,
            object: nil
        )
        center.addObserver(
            self,
            selector: #selector(handleKeyboardHide(_:)),
            name: UIResponder.keyboardWillHideNotification,
            object: nil
        )
    }

    @objc private func handleKeyboardNotification(_ notification: Notification) {
        guard let endValue = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue else {
            return
        }
        let kbScreenFrame = endValue.cgRectValue
        let kbInView = view.convert(kbScreenFrame, from: nil)
        let overlap = max(0, view.bounds.maxY - kbInView.minY)
        lastKeyboardFrameInWindow = kbInView
        lastKeyboardOverlap = overlap

        let extra = overlap > 0 ? extraCandidateBarHeight : 0
        if extra > 0 {
            candidateOverlayBottomConstraint?.constant = -overlap
            candidateOverlayHeightConstraint?.constant = extra
            candidateOverlayBar.isHidden = false
            view.layoutIfNeeded()
        } else {
            candidateOverlayBar.isHidden = true
            candidateOverlayHeightConstraint?.constant = 0
        }

        if harnessMode == "capacitor_none" {
            let totalKbHeight = overlap + extra
            webView.evaluateJavaScript(
                "window.__tcSimSetKeyboardHeight(\(Int(totalKbHeight.rounded())));",
                completionHandler: nil
            )
        }
        publishTelemetry()
    }

    @objc private func handleKeyboardHide(_ notification: Notification) {
        lastKeyboardFrameInWindow = .zero
        lastKeyboardOverlap = 0
        candidateOverlayBar.isHidden = true
        candidateOverlayHeightConstraint?.constant = 0
        if harnessMode == "capacitor_none" {
            webView.evaluateJavaScript("window.__tcSimSetKeyboardHeight(0);", completionHandler: nil)
        }
        publishTelemetry()
    }

    private func r2(_ value: CGFloat) -> Double {
        Double((value * 100).rounded() / 100)
    }

    private func publishTelemetry() {
        var combined = lastJsMetrics
        let wf = webView.convert(webView.bounds, to: nil)
        let extra = lastKeyboardOverlap > 0 ? extraCandidateBarHeight : 0
        var native: [String: Any] = [:]
        native["harnessMode"] = harnessMode
        native["layoutClass"] = layoutClass
        native["viewWidth"] = r2(view.bounds.width)
        native["viewHeight"] = r2(view.bounds.height)
        native["webViewOriginX"] = r2(wf.origin.x)
        native["webViewOriginY"] = r2(wf.origin.y)
        native["scrollViewOffsetY"] = r2(webView.scrollView.contentOffset.y)
        native["scrollViewInsetBottom"] = r2(webView.scrollView.contentInset.bottom)
        native["scrollViewAdjustedInsetBottom"] = r2(webView.scrollView.adjustedContentInset.bottom)
        native["safeAreaTop"] = r2(view.safeAreaInsets.top)
        native["safeAreaBottom"] = r2(view.safeAreaInsets.bottom)
        native["keyboardMinY"] = r2(lastKeyboardFrameInWindow.minY)
        native["keyboardOverlap"] = r2(lastKeyboardOverlap)
        native["extraCandidateBarHeight"] = r2(extra)
        native["effectiveKeyboardTopY"] = r2(view.bounds.height - lastKeyboardOverlap - extra)
        combined["native"] = native
        if let data = try? JSONSerialization.data(withJSONObject: combined, options: [.sortedKeys]),
           let json = String(data: data, encoding: .utf8),
           telemetryView.accessibilityValue != json {
            telemetryView.accessibilityValue = json
        }
    }
}
