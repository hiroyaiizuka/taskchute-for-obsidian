#!/usr/bin/env bash
# Is there an iPhone Duo in this machine's simulators, and how wide is its screen held sideways?
# usage: duo-sim.sh <checkout of the plugin> <output folder>
set -euo pipefail

REPO="$1"
OUT="$2"
mkdir -p "$OUT/logs"
SUMMARY="$OUT/summary.txt"
sw_vers | tee "$SUMMARY"

DUO_XCODE=""
DUO_TYPE=""
for app in /Applications/Xcode*.app; do
  [ -d "$app" ] && [ ! -L "$app" ] || continue
  types="$(DEVELOPER_DIR="$app/Contents/Developer" xcrun simctl list devicetypes 2>/dev/null || true)"
  hit="$(grep -i 'duo' <<<"$types" || true)"
  echo "$(basename "$app"): $(grep -c 'iPhone' <<<"$types" || true) iPhone types, Duo: ${hit:-none}" | tee -a "$SUMMARY"
  if [ -n "$hit" ]; then
    DUO_XCODE="$app/Contents/Developer"
    DUO_TYPE="$(sed -nE 's/.*\((com\.apple\.CoreSimulator\.SimDeviceType\.[^)]*)\).*/\1/p' <<<"$hit" | head -1)"
  fi
done

if [ -z "$DUO_TYPE" ]; then
  echo "No iPhone Duo here: the width on the device stays unconfirmed." | tee -a "$SUMMARY"
  exit 0
fi

export DEVELOPER_DIR="$DUO_XCODE"
echo "Using $DUO_TYPE in $DEVELOPER_DIR" | tee -a "$SUMMARY"
xcodebuild -version | tee -a "$SUMMARY"
xcrun simctl list runtimes | tee -a "$SUMMARY"

# The screens as the device type itself describes them (pixels and scale).
find /Library/Developer/CoreSimulator/Profiles/DeviceTypes "$DEVELOPER_DIR/Platforms/iPhoneOS.platform" \
  -ipath '*duo*.simdevicetype/*' \( -name 'profile.plist' -o -name 'capabilities.plist' \) -print 2>/dev/null |
  while IFS= read -r plist; do
    echo "== $plist"
    plutil -p "$plist" | grep -iE 'screen|scale|width|height|display|fold' || true
  done | tee -a "$SUMMARY"

RUNTIME="$(xcrun simctl list runtimes available -j | python3 -c '
import json, sys
wanted = sys.argv[1]
fits = [r for r in json.load(sys.stdin)["runtimes"]
        if any(t["identifier"] == wanted for t in r.get("supportedDeviceTypes", []))]
print(fits[-1]["identifier"] if fits else "")' "$DUO_TYPE")"
if [ -z "$RUNTIME" ]; then
  echo "No installed iOS runs on it: only the description above." | tee -a "$SUMMARY"
  exit 0
fi

UDID="$(xcrun simctl create 'LEV-658 Duo' "$DUO_TYPE" "$RUNTIME")"
xcrun simctl boot "$UDID" || true
xcrun simctl bootstatus "$UDID" -b
xcrun simctl io "$UDID" enumerate 2>&1 | grep -iE 'port|class|size|scale|display|width|height' | tee -a "$SUMMARY" || true

cd "$REPO"
SIM=tests/ios-sim
# This scenario skips itself on anything but an iPad; the frame it logs is what is wanted here.
perl -0pi -e 's/try XCTSkipIf\(UIDevice\.current\.userInterfaceIdiom != \.pad, "Tablet-only scenario"\)//g' \
  "$SIM/TaskChuteSimHostUITests/AutocompleteKeyboardUITests.swift"
node "$SIM/build-web-harness.mjs"
node "$SIM/generate-xcodeproj.mjs"
set +e
xcodebuild test \
  -project "$SIM/TaskChuteSimHost.xcodeproj" -scheme TaskChuteSimHost \
  -destination "platform=iOS Simulator,id=$UDID" -derivedDataPath "$OUT/DerivedData" \
  -resultBundlePath "$OUT/duo.xcresult" -parallel-testing-enabled NO \
  -only-testing:TaskChuteSimHostUITests/AutocompleteKeyboardUITests/testTabletLandscape_CapacitorNone \
  CODE_SIGN_IDENTITY="-" CODE_SIGNING_REQUIRED=NO >"$OUT/logs/xcodebuild.log" 2>&1
echo "xcodebuild exit $? (its keyboard checks were not written for this device; only the frame counts)" | tee -a "$SUMMARY"
python3 "$SIM/extract-screenshots.py" "$OUT/duo.xcresult" "$OUT/screenshots"
set -e
grep 'TC_IOS_METRIC' "$OUT/logs/xcodebuild.log" >"$OUT/logs/metrics.log" || true
{
  echo "== app frame in points, held sideways"
  grep -oE '"xcuiAppFrame":\{[^}]*\}' "$OUT/logs/metrics.log" | sort -u || echo "none logged: unconfirmed"
} | tee -a "$SUMMARY"
