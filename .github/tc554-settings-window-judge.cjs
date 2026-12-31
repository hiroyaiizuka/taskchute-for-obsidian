const console = require("node:console")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const process = require("node:process")
const { stripVTControlCharacters } = require("node:util")

const KEY_PATTERN = /\b(?:sk-(?:ant-|proj-)?[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,}|AIza[0-9A-Za-z_-]{20,}|(?:AKIA|ASIA)[0-9A-Z]{12,}|TCP-[A-Z0-9-]{10,}|xox[baprs]-[A-Za-z0-9-]{12,})\b/g

function stripAnsi(text) {
  return stripVTControlCharacters(String(text ?? ""))
}

function expandPathVariants(rawPath) {
  if (!rawPath || typeof rawPath !== "string") return []
  const trimmed = rawPath.trim()
  if (trimmed.length <= 1) return []
  const variants = new Set([trimmed, trimmed.replace(/\\/g, "/")])
  try {
    const real = fs.realpathSync(trimmed)
    variants.add(real)
    variants.add(real.replace(/\\/g, "/"))
  } catch {
    // non-existent path in synthetic tests
  }
  for (const v of [...variants]) {
    const normalized = v.replace(/\/+$/, "")
    if (normalized.length > 1) {
      variants.add(normalized)
      variants.add(`file://${normalized.startsWith("/") ? "" : "/"}${normalized}`)
    }
  }
  return [...variants].filter((v) => v.length > 1)
}

/**
 * Redacts local/runner paths, vault paths, URL query strings after `?`,
 * email addresses, and key/token/secret-like strings while preserving
 * source filenames, line numbers, and column numbers.
 */
function redactDiagnosticText(raw, options = {}) {
  let out = stripAnsi(raw)
  if (!out) return ""

  const taggedEntries = []
  const addTagged = (items, tag) => {
    for (const item of items ?? []) {
      for (const variant of expandPathVariants(item)) {
        taggedEntries.push({ variant, tag })
      }
    }
  }
  addTagged(options.vaultPaths, "<VAULT>")
  addTagged(options.workPaths, "<WORK>")
  addTagged(
    [
      ...(options.homePaths ?? []),
      ...(options.includeProcessPaths === false
        ? []
        : [os.homedir(), os.userInfo().homedir, process.cwd()]),
    ],
    "<HOME>",
  )

  taggedEntries.sort((a, b) => b.variant.length - a.variant.length)
  for (const { variant, tag } of taggedEntries) {
    out = out.split(variant).join(tag)
  }

  // 1. URL query parameters after `?`, preserving trailing `:line:col` when V8 appends stack coords to a URL.
  out = out.replace(
    /(\b(?:https?|wss?|app|obsidian|file|chrome-extension|devtools):\/\/[^\s?)'"<>]+)\?([^\s)'"<>]*)/gi,
    (_m, base, queryAndCoords) => {
      const coords = /^(.*)(:\d+:\d+)$/.exec(queryAndCoords)
      if (coords) return `${base}?<REDACTED>${coords[2]}`
      return `${base}?<REDACTED>`
    },
  )

  // 2. Emails (before generic path regexes so user@domain is never split).
  out = out.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "<EMAIL>")

  // 3. Bearer tokens, well-known API key prefixes, JWTs, and key=value credential pairs.
  out = out.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, "$1<REDACTED_KEY>")
  out = out.replace(KEY_PATTERN, "<REDACTED_KEY>")
  out = out.replace(
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    "<REDACTED_KEY>",
  )
  out = out.replace(
    /(\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key|license[_-]?code|secret|password|passwd|token)\b\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;)}\]]+)/gi,
    "$1<REDACTED_KEY>",
  )

  // 4. Generic POSIX & Windows absolute filesystem paths, keeping the trailing filename (plus `:line:col`).
  out = out.replace(
    /(?:file:\/\/)?\/(?:Users|home|tmp|private\/tmp|var\/folders|var\/tmp|runner|root|opt|etc|mnt|srv|workspace|work)(?:\/[^\s/:'"()<>?]+)+\/([^/\s:'"()<>?]+)/g,
    "<PATH>/$1",
  )
  out = out.replace(
    /(?:file:\/\/)?\/(?:Users|home|tmp|private\/tmp|var\/folders|var\/tmp|runner)\/[^\s/:'"()<>?]+/g,
    "<PATH>",
  )
  out = out.replace(
    /(?:file:\/\/\/)?[A-Za-z]:[\\/](?:[^\s\\/:'"()<>?]+[\\/])+([^\\/:\s'"()<>?]+)/g,
    "<PATH>/$1",
  )
  out = out.replace(/(?:file:\/\/\/)?[A-Za-z]:[\\/]Users[\\/][^\s\\/:'"()<>?]+/gi, "<PATH>")

  // 5. Opaque 32+ char hex identifiers (e.g. vault hashes in localStorage keys), optional for version files.
  if (options.redactLongHex !== false) {
    out = out.replace(/\b[0-9a-fA-F]{32,}\b/g, "<HEX_ID>")
  }

  return out
}

function extractTopOrigin(redactedStack, redactedLocation) {
  const lines = String(redactedStack ?? "").split(/\r?\n/)
  for (const line of lines) {
    if (!/^\s*at\s+/.test(line)) continue
    const paren = /\(([^()]+)\)\s*$/.exec(line.trim())
    const target = (paren ? paren[1] : line.replace(/^\s*at\s+/, "")).trim()
    const fnSplit = /\s+/.exec(target)
    return fnSplit ? target.slice(target.lastIndexOf(" ") + 1).trim() : target
  }
  if (redactedLocation && redactedLocation.url) {
    const line =
      typeof redactedLocation.lineNumber === "number" && redactedLocation.lineNumber >= 0
        ? redactedLocation.lineNumber
        : null
    const col =
      typeof redactedLocation.columnNumber === "number" && redactedLocation.columnNumber >= 0
        ? redactedLocation.columnNumber
        : null
    if (line !== null && col !== null) return `${redactedLocation.url}:${line}:${col}`
    if (line !== null) return `${redactedLocation.url}:${line}`
    return String(redactedLocation.url)
  }
  return "unknown"
}

function normalizeOriginForFingerprint(topOrigin) {
  const raw = String(topOrigin ?? "unknown").trim() || "unknown"
  // Bundle line numbers inside plugin:taskchute-plus shift across editions when product lines change,
  // while non-product origins (such as app://obsidian.md/app.js:1:234567) retain exact coordinates.
  if (/^plugin:taskchute-plus:\d+(?::\d+)?$/.test(raw)) {
    return "plugin:taskchute-plus"
  }
  return raw
}

function errorFingerprintKey(record) {
  const kind = String(record.kind ?? "unknown").trim()
  const firstLine = String(record.message ?? "")
    .split(/\r?\n/)[0]
    .trim()
  const origin = normalizeOriginForFingerprint(record.topOrigin)
  return JSON.stringify([kind, firstLine, origin, record.phase, record.windowRole])
}

function classifyFingerprint(inBaseline, inMerged, inLegacy) {
  if (inBaseline && inMerged) {
    return {
      verdict: "前からある物（比較元と合わせた版の両方に出現）",
      code: "both_baseline_and_merged",
      failsJob: false,
    }
  }
  if (inMerged && !inBaseline) {
    return {
      verdict: "#554 が原因の候補（合わせた版に出現・比較元では未出現）",
      code: "merged_only_candidate",
      failsJob: true,
    }
  }
  if (inBaseline && !inMerged) {
    return {
      verdict: "比較元だけに出現",
      code: "baseline_only",
      failsJob: false,
    }
  }
  if (!inBaseline && !inMerged && inLegacy) {
    return {
      verdict: "旧製品では再現、今の版では出なかった",
      code: "legacy_only",
      failsJob: false,
    }
  }
  return {
    verdict: "再現せず",
    code: "none",
    failsJob: false,
  }
}

const OPEN_CLOSE_CYCLES = 5
const launchesPerCondition = { baseline: 5, merged: 5, legacy: 2 }
const observerModes = ["with-observer", "without-observer"]

function completeLaunches(runs, expected) {
  if (runs.length !== observerModes.length * expected) return false
  for (const mode of observerModes) {
    const indices = new Set(runs.filter((r) => r.observerMode === mode).map((r) => r.runIndex))
    for (let index = 1; index <= expected; index++) {
      if (!indices.has(index)) return false
    }
  }
  return runs.every((run) =>
    run.popoutOpenedAndClosedOk === true &&
    Array.isArray(run.errors) &&
    Array.isArray(run.cycleDeltas) &&
    run.cycleDeltas.length === OPEN_CLOSE_CYCLES &&
    run.cycleDeltas.every((d, i) => d?.cycle === i + 1 && Number.isInteger(d.delta) && d.delta >= 0),
  )
}

// A cycle number is local to a single launch. Cycle zero precedes the first open.
function peakPerCycle(events) {
  const counts = new Map()
  let peak = 0
  for (const event of events) {
    if (event.cycle === 0) continue
    const key = JSON.stringify([event.observerMode, event.runIndex, event.cycle])
    const count = (counts.get(key) ?? 0) + 1
    counts.set(key, count)
    peak = Math.max(peak, count)
  }
  return peak
}

function scenarioBPassed(rec) {
  return rec.ok && rec.popoutOpenedAndClosedOk && rec.untouchedPreserved &&
    rec.delayedLoadDataMinutes === 45 && rec.delayedDiskMinutes === 45 &&
    rec.reopenedLoadDataMinutes === 45 && rec.reopenedDiskMinutes === 45
}

function evaluateSettingsWindowRuns(input) {
  const failureReasons = []
  const editions = ["baseline", "merged", "legacy"]

  for (const ed of editions) {
    const meta = input.editions?.[ed]
    if (!meta) {
      failureReasons.push(`${ed}: missing edition metadata`)
      continue
    }
    if (!meta.treeMatched || meta.actualTree !== meta.expectedTree) {
      failureReasons.push(
        `${ed}: tree mismatch (expected ${meta.expectedTree}, got ${meta.actualTree ?? "none"})`,
      )
    }
    if (meta.executedTests !== meta.expectedTests || meta.expectedTests <= 0) {
      failureReasons.push(
        `${ed}: test count mismatch (expected ${meta.expectedTests}, executed ${meta.executedTests})`,
      )
    }
    if (ed !== "legacy" && !meta.playwrightOk) {
      failureReasons.push(`${ed}: Playwright suite reported test failure (${meta.playwrightFailure ?? "failed"})`)
    }
    if (ed === "legacy" && meta.infraFailure) {
      failureReasons.push(`legacy: Obsidian launch / infrastructure failure (${meta.playwrightFailure ?? "infra"})`)
    }
  }

  const scenarioARecords = input.scenarioA ?? []
  const stats = {}
  let complete = true
  for (const ed of editions) {
    const edRuns = scenarioARecords.filter((r) => r.edition === ed)
    const expected = launchesPerCondition[ed]
    if (!completeLaunches(edRuns, expected)) {
      complete = false
      failureReasons.push(`${ed}: 場面A 判定できない（観測あり・なし各${expected}起動 × 各${OPEN_CLOSE_CYCLES}開閉が揃っていない）`)
    }
    stats[ed] = {
      launches: edRuns.length,
      cycles: edRuns.reduce((total, r) => total + (r.cycleDeltas?.length ?? 0), 0),
      affected: edRuns.filter((r) => r.errors?.length > 0).length,
      peak: Math.max(0, ...edRuns.map((r) => peakPerCycle(r.errors ?? []))),
    }
    for (const run of edRuns) {
      if (!run.popoutOpenedAndClosedOk) {
        failureReasons.push(
          `${ed} (${run.observerMode} #${run.runIndex}): settings popout window failed to open, render, or close`,
        )
      }
      if (ed !== "legacy" && !run.flowAssertionsOk) {
        failureReasons.push(
          `${ed} (${run.observerMode} #${run.runIndex}): Scenario A flow assertion failed (${run.failureDetail ?? "unknown"})`,
        )
      }
    }
  }

  // Group all Scenario A errors across the 3 editions by fingerprint.
  const fpMap = new Map()
  for (const run of scenarioARecords) {
    for (const err of run.errors ?? []) {
      const key = errorFingerprintKey(err)
      let entry = fpMap.get(key)
      if (!entry) {
        entry = {
          key,
          kind: err.kind,
          phase: err.phase,
          windowRole: err.windowRole,
          message: String(err.message ?? "").split(/\r?\n/)[0].trim(),
          normalizedOrigin: normalizeOriginForFingerprint(err.topOrigin),
          byEdition: { baseline: [], merged: [], legacy: [] },
        }
        fpMap.set(key, entry)
      }
      entry.byEdition[run.edition]?.push({
        observerMode: run.observerMode,
        runIndex: run.runIndex,
        cycle: err.cycle,
        phase: err.phase,
        windowRole: err.windowRole,
        docGeneration: err.docGeneration,
        atMs: err.atMs,
        topOrigin: err.topOrigin,
        stack: err.stack,
      })
    }
  }

  const fingerprints = []
  for (const entry of fpMap.values()) {
    const inBaseline = entry.byEdition.baseline.length > 0
    const inMerged = entry.byEdition.merged.length > 0
    const inLegacy = entry.byEdition.legacy.length > 0
    const peaks = Object.fromEntries(editions.map((ed) => [ed, peakPerCycle(entry.byEdition[ed])]))
    let cls = classifyFingerprint(inBaseline, inMerged, inLegacy)
    if (!complete) {
      cls = { verdict: "判定できない", code: "inconclusive", failsJob: false }
    } else if (inBaseline && inMerged) {
      if (entry.normalizedOrigin === "unknown") cls.verdict = "同じ症状。原因が同じかは不明"
      if (peaks.merged > peaks.baseline) {
        cls.verdict += `（1開閉あたりの最大が増加 ${peaks.baseline} → ${peaks.merged}）`
        cls.code = "increased_peak"
        cls.failsJob = true
      }
    }
    if (cls.failsJob) {
      failureReasons.push(
        `Scenario A (#554): ${cls.verdict} [${entry.phase} / ${entry.windowRole} / ${entry.kind}] ${entry.message} @ ${entry.normalizedOrigin}`,
      )
    }
    fingerprints.push({
      ...entry,
      peaks,
      counts: {
        baseline: entry.byEdition.baseline.length,
        merged: entry.byEdition.merged.length,
        legacy: entry.byEdition.legacy.length,
      },
      verdict: cls.verdict,
      verdictCode: cls.code,
      failsJob: cls.failsJob,
    })
  }

  const increased = stats.merged.peak > stats.baseline.peak
  if (complete && increased) {
    failureReasons.push(`場面A (#554): 1開閉あたりのエラー合計の最大が増加 ${stats.baseline.peak} → ${stats.merged.peak}`)
  }
  let overallAErrorVerdict = "判定できない"
  let overallACode = "inconclusive"
  if (complete) {
    const sharedUnknown = fingerprints.find((f) =>
      f.normalizedOrigin === "unknown" && f.counts.baseline && f.counts.merged,
    )
    const primary = fingerprints.find((f) => f.verdictCode === "merged_only_candidate") ??
      fingerprints.find((f) => f.verdictCode === "increased_peak") ??
      sharedUnknown ??
      fingerprints.find((f) => f.verdictCode === "both_baseline_and_merged") ??
      fingerprints.find((f) => f.verdictCode === "baseline_only") ??
      fingerprints[0]
    overallACode = primary?.verdictCode ?? "none"
    overallAErrorVerdict = primary?.verdict ?? "再現せず"
    if (increased && !primary?.failsJob) {
      overallACode = "increased_peak"
      overallAErrorVerdict = "1開閉あたりのエラー合計の最大が増加"
    }
    if (stats.legacy.affected === 0) {
      overallAErrorVerdict += "（旧製品でも0件。見つける力を確かめられず、#554 の証拠にしない）"
    }
  }

  // Scenario B check (baseline and merged)
  for (const ed of ["baseline", "merged"]) {
    const recB = (input.scenarioB ?? []).find((r) => r.edition === ed)
    if (!recB) {
      failureReasons.push(`${ed}: Scenario B record missing`)
      continue
    }
    if (!scenarioBPassed(recB)) {
      failureReasons.push(`${ed}: Scenario B manual UI settings save check failed (${recB.failureDetail ?? "failed"})`)
    }
  }
  const bBaseErrs = new Set(((input.scenarioB ?? []).find((r) => r.edition === "baseline")?.errors ?? []).map(errorFingerprintKey))
  for (const err of (input.scenarioB ?? []).find((r) => r.edition === "merged")?.errors ?? []) {
    if (!bBaseErrs.has(errorFingerprintKey(err))) {
      failureReasons.push(`Scenario B error only in merged: [${err.kind}] ${err.message} @ ${err.topOrigin}`)
    }
  }

  // Scenario C check (merged only)
  const recC = (input.scenarioC ?? []).find((r) => r.edition === "merged")
  if (!recC) {
    failureReasons.push("merged: Scenario C (reload) record missing")
  } else if (!recC.ok || !recC.noSaveAfterBeforeUnload || !recC.completedInNextDoc) {
    failureReasons.push(`merged: Scenario C (reload) check failed (${recC.failureDetail ?? "failed"})`)
  } else if ((recC.errors ?? []).length > 0) {
    failureReasons.push(`merged: Scenario C logged ${(recC.errors ?? []).length} unexpected error(s)`)
  }

  return {
    ok: failureReasons.length === 0,
    overallAErrorVerdict,
    overallACode,
    stats,
    fingerprints,
    failureReasons,
  }
}

function renderSettingsWindowMarkdown(input, evaluation) {
  const lines = [
    "# 設定別窓エラー切り分け・手動保存・終了時抑止 比較報告",
    "",
    `- 総合合否：**${evaluation.ok ? "PASS" : "FAIL"}**`,
    `- 場面A エラー判定：**${evaluation.overallAErrorVerdict}**`,
    "",
    "## 1. 組み立てた3つの版と件数",
    "",
    "| 版 | 説明 | 期待 tree | 実測 tree | 一致 | 試験件数（実測/期待） | Playwright 状態 |",
    "|---|---|---|---|---|---|---|",
  ]
  const labels = {
    baseline: "1. 比較元 (`c07cf2f6` / release/3.2.0)",
    merged: `2. 合わせた版 (\`c07cf2f6\` + \`${String(input.candidateSha ?? "").slice(0, 8)}\`)`,
    legacy: "3. 旧実行の製品 (開閉の完走は必須)",
  }
  for (const ed of ["baseline", "merged", "legacy"]) {
    const m = input.editions?.[ed] ?? {}
    lines.push(
      `| ${labels[ed]} | ${ed} | \`${m.expectedTree ?? "-"}\` | \`${m.actualTree ?? "-"}\` | ${m.treeMatched ? "OK" : "NG"} | ${m.executedTests ?? 0}/${m.expectedTests ?? 0} | ${m.playwrightOk ? "OK" : `NG (${m.playwrightFailure ?? "failed"})`} |`,
    )
  }

  lines.push(
    "",
    "## 2. 場面A：設定の別窓の開閉とエラー指紋の比較",
    "",
    "| 版 | エラーが出た起動数 / 記録した起動数（参考） | 開閉数 | 1開閉あたりの最大件数 |",
    "|---|---|---|---|",
  )
  for (const [ed, stats] of Object.entries(evaluation.stats)) {
    const affected = stats.cycles ? `${stats.affected}/${stats.launches}` : "-"
    lines.push(`| ${ed} | ${affected} | ${stats.cycles} | ${stats.cycles ? stats.peak : "-"} |`)
  }
  lines.push(
    "| 見ていない範囲 | Obsidian の起動中と終了時のエラー | - | - |",
    "",
    "| 種類 | 区間 | 窓 | 伏せた後の文 | 最上位の発生元 | 比較元 合計（最大） | 合わせた版 合計（最大） | 旧製品 合計（最大） | 判定 |",
    "|---|---|---|---|---|---|---|---|---|",
  )
  if (evaluation.fingerprints.length === 0) {
    if (evaluation.overallACode === "inconclusive") {
      lines.push("| - | - | - | 開閉の記録が不完全 | - | - | - | - | **判定できない** |")
    } else {
      lines.push(`| - | - | - | （全3版・全開閉でエラー 0 件） | - | 0 | 0 | 0 | ${evaluation.overallAErrorVerdict} |`)
    }
  } else {
    for (const fp of evaluation.fingerprints) {
      const sampleOrigin =
        fp.byEdition.merged[0]?.topOrigin ??
        fp.byEdition.baseline[0]?.topOrigin ??
        fp.byEdition.legacy[0]?.topOrigin ??
        fp.normalizedOrigin
      lines.push(
        `| \`${fp.kind}\` | ${fp.phase} | ${fp.windowRole} | ${fp.message.replace(/\|/g, "\\|")} | \`${sampleOrigin.replace(/\|/g, "\\|")}\` | ${fp.counts.baseline}（${fp.peaks.baseline}） | ${fp.counts.merged}（${fp.peaks.merged}） | ${fp.counts.legacy}（${fp.peaks.legacy}） | ${fp.verdict} |`,
      )
    }
  }

  lines.push(
    "",
    "### 場面A 起動・条件ごとの開閉前後エラー件数差",
    "",
    "| 版 | 観測プラグイン | 起動回 | 選択取消（前） | 開閉回数 | 別窓開閉成否 | 開閉前後エラー増分（各回） | Project選択（後） | 合計エラー（主/別窓） |",
    "|---|---|---|---|---|---|---|---|---|",
  )
  for (const run of input.scenarioA ?? []) {
    const deltas = (run.cycleDeltas ?? []).map((d) => `${d.cycle}:${d.delta >= 0 ? `+${d.delta}` : d.delta}`).join(", ")
    const mainErrs = (run.errors ?? []).filter((e) => e.windowRole === "main").length
    const popErrs = (run.errors ?? []).filter((e) => e.windowRole !== "main").length
    lines.push(
      `| ${run.edition} | ${run.observerMode} | #${run.runIndex} | ${run.preCancelStatus} | ${(run.cycleDeltas ?? []).length} | ${run.popoutOpenedAndClosedOk ? "OK" : "NG"} | ${deltas || "0"} | ${run.postChoiceStatus} | ${mainErrs} / ${popErrs} |`,
    )
  }

  if (evaluation.fingerprints.length > 0) {
    lines.push("", "### 場面A 記録された全エラー明細（伏せ字済み）", "")
    for (const run of input.scenarioA ?? []) {
      for (const err of run.errors ?? []) {
        lines.push(
          `- \`[${run.edition} / ${run.observerMode} #${run.runIndex} / cycle=${err.cycle} / phase=${err.phase} / win=${err.windowRole} / doc=${err.docGeneration} / +${err.atMs}ms]\` **${err.kind}**: ${err.message} (origin: \`${err.topOrigin}\`)`,
        )
      }
    }
  }

  lines.push(
    "",
    "## 3. 場面B：設定 UI からの手動保存（`defaultReminderMinutes`: 37 → 45）",
    "",
    "| 版 | UI編集中の `saveData` 回数（値推移） | 開いたまま `loadData` / `data.json` | 閉じた後の `saveData` 追加回数 | 閉じた直後 `loadData` / `data.json` | 500ms後 `loadData` / `data.json` | 再起動後 `loadData` / `data.json` | エラー件数 | 他設定（`folderNames`・`projectBoardView` 等）不変 | 合否 |",
    "|---|---|---|---|---|---|---|---|---|---|",
  )
  for (const recB of input.scenarioB ?? []) {
    const seq = (recB.saveDataMinutesSequence ?? []).join("→") || "-"
    const minutes = (stage) => `${recB[stage + "LoadDataMinutes"] ?? "-"} / ${recB[stage + "DiskMinutes"] ?? "-"}`
    const cells = [
      recB.edition, `${recB.saveDataDuringEdit}回 (${seq})`, minutes("open"),
      `${recB.saveDataAfterClose}回`, minutes("closed"), minutes("delayed"), minutes("reopened"),
      `${(recB.errors ?? []).length}件`, recB.untouchedPreserved ? "不変 (OK)" : "変化あり (NG)",
      scenarioBPassed(recB) ? "PASS" : "FAIL",
    ]
    lines.push(`| ${cells.join(" | ")} |`)
  }

  lines.push(
    "",
    "## 4. 場面C：終了（`beforeunload`）後の自動保存抑止と次画面での補完（合わせた版のみ）",
    "",
  )
  const recC = (input.scenarioC ?? [])[0]
  if (recC) {
    lines.push(
      `- 旧文書の \`beforeunload\` 境界以降の \`saveData\` / \`saveSettings\`：**${recC.noSaveAfterBeforeUnload ? "0回 (OK)" : "発生あり (NG)"}**`,
      `- 次画面での補完後の \`data.json\` と \`loadData()\`：**${recC.completedInNextDoc ? "一致 (`Tasks`/`Logs`/`Reviews`/`Project`, 37分) (OK)" : "不一致 (NG)"}**`,
      `- 次画面での \`saveData\` 回数：${recC.saveDataInNextDoc}回 ／ エラー件数：${(recC.errors ?? []).length}件 ／ 合否：**${recC.ok ? "PASS" : "FAIL"}**`,
    )
  } else {
    lines.push("- 記録なし（FAIL）")
  }

  if (evaluation.failureReasons.length > 0) {
    lines.push("", "## 5. 不合格の理由", "")
    for (const reason of evaluation.failureReasons) {
      lines.push(`- ${reason}`)
    }
  }

  return `${lines.join("\n")}\n`
}

function collectSuitesCases(suites, acc = []) {
  for (const s of suites ?? []) {
    for (const spec of s.specs ?? []) {
      const results = (spec.tests ?? []).flatMap((t) => t.results ?? [])
      const last = results.at(-1)
      const errs = results
        .flatMap((r) => (Array.isArray(r.errors) && r.errors.length > 0 ? r.errors : r.error ? [r.error] : []))
        .map((e) => stripAnsi(e?.message || e?.stack || ""))
        .filter(Boolean)
      acc.push({
        title: spec.title,
        status: last?.status ?? "not-run",
        ok: Boolean(spec.ok) && last?.status === "passed",
        errors: errs,
      })
    }
    collectSuitesCases(s.suites, acc)
  }
  return acc
}

function summarizePlaywrightJson(jsonPath, redactOpts) {
  if (!jsonPath || !fs.existsSync(jsonPath)) {
    return {
      exists: false,
      executedTests: 0,
      playwrightOk: false,
      infraFailure: true,
      playwrightFailure: "missing Playwright JSON report",
    }
  }
  let parsed
  try {
    parsed = JSON.parse(fs.readFileSync(jsonPath, "utf8"))
  } catch (err) {
    return {
      exists: true,
      executedTests: 0,
      playwrightOk: false,
      infraFailure: true,
      playwrightFailure: redactDiagnosticText(String(err), redactOpts),
    }
  }
  const cases = collectSuitesCases(parsed.suites)
  const topErrs = (parsed.errors ?? []).map((e) => redactDiagnosticText(e?.message || e?.stack || "", redactOpts)).filter(Boolean)
  const unexecuted = cases.filter((c) => c.status === "not-run" || c.status === "skipped" || c.status === "interrupted")
  const failed = cases.filter((c) => !c.ok)
  const allErrText = [...topErrs, ...failed.flatMap((c) => c.errors)].join("\n")
  const infraFailure =
    topErrs.length > 0 ||
    unexecuted.length > 0 ||
    /No Obsidian window opened|did not load|connectOverCDP|Refusing to start Obsidian|missing shared libraries/i.test(
      allErrText,
    )
  const firstFailure =
    topErrs[0] ??
    (unexecuted[0] ? `unexecuted: ${unexecuted[0].title} [${unexecuted[0].status}]` : null) ??
    (failed[0] ? `${failed[0].title}: ${redactDiagnosticText(failed[0].errors[0] ?? "failed", redactOpts).split(/\r?\n/)[0]}` : null)

  return {
    exists: true,
    executedTests: cases.length,
    playwrightOk: topErrs.length === 0 && unexecuted.length === 0 && failed.length === 0,
    infraFailure,
    playwrightFailure: firstFailure,
  }
}

function readJsonLines(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return []
  return fs
    .readFileSync(filePath, "utf8")
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l))
}

function redactFileCli(srcPath, dstPath, rawPaths, keepHex) {
  if (!srcPath || !fs.existsSync(srcPath)) return
  const raw = fs.readFileSync(srcPath, "utf8")
  const cleaned = redactDiagnosticText(raw, {
    homePaths: rawPaths,
    workPaths: rawPaths,
    redactLongHex: !keepHex,
  })
  fs.mkdirSync(path.dirname(dstPath), { recursive: true })
  fs.writeFileSync(dstPath, cleaned)
}

function streamRedactCli(dstPath, rawPaths) {
  fs.mkdirSync(path.dirname(dstPath), { recursive: true })
  const fd = fs.openSync(dstPath, "w")
  const opts = { homePaths: rawPaths, workPaths: rawPaths, redactLongHex: true }
  let carry = ""
  let closed = false
  const flush = () => {
    if (closed) return
    closed = true
    if (carry.length > 0) {
      const cleaned = redactDiagnosticText(carry, opts)
      fs.writeSync(fd, cleaned)
      process.stdout.write(cleaned)
      carry = ""
    }
    try {
      fs.closeSync(fd)
    } catch {
      // ignore
    }
  }
  process.stdin.setEncoding("utf8")
  process.stdin.on("data", (chunk) => {
    carry += chunk
    const parts = carry.split("\n")
    carry = parts.pop() ?? ""
    if (parts.length > 0) {
      const block = `${parts.map((line) => redactDiagnosticText(line, opts)).join("\n")}\n`
      fs.writeSync(fd, block)
      process.stdout.write(block)
    }
  })
  process.stdin.on("end", flush)
  process.on("SIGINT", () => {
    flush()
    process.exit(130)
  })
  process.on("SIGTERM", () => {
    flush()
    process.exit(143)
  })
}

function verifyNoUnredactedLeaks(dirPath, forbiddenRawPaths) {
  const forbidden = forbiddenRawPaths
    .flatMap((p) => expandPathVariants(p))
    .filter((p) => p.length > 3)
  const violations = []
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) {
        walk(full)
        continue
      }
      if (!ent.isFile()) {
        violations.push(`${ent.name}: 1`)
        continue
      }
      const content = fs.readFileSync(full, "utf8")
      const emails = content.match(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g)
      const queries = content.match(/\b(?:https?|wss?|app|obsidian):\/\/[^\s?)'"<>]+\?(?!<REDACTED>)[^\s)'"<>]+/gi)
      const keys = content.match(KEY_PATTERN)
      const paths = content.split(/\r?\n/).filter((line) => forbidden.some((f) => line.includes(f)))
      const count = paths.length + (emails?.length ?? 0) + (queries?.length ?? 0) + (keys?.length ?? 0)
      if (count > 0) violations.push(`${ent.name}: ${count}`)
    }
  }
  walk(dirPath)
  return violations
}

if (require.main === module) {
  const [, , cmd, ...rest] = process.argv
  if (cmd === "redact-file") {
    const keepHex = rest[0] === "--keep-hex"
    const args = keepHex ? rest.slice(1) : rest
    redactFileCli(args[0], args[1], args.slice(2), keepHex)
  } else if (cmd === "stream-redact") {
    streamRedactCli(rest[0], rest.slice(1))
  } else if (cmd === "verify-redacted") {
    let violations
    try {
      violations = verifyNoUnredactedLeaks(rest[0], rest.slice(1))
    } catch (err) {
      console.error(`${path.basename(err.path ?? "evidence")}: 1`)
      process.exit(1)
    }
    if (violations.length > 0) {
      for (const v of violations) console.error(v)
      process.exit(1)
    }
  } else if (cmd === "judge") {
    const config = JSON.parse(fs.readFileSync(rest[0], "utf8"))
    const redactOpts = { homePaths: config.redactPaths ?? [], workPaths: config.redactPaths ?? [] }
    const records = [
      ...readJsonLines(config.records.baseline),
      ...readJsonLines(config.records.merged),
      ...readJsonLines(config.records.legacy),
    ]
    const editions = {}
    for (const ed of ["baseline", "merged", "legacy"]) {
      const pw = summarizePlaywrightJson(config.playwrightJson[ed], redactOpts)
      const meta = config.editions[ed]
      editions[ed] = {
        expectedTree: meta.expectedTree,
        actualTree: meta.actualTree,
        treeMatched: meta.actualTree === meta.expectedTree,
        expectedTests: meta.expectedTests,
        executedTests: pw.executedTests,
        playwrightOk: pw.playwrightOk && Number(meta.pwExit) === 0,
        infraFailure: pw.infraFailure,
        playwrightFailure:
          pw.playwrightFailure ?? (Number(meta.pwExit) !== 0 ? `pwExit=${meta.pwExit}` : null),
      }
    }
    const input = {
      candidateSha: config.candidateSha,
      editions,
      scenarioA: records.filter((r) => r.scenario === "A"),
      scenarioB: records.filter((r) => r.scenario === "B"),
      scenarioC: records.filter((r) => r.scenario === "C"),
    }
    const evaluation = evaluateSettingsWindowRuns(input)
    const md = renderSettingsWindowMarkdown(input, evaluation)
    fs.mkdirSync(path.dirname(config.outMd), { recursive: true })
    fs.writeFileSync(config.outMd, md)
    fs.writeFileSync(config.outJson, JSON.stringify({ input, evaluation }, null, 2))
    console.log(md)
    if (!evaluation.ok) {
      process.exit(1)
    }
  } else {
    console.error(`Unknown command: ${cmd}`)
    process.exit(1)
  }
}

module.exports = {
  launchesPerCondition,
  OPEN_CLOSE_CYCLES,
  redactDiagnosticText,
  extractTopOrigin,
  normalizeOriginForFingerprint,
  errorFingerprintKey,
  classifyFingerprint,
  evaluateSettingsWindowRuns,
  renderSettingsWindowMarkdown,
  verifyNoUnredactedLeaks,
}
