#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
OUT_DIR="${IOS_SIM_OUT_DIR:-$REPO_ROOT/tmp/ios-sim-out}"

mkdir -p "$OUT_DIR/screenshots" "$OUT_DIR/logs"

echo "=== 1. Building WebAssets bundle from real TaskNameAutocomplete.ts + styles.css ==="
node "$SCRIPT_DIR/build-web-harness.mjs"

echo "=== 2. Generating Xcode project ==="
node "$SCRIPT_DIR/generate-xcodeproj.mjs"

echo "=== 3. Selecting available iPhone and iPad mini simulators ==="
eval "$(python3 - <<'PY'
import json, subprocess, sys

raw = subprocess.check_output(["xcrun", "simctl", "list", "devices", "available", "-j"], text=True)
data = json.loads(raw)

ios_runtimes = sorted(
    [k for k in data["devices"].keys() if "iOS" in k],
    reverse=True,
)

def pick(preferred_prefixes):
    for rt in ios_runtimes:
        devices = [d for d in data["devices"][rt] if d.get("isAvailable")]
        for pref in preferred_prefixes:
            for d in devices:
                if d["name"].startswith(pref):
                    return d["udid"], d["name"], rt
    return "", "", ""

phone_udid, phone_name, phone_rt = pick(["iPhone 16 Pro", "iPhone 16", "iPhone 15 Pro", "iPhone 15", "iPhone"])
pad_udid, pad_name, pad_rt = pick(["iPad mini", "iPad Air", "iPad Pro", "iPad"])

print(f'PHONE_UDID="{phone_udid}"')
print(f'PHONE_NAME="{phone_name}"')
print(f'PAD_UDID="{pad_udid}"')
print(f'PAD_NAME="{pad_name}"')
PY
)"

echo "Selected iPhone: $PHONE_NAME ($PHONE_UDID)"
echo "Selected iPad:   $PAD_NAME ($PAD_UDID)"

if [[ -z "$PHONE_UDID" || -z "$PAD_UDID" ]]; then
  echo "ERROR: Could not find both iPhone and iPad simulators" >&2
  xcrun simctl list devices available
  exit 1
fi

configure_soft_keyboard() {
  local udid="$1"
  defaults write com.apple.iphonesimulator ConnectHardwareKeyboard -bool false || true
  /usr/libexec/PlistBuddy -c "Delete :DevicePreferences:$udid:ConnectHardwareKeyboard" ~/Library/Preferences/com.apple.iphonesimulator.plist 2>/dev/null || true
  /usr/libexec/PlistBuddy -c "Add :DevicePreferences:$udid:ConnectHardwareKeyboard bool false" ~/Library/Preferences/com.apple.iphonesimulator.plist 2>/dev/null || true
  xcrun simctl boot "$udid" 2>/dev/null || true
  xcrun simctl bootstatus "$udid" -b
  # Disable predictive/autocorrect first-time tutorial banners that can block initial typing
  xcrun simctl spawn "$udid" defaults write com.apple.Preferences KeyboardAutocorrection -bool false || true
  xcrun simctl spawn "$udid" defaults write com.apple.Preferences KeyboardCapsLock -bool false || true
  xcrun simctl spawn "$udid" defaults write com.apple.Preferences DidShowContinuousPathIntroduction -bool true || true
  xcrun simctl spawn "$udid" defaults write com.apple.Preferences UIKeyboardDidShowInternationalInfoIntroduction -bool true || true
}

DERIVED_DATA="$OUT_DIR/DerivedData"

echo "=== 4. Building once for generic iOS Simulator ==="
xcodebuild build-for-testing \
  -project "$SCRIPT_DIR/TaskChuteSimHost.xcodeproj" \
  -scheme TaskChuteSimHost \
  -destination "generic/platform=iOS Simulator" \
  -derivedDataPath "$DERIVED_DATA" \
  CODE_SIGN_IDENTITY="-" \
  CODE_SIGNING_REQUIRED=NO \
  2>&1 | tee "$OUT_DIR/logs/build.log"

run_device_tests() {
  local label="$1"
  local udid="$2"
  local only_testing_flags="$3"
  local result_bundle="$OUT_DIR/${label}.xcresult"
  local log_file="$OUT_DIR/logs/${label}.log"

  rm -rf "$result_bundle"
  configure_soft_keyboard "$udid"

  echo "=== Running XCUITest on $label ($udid) ==="
  set +e
  # shellcheck disable=SC2086
  xcodebuild test-without-building \
    -project "$SCRIPT_DIR/TaskChuteSimHost.xcodeproj" \
    -scheme TaskChuteSimHost \
    -destination "platform=iOS Simulator,id=$udid" \
    -derivedDataPath "$DERIVED_DATA" \
    -resultBundlePath "$result_bundle" \
    -parallel-testing-enabled NO \
    -test-timeouts-enabled YES \
    -default-test-execution-time-allowance 90 \
    -maximum-test-execution-time-allowance 120 \
    $only_testing_flags \
    2>&1 | tee "$log_file"
  local status=${PIPESTATUS[0]}
  set -e

  echo "=== Extracting screenshots and metrics for $label (exit=$status) ==="
  python3 "$SCRIPT_DIR/extract-screenshots.py" "$result_bundle" "$OUT_DIR/screenshots/$label" || true
  grep "TC_IOS_METRIC" "$log_file" > "$OUT_DIR/logs/${label}-metrics.log" || true
  cat "$OUT_DIR/logs/${label}-metrics.log" || true

  xcrun simctl shutdown "$udid" 2>/dev/null || true
  return "$status"
}

OVERALL_STATUS=0
TARGET_DEVICE="${IOS_SIM_DEVICE:-all}"

if [[ "$TARGET_DEVICE" == "all" || "$TARGET_DEVICE" == "iphone" ]]; then
  run_device_tests "iphone" "$PHONE_UDID" \
    "-only-testing:TaskChuteSimHostUITests/AutocompleteKeyboardUITests/testPhonePortrait_CapacitorNone -only-testing:TaskChuteSimHostUITests/AutocompleteKeyboardUITests/testPhonePortrait_WkWebViewDefault" \
    || OVERALL_STATUS=1
fi

if [[ "$TARGET_DEVICE" == "all" || "$TARGET_DEVICE" == "ipad-mini" ]]; then
  run_device_tests "ipad-mini" "$PAD_UDID" \
    "-only-testing:TaskChuteSimHostUITests/AutocompleteKeyboardUITests/testTabletPortrait_CapacitorNone -only-testing:TaskChuteSimHostUITests/AutocompleteKeyboardUITests/testTabletLandscape_CapacitorNone -only-testing:TaskChuteSimHostUITests/AutocompleteKeyboardUITests/testTabletLandscape_WkWebViewDefault -only-testing:TaskChuteSimHostUITests/AutocompleteKeyboardUITests/testTabletRotation_LandscapeToPortrait_CapacitorNone" \
    || OVERALL_STATUS=1
fi

echo "=== Completed iOS Simulator E2E (device=$TARGET_DEVICE, exit=$OVERALL_STATUS) ==="
exit "$OVERALL_STATUS"
