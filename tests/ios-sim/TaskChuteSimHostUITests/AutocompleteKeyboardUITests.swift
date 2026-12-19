import XCTest

final class AutocompleteKeyboardUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = true
    }

    private struct RectMetric {
        let top: CGFloat
        let bottom: CGFloat
        let left: CGFloat
        let right: CGFloat
        let width: CGFloat
        let height: CGFloat

        init?(_ dict: [String: Any]?) {
            guard let d = dict,
                  let top = d["top"] as? Double,
                  let bottom = d["bottom"] as? Double,
                  let left = d["left"] as? Double,
                  let right = d["right"] as? Double,
                  let width = d["width"] as? Double,
                  let height = d["height"] as? Double else {
                return nil
            }
            self.top = CGFloat(top)
            self.bottom = CGFloat(bottom)
            self.left = CGFloat(left)
            self.right = CGFloat(right)
            self.width = CGFloat(width)
            self.height = CGFloat(height)
        }
    }

    private func readMetrics(_ app: XCUIApplication) -> [String: Any] {
        let node = app.otherElements["tc-telemetry"]
        guard node.exists, let raw = node.value as? String,
              let data = raw.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return [:]
        }
        return obj
    }

    private func waitForCondition(
        _ app: XCUIApplication,
        timeout: TimeInterval = 10,
        predicate: ([String: Any]) -> Bool
    ) -> [String: Any] {
        let deadline = Date().addingTimeInterval(timeout)
        var latest: [String: Any] = [:]
        while Date() < deadline {
            latest = readMetrics(app)
            if predicate(latest) {
                return latest
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.15))
        }
        return latest
    }

    private func attachScreenshot(named name: String) {
        let shot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func logMetrics(tag: String, metrics: [String: Any], kbFrame: CGRect, appFrame: CGRect) {
        var payload = metrics
        payload["xcuiKeyboardFrame"] = [
            "x": kbFrame.origin.x,
            "y": kbFrame.origin.y,
            "width": kbFrame.size.width,
            "height": kbFrame.size.height,
        ]
        payload["xcuiAppFrame"] = [
            "x": appFrame.origin.x,
            "y": appFrame.origin.y,
            "width": appFrame.size.width,
            "height": appFrame.size.height,
        ]
        if let data = try? JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys]),
           let json = String(data: data, encoding: .utf8) {
            print("TC_IOS_METRIC [\(tag)] \(json)")
        }
    }

    private func runScenario(
        name: String,
        harnessMode: String,
        layoutClass: String,
        orientation: UIDeviceOrientation,
        extraCandidateBarHeight: Int = 0
    ) throws {
        XCUIDevice.shared.orientation = orientation
        RunLoop.current.run(until: Date().addingTimeInterval(0.6))

        let app = XCUIApplication()
        app.launchEnvironment["HARNESS_MODE"] = harnessMode
        app.launchEnvironment["LAYOUT_CLASS"] = layoutClass
        app.launchEnvironment["EXTRA_CANDIDATE_BAR_HEIGHT"] = String(extraCandidateBarHeight)
        app.launch()

        let readyMetrics = waitForCondition(app, timeout: 15) { m in
            (m["ready"] as? Bool) == true && RectMetric(m["inputRect"] as? [String: Any]) != nil
        }
        guard let inputRect = RectMetric(readyMetrics["inputRect"] as? [String: Any]) else {
            XCTFail("[\(name)] Web harness did not become ready: \(readyMetrics)")
            return
        }

        // Tap the real <input> inside WKWebView using its measured screen coordinates.
        let origin = app.coordinate(withNormalizedOffset: .zero)
        let inputPoint = origin.withOffset(
            CGVector(dx: inputRect.left + inputRect.width / 2, dy: inputRect.top + inputRect.height / 2)
        )
        inputPoint.tap()

        // Verify the REAL iOS software keyboard appears (not hardware keyboard / not mocked).
        let keyboard = app.keyboards.firstMatch
        let kbAppeared = keyboard.waitForExistence(timeout: 10)
        XCTAssertTrue(kbAppeared, "[\(name)] Real iOS software keyboard must appear")
        if !kbAppeared {
            attachScreenshot(named: "\(name)-no-keyboard")
            return
        }

        // Dismiss first-time iOS Simulator Slide-to-Type onboarding banner if shown
        // so the real software keyboard keys are visible and interactive.
        let continueButton = app.buttons["Continue"]
        if continueButton.waitForExistence(timeout: 1.5) {
            continueButton.tap()
            RunLoop.current.run(until: Date().addingTimeInterval(0.4))
        }

        // Wait briefly for keyboard slide-up animation to settle.
        RunLoop.current.run(until: Date().addingTimeInterval(0.7))
        let kbFrame = keyboard.frame
        XCTAssertGreaterThan(kbFrame.height, 140, "[\(name)] Keyboard height must reflect a real iOS keyboard: \(kbFrame)")

        // Type via the real iOS software keyboard. On a cold-booted iPad simulator,
        // the first typing burst can occasionally be absorbed by keyboard init, so
        // retry typing once if the input is still empty.
        app.typeText("Task")
        var openMetrics = waitForCondition(app, timeout: 4) { m in
            (m["itemCount"] as? Int) == 15 && (m["isVisible"] as? Bool) == true
        }
        if ((openMetrics["inputValue"] as? String) ?? "").isEmpty {
            inputPoint.tap()
            RunLoop.current.run(until: Date().addingTimeInterval(0.4))
            app.typeText("Task")
            openMetrics = waitForCondition(app, timeout: 10) { m in
                (m["itemCount"] as? Int) == 15 && (m["isVisible"] as? Bool) == true
            }
        }
        RunLoop.current.run(until: Date().addingTimeInterval(0.4))
        let settledOpen = readMetrics(app)
        let latestKbFrame = keyboard.frame
        let nativeOpen = settledOpen["native"] as? [String: Any]
        let nativeOpenKbTopY = (nativeOpen?["effectiveKeyboardTopY"] as? Double).map { CGFloat($0) }
            ?? (latestKbFrame.origin.y - CGFloat(extraCandidateBarHeight))
        let effectiveKbTopY = min(nativeOpenKbTopY, latestKbFrame.origin.y - CGFloat(extraCandidateBarHeight))

        logMetrics(tag: "\(name):open", metrics: settledOpen, kbFrame: latestKbFrame, appFrame: app.frame)
        attachScreenshot(named: "\(name)-1-open")

        XCTAssertEqual(settledOpen["itemCount"] as? Int, 15, "[\(name)] Expected 15 suggestions")
        guard let listRect = RectMetric(settledOpen["listRect"] as? [String: Any]) else {
            XCTFail("[\(name)] Suggestion list not rendered: \(settledOpen)")
            return
        }

        // Swipe up inside the VISIBLE portion of the suggestion list (strictly above the keyboard)
        // using real iOS touch gestures until we reach the bottom of the list.
        let visibleListTop = max(listRect.top + 8, 20)
        let visibleListBottom = min(listRect.bottom - 8, effectiveKbTopY - 12)
        let swipeX = listRect.left + listRect.width / 2

        if visibleListBottom > visibleListTop + 20 {
            var prevScrollTop: Double = -1
            for _ in 0..<12 {
                let startCoord = origin.withOffset(CGVector(dx: swipeX, dy: visibleListBottom))
                let endCoord = origin.withOffset(CGVector(dx: swipeX, dy: visibleListTop))
                startCoord.press(forDuration: 0.04, thenDragTo: endCoord)
                RunLoop.current.run(until: Date().addingTimeInterval(0.35))
                let cur = readMetrics(app)
                let curScrollTop = (cur["listScrollTop"] as? Double) ?? 0
                let scrollHeight = (cur["listScrollHeight"] as? Double) ?? 0
                let clientHeight = (cur["listClientHeight"] as? Double) ?? 0
                if scrollHeight > 0 && curScrollTop + clientHeight >= scrollHeight - 2 {
                    break
                }
                if abs(curScrollTop - prevScrollTop) < 1 && prevScrollTop >= 0 {
                    break
                }
                prevScrollTop = curScrollTop
            }
        }

        RunLoop.current.run(until: Date().addingTimeInterval(0.4))
        let scrolledMetrics = readMetrics(app)
        let scrolledKbFrame = keyboard.frame
        let nativeScrolled = scrolledMetrics["native"] as? [String: Any]
        let nativeScrolledKbTopY = (nativeScrolled?["effectiveKeyboardTopY"] as? Double).map { CGFloat($0) }
            ?? (scrolledKbFrame.origin.y - CGFloat(extraCandidateBarHeight))
        let scrolledKbTopY = min(nativeScrolledKbTopY, scrolledKbFrame.origin.y - CGFloat(extraCandidateBarHeight))
        logMetrics(tag: "\(name):scrolled", metrics: scrolledMetrics, kbFrame: scrolledKbFrame, appFrame: app.frame)
        attachScreenshot(named: "\(name)-2-scrolled")

        guard let scrolledListRect = RectMetric(scrolledMetrics["listRect"] as? [String: Any]),
              let lastItemRect = RectMetric(scrolledMetrics["lastItemRect"] as? [String: Any]) else {
            XCTFail("[\(name)] Suggestion list disappeared during scroll: \(scrolledMetrics)")
            return
        }
        let expectedTaskName = (scrolledMetrics["lastItemText"] as? String) ?? "Task 06 検証"

        // Core geometric assertions against the REAL iOS keyboard top edge:
        XCTAssertLessThanOrEqual(
            scrolledListRect.bottom,
            scrolledKbTopY + 2.0,
            "[\(name)] Suggestion list bottom (\(scrolledListRect.bottom)) extends behind real iOS keyboard top (\(scrolledKbTopY))"
        )
        XCTAssertLessThanOrEqual(
            lastItemRect.bottom,
            scrolledKbTopY + 2.0,
            "[\(name)] 15th suggestion '\(expectedTaskName)' bottom (\(lastItemRect.bottom)) is hidden behind real iOS keyboard top (\(scrolledKbTopY))"
        )
        XCTAssertGreaterThanOrEqual(
            lastItemRect.top,
            scrolledListRect.top - 2.0,
            "[\(name)] 15th suggestion top (\(lastItemRect.top)) is clipped above list top (\(scrolledListRect.top))"
        )

        // Tap the 15th suggestion at its real screen coordinates.
        // If it is behind the keyboard, iOS delivers the tap to the keyboard instead of the list!
        let tapX = lastItemRect.left + lastItemRect.width / 2
        let tapY = lastItemRect.top + lastItemRect.height / 2
        origin.withOffset(CGVector(dx: tapX, dy: tapY)).tap()

        let afterTap = waitForCondition(app, timeout: 6) { m in
            (m["inputValue"] as? String) == expectedTaskName && (m["isVisible"] as? Bool) == false
        }
        logMetrics(tag: "\(name):selected", metrics: afterTap, kbFrame: keyboard.frame, appFrame: app.frame)
        attachScreenshot(named: "\(name)-3-selected")

        XCTAssertEqual(
            afterTap["inputValue"] as? String,
            expectedTaskName,
            "[\(name)] Tapping the 15th suggestion should populate input with '\(expectedTaskName)', got '\(afterTap["inputValue"] ?? "")'"
        )
        XCTAssertEqual(
            afterTap["isVisible"] as? Bool,
            false,
            "[\(name)] Suggestion list should close after selecting an item"
        )
    }

    func testPhonePortrait_CapacitorNone() throws {
        try XCTSkipIf(UIDevice.current.userInterfaceIdiom != .phone, "Phone-only scenario")
        try runScenario(
            name: "phone-portrait-capacitor-none",
            harnessMode: "capacitor_none",
            layoutClass: "phone",
            orientation: .portrait,
            extraCandidateBarHeight: 44
        )
    }

    func testPhonePortrait_WkWebViewDefault() throws {
        try XCTSkipIf(UIDevice.current.userInterfaceIdiom != .phone, "Phone-only scenario")
        try runScenario(
            name: "phone-portrait-wkwebview-default",
            harnessMode: "wkwebview_default",
            layoutClass: "phone",
            orientation: .portrait,
            extraCandidateBarHeight: 0
        )
    }

    func testTabletPortrait_CapacitorNone() throws {
        try XCTSkipIf(UIDevice.current.userInterfaceIdiom != .pad, "Tablet-only scenario")
        try runScenario(
            name: "tablet-portrait-capacitor-none",
            harnessMode: "capacitor_none",
            layoutClass: "tablet",
            orientation: .portrait,
            extraCandidateBarHeight: 44
        )
    }

    func testTabletLandscape_CapacitorNone() throws {
        try XCTSkipIf(UIDevice.current.userInterfaceIdiom != .pad, "Tablet-only scenario")
        try runScenario(
            name: "tablet-landscape-capacitor-none",
            harnessMode: "capacitor_none",
            layoutClass: "tablet",
            orientation: .landscapeLeft,
            extraCandidateBarHeight: 44
        )
    }

    func testTabletLandscape_WkWebViewDefault() throws {
        try XCTSkipIf(UIDevice.current.userInterfaceIdiom != .pad, "Tablet-only scenario")
        try runScenario(
            name: "tablet-landscape-wkwebview-default",
            harnessMode: "wkwebview_default",
            layoutClass: "tablet",
            orientation: .landscapeLeft,
            extraCandidateBarHeight: 0
        )
    }
}
