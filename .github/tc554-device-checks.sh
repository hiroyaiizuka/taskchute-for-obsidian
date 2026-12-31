#!/usr/bin/env bash
set -euo pipefail

# Shared isolated runner for PR #554 real-Obsidian verification across
# Linux (ubuntu-24.04), macOS (macos-15-intel, GNU bash 3.2), and Windows (windows-latest).
# Written in strict bash 3.2-compatible syntax (no empty-array `"${arr[@]}"` expansions,
# no bash 4+ builtins) and protected by `.github/.gitattributes` (`eol=lf`).

root="$PWD"
evidence="$root/evidence"
mkdir -p "$evidence"

is_windows=0
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*) is_windows=1 ;;
esac

to_native_path() {
  if [ "$is_windows" -eq 1 ]; then
    cygpath -w "$1"
  else
    printf '%s' "$1"
  fi
}

to_mixed_path() {
  if [ "$is_windows" -eq 1 ]; then
    cygpath -m "$1"
  else
    printf '%s' "$1"
  fi
}

to_posix_path() {
  if [ "$is_windows" -eq 1 ]; then
    cygpath -u "$1"
  else
    printf '%s' "$1"
  fi
}

work_home="$(to_posix_path "$HOME")"
diag_log="$work_home/diagnostics.log"
stage="init"

scrub_home_paths() {
  local src_file="$1"
  local dst_file="$2"
  node "$(to_native_path "$root/.github/tc554-compare.mjs")" scrub-file \
    "$(to_native_path "$src_file")" \
    "$(to_native_path "$dst_file")" \
    "$work_home" \
    "$(to_native_path "$work_home")" \
    "$(to_mixed_path "$work_home")"
}

# Streams stdin line-by-line to both stdout and `dst_file`, scrubbing every
# HOME variant in memory BEFORE writing to the execution log (`run-*.txt` /
# `typecheck-*.txt`). Raw HOME paths do not enter the execution logs; Playwright
# JSON and HTML reports still contain the runner's temporary folder path.
stream_scrub_to() {
  local dst_file="$1"
  node "$(to_native_path "$root/.github/tc554-compare.mjs")" stream-scrub \
    "$(to_native_path "$dst_file")" \
    "$work_home" \
    "$(to_native_path "$work_home")" \
    "$(to_mixed_path "$work_home")"
}

set_stage() {
  stage="$1"
  if [ -s "$diag_log" ]; then
    scrub_home_paths "$diag_log" "$evidence/diagnostics.txt" >/dev/null 2>&1 || true
  fi
}

finalize() {
  local code=$?
  set +e
  if [ -d "$work_home/image" ] && command -v hdiutil >/dev/null 2>&1; then
    hdiutil detach "$work_home/image" >/dev/null 2>&1 || hdiutil detach -force "$work_home/image" >/dev/null 2>&1 || true
  fi
  if [ -f "$diag_log" ]; then
    # Never fall back to raw `cp`: raw HOME paths must not enter execution logs
    # (Playwright JSON and HTML reports retain the runner's temporary folder path).
    scrub_home_paths "$diag_log" "$evidence/diagnostics.txt" || true
  fi
  if [ "$code" -ne 0 ]; then
    echo "Stopped at stage=$stage (exit=$code)" | tee -a "$evidence/result.txt"
    if [ -f "$evidence/diagnostics.txt" ]; then
      echo "=== Last 80 lines of diagnostics ==="
      tail -n 80 "$evidence/diagnostics.txt"
    fi
  fi
  exit "$code"
}
trap finalize EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
exec 2>>"$diag_log"

# 1. Verify isolation: non-root, dedicated temporary HOME, and zero secret-like env vars.
set_stage "isolation"
test "$(id -u)" -ne 0
node -e '
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const norm = (p) => (process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));
if (!process.env.HOME || !process.env.USERPROFILE) {
  console.error("HOME and USERPROFILE must both be set");
  process.exit(1);
}
if (norm(os.homedir()) !== norm(process.env.HOME) || norm(os.homedir()) !== norm(process.env.USERPROFILE)) {
  console.error("os.homedir() does not match isolated HOME/USERPROFILE");
  process.exit(1);
}
const own = fs.statSync(os.homedir(), { bigint: true });
const real = fs.statSync(os.userInfo().homedir, { bigint: true });
if (own.dev === real.dev && own.ino === real.ino) {
  console.error("Refusing to run against the real account home directory");
  process.exit(1);
}
const leaked = Object.keys(process.env).filter((k) => /KEY|TOKEN|SECRET|PASSWORD/i.test(k));
if (leaked.length > 0) {
  console.error("Refusing to run with secret-named env vars present:", leaked.join(","));
  process.exit(1);
}
'

test -n "${PRODUCT_SHA:-}"
test -n "${JOB_KIND:-}"
BASELINE_SHA="caf848451766a9d91842177575084542eb160657"

verify_sha256() {
  local file_path="$1"
  local expected_hex="$2"
  node - "$file_path" "$expected_hex" <<'NODE'
const crypto = require("node:crypto");
const fs = require("node:fs");
const [file, expected] = process.argv.slice(2);
const actual = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
if (actual.toLowerCase() !== expected.toLowerCase()) {
  console.error(`SHA-256 mismatch for ${file}: expected ${expected}, got ${actual}`);
  process.exit(1);
}
NODE
}

# 2. Fetch and verify Obsidian 1.13.7 before running anything.
set_stage "obsidian-1.13.7"
OBSIDIAN_VERSION="1.13.7"
e2e_cache="$work_home/e2e-cache"
mkdir -p "$e2e_cache"
export TASKCHUTE_E2E_CACHE="$(to_native_path "$e2e_cache")"

case "$JOB_KIND" in
  linux|linux-baseline)
    appimage="$work_home/Obsidian-${OBSIDIAN_VERSION}.AppImage"
    curl -fsSL --retry 3 \
      "https://github.com/obsidianmd/obsidian-releases/releases/download/v${OBSIDIAN_VERSION}/Obsidian-${OBSIDIAN_VERSION}.AppImage" \
      -o "$appimage"
    verify_sha256 "$appimage" "e0d8e0a611624de8c9c7dcd8a9e648279fb0a0d552faa1312b7e4f3a5fa72663"
    chmod 0755 "$appimage"
    obs_dir="$e2e_cache/obsidian-${OBSIDIAN_VERSION}"
    mkdir -p "$obs_dir"
    (cd "$obs_dir" && "$appimage" --appimage-extract >/dev/null)
    rm -f "$appimage"
    test -x "$obs_dir/squashfs-root/obsidian"
    echo "obsidianVerified=linux-appimage-1.13.7" >>"$evidence/versions.txt"
    ;;
  macos)
    dmg="$work_home/Obsidian-${OBSIDIAN_VERSION}.dmg"
    curl -fsSL --retry 3 \
      "https://github.com/obsidianmd/obsidian-releases/releases/download/v${OBSIDIAN_VERSION}/Obsidian-${OBSIDIAN_VERSION}.dmg" \
      -o "$dmg"
    verify_sha256 "$dmg" "05daa54f5e1a4458f75da29f8faaa17e8e37ae16998432537f674c626db99bce"
    hdiutil attach -readonly -nobrowse -mountpoint "$work_home/image" "$dmg"
    ditto "$work_home/image/Obsidian.app" "$work_home/Obsidian.app"
    hdiutil detach "$work_home/image"
    rm -f "$dmg"
    export TASKCHUTE_E2E_OBSIDIAN_PATH="$work_home/Obsidian.app/Contents/MacOS/Obsidian"
    test -x "$TASKCHUTE_E2E_OBSIDIAN_PATH"
    echo "obsidianVerified=macos-dmg-1.13.7" >>"$evidence/versions.txt"
    ;;
  windows)
    installer="$work_home/Obsidian-${OBSIDIAN_VERSION}.exe"
    installer_native="$(to_native_path "$installer")"
    curl -fsSL --retry 3 \
      "https://github.com/obsidianmd/obsidian-releases/releases/download/v${OBSIDIAN_VERSION}/Obsidian-${OBSIDIAN_VERSION}.exe" \
      -o "$installer_native"
    verify_sha256 "$installer_native" "f233dc24896b3f2d5f9e4b01111181a561d0760b2105f0a474024c5f3143a9bc"
    seven_zip=""
    if command -v 7z >/dev/null 2>&1; then
      seven_zip="$(command -v 7z)"
    elif [ -x "/c/Program Files/7-Zip/7z.exe" ]; then
      seven_zip="/c/Program Files/7-Zip/7z.exe"
    fi
    obs_exe=""
    install_method=""
    if [ -n "$seven_zip" ]; then
      pkg_dir="$work_home/obs-pkg"
      app_dir="$work_home/obs-app"
      mkdir -p "$pkg_dir" "$app_dir"
      "$seven_zip" l "$installer_native" >"$evidence/windows-installer-contents.txt" 2>&1 || true
      if "$seven_zip" e -y "$installer_native" "-o$(to_native_path "$pkg_dir")" -r app-64.7z >>"$diag_log" 2>&1 &&
         [ -f "$pkg_dir/app-64.7z" ]; then
        "$seven_zip" x -y -aoa "$(to_native_path "$pkg_dir/app-64.7z")" "-o$(to_native_path "$app_dir")" >>"$diag_log" 2>&1
        if [ -f "$app_dir/Obsidian.exe" ]; then
          obs_exe="$app_dir/Obsidian.exe"
          install_method="7z-app-64"
        fi
      fi
      rm -rf "$pkg_dir"
    fi
    if [ -z "$obs_exe" ] && [ -z "${TC_GROUP:-}" ]; then
      powershell.exe -NoProfile -Command "Start-Process -FilePath '$installer_native' -ArgumentList '/S' -Wait"
      real_user_home="$(node -p 'require("node:os").userInfo().homedir')"
      real_user_posix="$(to_posix_path "$real_user_home")"
      for candidate in \
        "$work_home/AppData/Local/Programs/Obsidian/Obsidian.exe" \
        "$work_home/AppData/Local/Obsidian/Obsidian.exe" \
        "$real_user_posix/AppData/Local/Programs/Obsidian/Obsidian.exe" \
        "$real_user_posix/AppData/Local/Obsidian/Obsidian.exe" \
        "/c/Program Files/Obsidian/Obsidian.exe"; do
        if [ -f "$candidate" ]; then
          obs_exe="$candidate"
          install_method="nsis-silent"
          break
        fi
      done
    fi
    rm -f "$installer"
    if [ -z "$obs_exe" ] || [ ! -f "$obs_exe" ]; then
      echo "Failed to prepare Obsidian.exe on Windows" | tee -a "$evidence/result.txt"
      exit 1
    fi
    export TASKCHUTE_E2E_OBSIDIAN_PATH="$(to_native_path "$obs_exe")"
    printf 'obsidianVerified=windows-exe-1.13.7\nobsidianInstallMethod=%s\n' "$install_method" >>"$evidence/versions.txt"
    ;;
  *)
    echo "Unknown JOB_KIND: $JOB_KIND"
    exit 1
    ;;
esac

OVERLAY_FILES=(
  "tests/e2e/helpers/tc554.ts"
  "tests/e2e/specs/today/type-in-note-as-timer-starts.spec.ts"
  "tests/e2e/specs/today/keep-timer-when-reopened.spec.ts"
  "tests/e2e/specs/today/keep-timer-with-its-note.spec.ts"
  "tests/e2e/specs/settings/choose-between-two-folders.spec.ts"
)

# Extracts `target_sha` into `dest_dir`, verifies commit & tree integrity,
# overlays only the new E2E specs + universal `--use-mock-keychain`, and builds.
# Uses `-c core.autocrlf=false -c core.filemode=false` together with `GIT_INDEX_FILE`
# so Windows system `core.autocrlf=true` and NTFS file-mode differences never skew diffs.
prepare_and_build() {
  local label="$1"
  local target_sha="$2"
  local dest_dir="$3"
  local reuse_modules_from="${4:-}"

  set_stage "extract-$label"
  local resolved_commit expected_tree index_file index_native actual_tree git_dir_mixed dest_mixed
  git_dir_mixed="$(to_mixed_path "$root/.git")"
  dest_mixed="$(to_mixed_path "$dest_dir")"

  resolved_commit="$(git --git-dir="$git_dir_mixed" rev-parse --verify "${target_sha}^{commit}")"
  test "$resolved_commit" = "$target_sha"
  expected_tree="$(git --git-dir="$git_dir_mixed" rev-parse --verify "${target_sha}^{tree}")"

  index_file="$work_home/index-$label"
  index_native="$(to_native_path "$index_file")"
  rm -rf "$index_file" "$dest_dir"
  mkdir -p "$dest_dir"

  GIT_INDEX_FILE="$index_native" git -c core.autocrlf=false -c core.filemode=false --git-dir="$git_dir_mixed" read-tree "$target_sha"
  actual_tree="$(GIT_INDEX_FILE="$index_native" git -c core.autocrlf=false -c core.filemode=false --git-dir="$git_dir_mixed" write-tree)"
  test "$actual_tree" = "$expected_tree"
  GIT_INDEX_FILE="$index_native" git -c core.autocrlf=false -c core.filemode=false --git-dir="$git_dir_mixed" checkout-index --all --prefix="${dest_mixed}/"

  # Confirm extracted tree matches `target_sha` byte-for-byte before overlaying tests.
  GIT_INDEX_FILE="$index_native" git -c core.autocrlf=false -c core.filemode=false --git-dir="$git_dir_mixed" --work-tree="$dest_mixed" diff --quiet --exit-code "$target_sha"

  printf 'verificationCommit=%s\n%sCommit=%s\n%sTree=%s\n' \
    "$(git --git-dir="$git_dir_mixed" rev-parse HEAD)" "$label" "$resolved_commit" "$label" "$actual_tree" | tee -a "$evidence/versions.txt"

  if [[ "${TC_GROUP:-}" != full-* ]]; then
    for rel in "${OVERLAY_FILES[@]}"; do
      mkdir -p "$(dirname "$dest_dir/$rel")"
      cp "$root/$rel" "$dest_dir/$rel"
    done
  fi

  # Enable `--use-mock-keychain` on every OS (Linux, macOS, Windows), not only darwin.
  # Line-ending agnostic so it succeeds whether `launch.ts` has LF or CRLF.
  node - "$(to_native_path "$dest_dir/tests/e2e/obsidian/launch.ts")" <<'NODE'
const fs = require("node:fs");
const target = process.argv[2];
const src = fs.readFileSync(target, "utf8");
const pattern = /return process\.platform === "darwin" \? \["--use-mock-keychain"\] : \[\]/;
const next = src.replace(pattern, 'return ["--use-mock-keychain"]');
if (next === src || !next.includes('return ["--use-mock-keychain"]')) {
  console.error("Could not patch platformArgs() in launch.ts");
  process.exit(1);
}
fs.writeFileSync(target, next);
NODE

  if [[ -n "${TC_GROUP:-}" && "$TC_GROUP" != full-* ]]; then
    node "$root/.github/tc554/stage.cjs" "$(to_native_path "$dest_dir")"
  fi

  # Guarantee product files are 100% untouched from `target_sha`, then remove temp index.
  GIT_INDEX_FILE="$index_native" git -c core.autocrlf=false -c core.filemode=false --git-dir="$git_dir_mixed" --work-tree="$dest_mixed" diff --quiet --exit-code "$target_sha" -- \
    src main.ts styles.css manifest.json package.json package-lock.json esbuild.config.mjs tsconfig.json
  rm -f "$index_file"

  set_stage "build-$label"
  (
    cd "$dest_dir"
    if [ -n "$reuse_modules_from" ] && cmp -s "$reuse_modules_from/package-lock.json" "$dest_dir/package-lock.json"; then
      cp -al "$reuse_modules_from/node_modules" "$dest_dir/node_modules" 2>/dev/null || cp -R "$reuse_modules_from/node_modules" "$dest_dir/node_modules"
    else
      npm ci --ignore-scripts --no-audit --no-fund >"$work_home/npm-ci-$label.log"
    fi
    npm run build >"$work_home/build-$label.log"
    ./node_modules/.bin/tsc -p tests/e2e/tsconfig.json --noEmit 2>&1 | stream_scrub_to "$evidence/typecheck-$label.txt"
  )
}

run_suite() {
  local label="$1"
  local checkout_dir="$2"
  local target_sha="$3"
  local expected_tests="$4"
  local expected_files="$5"
  local check_mode="$6"
  local skip_task_id="$7"
  shift 7
  test "$#" -gt 0
  local specs=("$@")

  local list_file="$evidence/list-$label.txt"
  local stream_log="$evidence/run-$label.txt"
  local json_report="$evidence/playwright-$label.json"
  local obs_file="$evidence/observations-$label.jsonl"
  local exit_file="$work_home/pw-exit-$label.txt"
  local html_dir="$checkout_dir/e2e-results/report"
  local test_word="tests"
  local file_word="files"
  [ "$expected_tests" -eq 1 ] && test_word="test"
  [ "$expected_files" -eq 1 ] && file_word="file"

  set_stage "list-$label"
  (
    cd "$checkout_dir"
    TASKCHUTE_E2E_SKIP_BUILD=1 npm run test:e2e -- "${specs[@]}" --workers=1 --retries=0 --list >"$list_file"
  )
  if ! grep -Fq "Total: ${expected_tests} ${test_word} in ${expected_files} ${file_word}" "$list_file"; then
    echo "Unexpected test count for $label (expected ${expected_tests} ${test_word} in ${expected_files} ${file_word}):" | tee -a "$evidence/result.txt"
    cat "$list_file" | tee -a "$evidence/result.txt"
    exit 1
  fi

  set_stage "exercise-$label"
  local pw_exit=0
  set +e
  (
    cd "$checkout_dir"
    export TASKCHUTE_E2E_SKIP_BUILD=1
    export TC554_SKIP_TASK_ID_CHECKS="$skip_task_id"
    export TC554_TARGET_SHA="$target_sha"
    export TC554_OBSERVATIONS="$(to_native_path "$obs_file")"
    export PLAYWRIGHT_JSON_OUTPUT_NAME="$(to_native_path "$json_report")"
    export PLAYWRIGHT_HTML_OUTPUT_DIR="$(to_native_path "$html_dir")"
    export PLAYWRIGHT_HTML_OPEN="never"
    if [ "$JOB_KIND" = "linux" ] || [ "$JOB_KIND" = "linux-baseline" ]; then
      xvfb-run -a -s "-screen 0 1600x1000x24" \
        npm run test:e2e -- "${specs[@]}" --workers=1 --retries=0 --reporter=list,html,json 2>&1
    else
      npm run test:e2e -- "${specs[@]}" --workers=1 --retries=0 --reporter=list,html,json 2>&1
    fi
  ) | stream_scrub_to "$stream_log"
  pw_exit="${PIPESTATUS[0]}"
  set -e
  printf '%s\n' "$pw_exit" >"$exit_file"

  node "$(to_native_path "$root/.github/tc554-compare.mjs")" collect-vaults \
    "$(to_native_path "$checkout_dir/e2e-results")" \
    "$(to_native_path "$evidence/artifacts-$label")" || true

  echo "suite=$label expected=$expected_tests mode=$check_mode pwExit=$pw_exit" | tee -a "$evidence/result.txt"

  if [ "$check_mode" = typing ]; then
    node "$root/.github/tc554/typing.cjs" "$json_report" "$obs_file" "$pw_exit"
    return
  fi
  if [ -n "${TC_GROUP:-}" ]; then
    node "$root/.github/tc554/judge.cjs" "$(to_native_path "$json_report")" "$expected_tests" "$pw_exit" "$check_mode"
    return
  fi
  if [ "$check_mode" = "defer" ]; then
    return 0
  fi

  set_stage "verify-$label"
  node "$(to_native_path "$root/.github/tc554-compare.mjs")" check-run \
    "$(to_native_path "$json_report")" \
    "$expected_tests" \
    "$check_mode" \
    "$pw_exit"
}

LINUX_FULL_SPECS=(
  "specs/today/type-in-note-as-timer-starts.spec.ts"
  "specs/today/keep-timer-when-reopened.spec.ts"
  "specs/today/keep-timer-with-its-note.spec.ts"
  "specs/settings/choose-folders.spec.ts"
  "specs/settings/choose-between-two-folders.spec.ts"
  "specs/today/finish-copy-keeps-original.spec.ts"
  "specs/today/duplicate-and-delete-task.spec.ts"
  "specs/app/keep-comment-changed-elsewhere.spec.ts"
  "specs/today/move-reset-and-rerun-task.spec.ts"
  "specs/today/see-notes-changed-outside.spec.ts"
  "specs/ai-pane/keep-typing-while-ai-task-starts.spec.ts"
  "specs/ai-pane/control-by-uri.spec.ts"
)

COMPARE_OPS_2_7_SPECS=(
  "specs/today/keep-timer-when-reopened.spec.ts"
  "specs/today/keep-timer-with-its-note.spec.ts"
)

CROSS_OS_SPECS=(
  "specs/today/type-in-note-as-timer-starts.spec.ts"
  "specs/today/keep-timer-when-reopened.spec.ts"
  "specs/settings/choose-folders.spec.ts"
  "specs/settings/choose-between-two-folders.spec.ts"
)

if [ -n "${TC_GROUP:-}" ]; then
  mkdir -p "$root/checked"
  export TC_REPORT="$(to_native_path "$root/checked")"
  development=95d4866af010f9167103c345e87a83b8cee4bef2
  target="$PRODUCT_SHA"
  if [ "$TC_GROUP" = control ]; then
    target="0f080324a9488ae0783b79dc82ebf66e782fcb7b"
  elif [ "$TC_GROUP" = historical-comparison ]; then
    target="$BASELINE_SHA"
  elif [[ "$TC_GROUP" = typing-development || "$TC_GROUP" = full-development || "$TC_GROUP" = two-tabs-development ]]; then
    target="$development"
  elif [[ "$TC_GROUP" = merged-linux || "$TC_GROUP" = full-merged ]]; then
    set_stage "verify-merge-tree"
    expected=eed2269fd805d58734d24e80d97fb9488bc7dee7
    merged="$work_home/merge"
    git worktree add --detach "$merged" "$development"
    git -C "$merged" -c user.name=TC554 -c user.email=tc554@localhost merge --no-ff --no-edit "$PRODUCT_SHA"
    target="$(git -C "$merged" rev-parse HEAD)"
    tree="$(git -C "$merged" rev-parse 'HEAD^{tree}')"
    printf 'development=%s\ncandidate=%s\nmergedTree=%s\n' "$development" "$PRODUCT_SHA" "$tree" | tee -a "$evidence/versions.txt"
    test "$(git -C "$merged" rev-parse HEAD^1)" = "$development"
    test "$(git -C "$merged" rev-parse HEAD^2)" = "$PRODUCT_SHA"
    test "$tree" = "$expected"
  fi
  prepare_and_build "target" "$target" "$work_home/target"
  if [ "$TC_GROUP" = two-tabs-development ]; then
    set_stage "public-release-3.1.15"
    test "$(git rev-parse 'refs/tags/3.1.15^{commit}')" = "$PRODUCT_SHA"
    (
      cd "$work_home/target"
      release=https://github.com/hiroyaiizuka/taskchute-for-obsidian/releases/download/3.1.15
      for asset in main.js manifest.json styles.css; do
        curl -fsSL --retry 3 "$release/$asset" -o "$asset"
      done
      verify_sha256 main.js 268bf9f169754aa647670d969a04b0c93ac3fc4da1bac60e36065c1e11bd67d4
      verify_sha256 manifest.json 1231523f9275a8b43143702ab601f29204cf991a256c56bad0b267fc7c208670
      verify_sha256 styles.css de64b54567a8ddf5cc42a83451a450f24c6f9156e30dae73295a8155e5e4a21c
      jq -e '.version == "3.1.15" and .id == "taskchute-plus"' manifest.json >/dev/null
      printf 'release=%s\nreleaseCommit=%s\nharnessCommit=%s\n' "${release#https://}" "$PRODUCT_SHA" "$development" | tee -a "$evidence/versions.txt"
      jq -c '{id,version}' manifest.json | tee -a "$evidence/versions.txt"
      sha256sum main.js manifest.json styles.css | tee -a "$evidence/versions.txt"
    )
    target="$PRODUCT_SHA"
  fi
  cp "$evidence/versions.txt" "$root/checked/versions.txt"
  verify() {
    run_suite "$1" "$work_home/target" "$target" "$2" "$3" "$4" "0" "${@:5}"
  }
  case "$TC_GROUP" in
    two-tabs-development)
      test "$PART" = B
      export TZ=UTC
      verify tabs 6 1 strict specs/two-tabs --grep "$PART-[12]-3000-[123]" ;;
    full-merged|full-development)
      set_stage "native-suite"
      bash "$root/.github/tc554/full.sh" "$work_home/target" ;;
    existing-comparison|historical-comparison)
      run_suite compare "$work_home/target" "$target" 13 2 strict 1 "${COMPARE_OPS_2_7_SPECS[@]}" ;;
    typing-candidate|typing-development)
      verify typing 8 1 typing specs/today/type-in-note-as-timer-starts.spec.ts:258 --repeat-each=8 ;;
    existing-linux) verify existing 49 12 strict "${LINUX_FULL_SPECS[@]}" ;;
    existing-macos) verify existing 12 4 strict "${CROSS_OS_SPECS[@]}" ;;
    existing-windows)
      verify startup 6 1 strict specs/app/load-plugin.spec.ts
      verify existing 12 4 strict "${CROSS_OS_SPECS[@]}" ;;
    comments-linux|merged-linux) verify comments 8 3 strict specs/tc554 ;;
    comments-macos|comments-windows) verify comments 2 2 strict specs/tc554 --grep 'C[17] ' ;;
    control) verify control 5 3 control specs/tc554 --grep 'C[1-5] ' ;;
    *) exit 1 ;;
  esac
  exit 0
fi

case "$JOB_KIND" in
  linux)
    prepare_and_build "product" "$PRODUCT_SHA" "$work_home/product"
    export TC554_ASSETS_DIR="$(to_native_path "$evidence/pr-assets")"
    run_suite "linux-ops-1-13" "$work_home/product" "$PRODUCT_SHA" 49 12 "strict" "0" "${LINUX_FULL_SPECS[@]}"

    set_stage "encode-gif"
    frames_dir="$evidence/pr-assets/tc266-choice/frames"
    gif_out="$evidence/pr-assets/tc266-choice/choice.gif"
    palette="$work_home/palette.png"
    test -d "$frames_dir"
    ffmpeg -y -loglevel error -framerate 10 -i "$frames_dir/frame-%03d.png" \
      -vf "palettegen=stats_mode=diff" "$palette"
    ffmpeg -y -loglevel error -framerate 10 -i "$frames_dir/frame-%03d.png" -i "$palette" \
      -lavfi "paletteuse=dither=bayer:bayer_scale=5" "$gif_out"
    rm -rf "$frames_dir" "$palette"

    for asset in \
      "$evidence/pr-assets/op1/before-play.png" \
      "$evidence/pr-assets/op1/after-play.png" \
      "$evidence/pr-assets/tc266-choice/before.png" \
      "$evidence/pr-assets/tc266-choice/after.png" \
      "$gif_out"; do
      test -s "$asset"
    done
    node -e '
      const fs = require("node:fs");
      const head = fs.readFileSync(process.argv[1]).subarray(0, 6).toString("ascii");
      if (head !== "GIF89a" && head !== "GIF87a") process.exit(1);
    ' "$gif_out"
    echo "prAssets=verified" | tee -a "$evidence/result.txt"
    ;;

  linux-baseline)
    prepare_and_build "product" "$PRODUCT_SHA" "$work_home/product"
    prepare_and_build "baseline" "$BASELINE_SHA" "$work_home/baseline" "$work_home/product"

    # Run both versions with `defer` gate check so even a launch or assertion failure on
    # `product` still runs `caf84845`, writes `comparison.md`, and fails at the end.
    run_suite "product-ops-2-7" "$work_home/product" "$PRODUCT_SHA" 13 2 "defer" "1" "${COMPARE_OPS_2_7_SPECS[@]}"
    run_suite "caf84845-ops-2-7" "$work_home/baseline" "$BASELINE_SHA" 13 2 "defer" "1" "${COMPARE_OPS_2_7_SPECS[@]}"

    cat "$evidence/observations-product-ops-2-7.jsonl" "$evidence/observations-caf84845-ops-2-7.jsonl" \
      >"$evidence/observations-combined.jsonl" 2>/dev/null || true

    set_stage "comparison-table"
    node "$root/.github/tc554-compare.mjs" render-table \
      "$evidence/playwright-product-ops-2-7.json" \
      "$evidence/playwright-caf84845-ops-2-7.json" \
      "$evidence/observations-combined.jsonl" \
      "$PRODUCT_SHA" \
      "$BASELINE_SHA" \
      "$evidence/comparison.md" \
      "$evidence/comparison.json"
    test -s "$evidence/comparison.md"

    set_stage "verify-comparison"
    prod_pw_exit="$(cat "$work_home/pw-exit-product-ops-2-7.txt")"
    base_pw_exit="$(cat "$work_home/pw-exit-caf84845-ops-2-7.txt")"
    node "$root/.github/tc554-compare.mjs" check-comparison \
      "$evidence/playwright-product-ops-2-7.json" \
      "$evidence/playwright-caf84845-ops-2-7.json" \
      13 \
      "$prod_pw_exit" \
      "$base_pw_exit"
    ;;

  macos)
    prepare_and_build "product" "$PRODUCT_SHA" "$work_home/product"
    run_suite "macos-ops-1-2-3-8" "$work_home/product" "$PRODUCT_SHA" 12 4 "strict" "0" "${CROSS_OS_SPECS[@]}"
    ;;

  windows)
    prepare_and_build "product" "$PRODUCT_SHA" "$work_home/product"
    # Gate 1 on Windows: verify real Obsidian starts, loads TaskChute Plus, and renders views.
    run_suite "windows-startup" "$work_home/product" "$PRODUCT_SHA" 6 1 "strict" "0" "specs/app/load-plugin.spec.ts"
    # Gate 2 on Windows: operations 1, 2, 3 and 8.
    run_suite "windows-ops-1-2-3-8" "$work_home/product" "$PRODUCT_SHA" 12 4 "strict" "0" "${CROSS_OS_SPECS[@]}"
    ;;
esac

set_stage "done"
echo "completed=$JOB_KIND" | tee -a "$evidence/result.txt"
