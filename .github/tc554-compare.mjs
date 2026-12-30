import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const INFRA_ERROR_PATTERNS = [
  /global-setup did not locate Obsidian/i,
  /Failed to download /i,
  /Extraction did not produce /i,
  /Obsidian cannot start: missing shared libraries/i,
  /Obsidian was not found/i,
  /TASKCHUTE_E2E_OBSIDIAN_PATH points at .* which does not exist/i,
  /Refusing to start Obsidian/i,
  /No Obsidian window opened the vault/i,
  /taskchute-plus did not load/i,
  /connectOverCDP/i,
  /ECONNREFUSED/i,
  /Obsidian needs a display/i,
]

/**
 * Exact 2-test allowlist for observation-only recordings whose non-infra
 * failures remain visible in logs and comparison tables without failing the
 * job gate. No wildcard or generic title pattern is used so no third test can
 * ever bypass pass/fail evaluation.
 */
const OBSERVATION_ONLY_SPECS = new Set([
  "keep-timer-when-reopened.spec.ts::records what remains when Obsidian is force-killed right after stopping (observation only)",
  "keep-timer-with-its-note.spec.ts::records whether a case-only rename on Linux carries the time slot along (observation only)",
])

function stripAnsi(text) {
  return String(text ?? "").replace(/\u001b\[[0-9;]*m/g, "")
}

function basenamePosix(filePath) {
  return path.posix.basename(String(filePath ?? "").replace(/\\/g, "/"))
}

function isObservationOnlySpec(specCase) {
  return OBSERVATION_ONLY_SPECS.has(`${basenamePosix(specCase.file)}::${specCase.title}`)
}

function normalizeErrorEntry(raw) {
  if (!raw) return null
  const message = stripAnsi(raw.message || "")
  const stack = stripAnsi(raw.stack || "")
  const combined = [message, stack].filter(Boolean).join("\n")
  if (!combined) return null

  let location = ""
  if (raw.location?.file && raw.location?.line) {
    location = `${basenamePosix(raw.location.file)}:${raw.location.line}`
  } else {
    const specMatch = /(?:[/\\]|^)([^/\\:\s()]+\.spec\.ts:\d+)(?::\d+)?/.exec(stack || message)
    const tsMatch = specMatch ?? /(?:[/\\]|^)([^/\\:\s()]+\.ts:\d+)(?::\d+)?/.exec(stack || message)
    if (tsMatch) location = tsMatch[1]
  }
  return {
    text: combined,
    message: message || stack,
    location,
  }
}

function collectSpecsFromSuites(suites, parents = [], parentFile = "", acc = []) {
  for (const suite of suites ?? []) {
    const currentFile = suite.file || parentFile
    const nextParents = suite.title ? [...parents, suite.title] : parents
    for (const spec of suite.specs ?? []) {
      const specFile = spec.file || currentFile
      const tests = spec.tests ?? []
      const results = tests.flatMap((t) => t.results ?? [])
      const lastResult = results.at(-1)
      const errors = results
        .flatMap((r) => {
          const entries = Array.isArray(r.errors) && r.errors.length > 0 ? r.errors : r.error ? [r.error] : []
          return entries.map(normalizeErrorEntry)
        })
        .filter(Boolean)
      const status = lastResult?.status ?? "not-run"
      const durationMs = results.reduce((sum, r) => sum + (Number(r.duration) || 0), 0)
      const specCase = {
        file: specFile,
        title: spec.title,
        fullTitle: [...nextParents.filter((p) => !p.endsWith(".spec.ts")), spec.title].join(" › "),
        ok: Boolean(spec.ok) && status === "passed",
        status,
        durationMs,
        errors,
      }
      acc.push({
        ...specCase,
        observationOnly: isObservationOnlySpec(specCase),
        infraFailure: errors.some((e) => INFRA_ERROR_PATTERNS.some((pattern) => pattern.test(e.text))),
      })
    }
    collectSpecsFromSuites(suite.suites, nextParents, currentFile, acc)
  }
  return acc
}

function classifyOperation(title) {
  if (/reopening Obsidian on a running note without an ID/i.test(title)) return "2"
  if (/closing Obsidian right after stopping/i.test(title)) return "3"
  if (/force-killed right after stopping/i.test(title)) return "3 (強制終了・記録のみ)"
  if (/replacing a timed note inside Obsidian/i.test(title)) return "4 (中)"
  if (/replacing a timed note outside Obsidian/i.test(title)) return "4 (外)"
  if (/recipe checks and manual row order/i.test(title)) return "5"
  const op6 = /external slot and day comment written right after start.*\(run (\d+) of 3\)/i.exec(title)
  if (op6) return `6 (${op6[1]}/3)`
  const op7 = /renaming a replaced note without an ID.*\(run (\d+) of 3\)/i.exec(title)
  if (op7) return `7 (${op7[1]}/3)`
  if (/case-only rename/i.test(title)) return "7 (大小文字・記録のみ)"
  return "-"
}

function firstLineSummary(errors) {
  if (!errors || errors.length === 0) return ""
  const entry = typeof errors[0] === "string" ? { message: errors[0], location: "" } : errors[0]
  const first = String(entry.message ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0)
  const base = first ?? ""
  const withLoc =
    entry.location && !base.includes(entry.location) ? `[${entry.location}] ${base}` : base
  return withLoc.replace(/\|/g, "\\|").slice(0, 160)
}

function loadReportSummary(jsonPath) {
  if (!jsonPath || !fs.existsSync(jsonPath)) {
    return {
      exists: false,
      parseError: `Playwright JSON report was not produced: ${jsonPath}`,
      topErrors: [],
      cases: [],
    }
  }
  let report
  try {
    report = JSON.parse(fs.readFileSync(jsonPath, "utf8"))
  } catch (error) {
    return {
      exists: true,
      parseError: `Failed to parse Playwright JSON report ${jsonPath}: ${String(error)}`,
      topErrors: [],
      cases: [],
    }
  }
  const topErrors = (report.errors ?? []).map(normalizeErrorEntry).filter(Boolean)
  const cases = collectSpecsFromSuites(report.suites)
  return {
    exists: true,
    parseError: null,
    topErrors,
    cases,
  }
}

function evaluateSuiteGate(label, summary, expectedCount, mode, pwExitRaw) {
  const reasons = []
  const hasPwExit = pwExitRaw !== undefined && String(pwExitRaw).trim() !== ""
  const pwExit = hasPwExit ? Number(pwExitRaw) : NaN

  if (!summary.exists || summary.parseError) {
    reasons.push(`${label}: ${summary.parseError ?? "missing JSON report"}`)
    return { ok: false, reasons }
  }
  if (summary.topErrors.length > 0) {
    reasons.push(
      `${label}: top-level Playwright / global-setup errors (${summary.topErrors.length}): ${firstLineSummary(summary.topErrors)}`,
    )
  }
  if (summary.cases.length !== expectedCount) {
    reasons.push(`${label}: expected ${expectedCount} executed tests, but JSON report recorded ${summary.cases.length}`)
  }

  const unexecuted = summary.cases.filter(
    (c) => c.status === "skipped" || c.status === "not-run" || c.status === "interrupted",
  )
  if (unexecuted.length > 0) {
    reasons.push(
      `${label}: tests did not run to completion (${unexecuted.length}): ${unexecuted.map((c) => `${c.title} [${c.status}]`).join(", ")}`,
    )
  }

  const infraFailures = summary.cases.filter((c) => c.infraFailure)
  if (infraFailures.length > 0) {
    for (const fail of infraFailures) {
      reasons.push(`${label}: Obsidian launch / plugin load failure in "${fail.fullTitle}" -> ${firstLineSummary(fail.errors)}`)
    }
  }

  const observationFailures = summary.cases.filter((c) => !c.ok && c.observationOnly && !c.infraFailure)
  for (const obsFail of observationFailures) {
    console.log(
      `[tc554] (${label}) OBSERVATION FAIL (kept visible, excluded from gate): ${obsFail.fullTitle} -> ${firstLineSummary(obsFail.errors)}`,
    )
  }

  const requiredCases = summary.cases.filter((c) => !c.observationOnly)
  const requiredFailures = requiredCases.filter((c) => !c.ok)

  if (mode === "strict" && requiredFailures.length > 0) {
    for (const fail of requiredFailures) {
      reasons.push(`${label}: FAIL "${fail.fullTitle}" -> ${firstLineSummary(fail.errors)}`)
    }
  }

  const totalFailed = summary.cases.filter((c) => !c.ok).length
  const expectedPwExit = totalFailed === 0 ? 0 : 1
  if (reasons.length === 0 && (!Number.isInteger(pwExit) || pwExit !== expectedPwExit)) {
    reasons.push(
      `${label}: unexpected Playwright exit code ${String(pwExitRaw)} (expected ${expectedPwExit} for totalFailed=${totalFailed})`,
    )
  }

  const passed = summary.cases.filter((c) => c.ok).length
  console.log(
    `[tc554] evaluate (${label}, mode=${mode}): total=${summary.cases.length} passed=${passed} requiredFailed=${requiredFailures.length} observationFailed=${observationFailures.length} infraFailed=${infraFailures.length} pwExit=${pwExit}`,
  )

  return { ok: reasons.length === 0, reasons, requiredFailures, observationFailures, infraFailures }
}

function checkRun(jsonPath, expectedCountRaw, mode, pwExitRaw) {
  const expectedCount = Number(expectedCountRaw)
  if (!Number.isInteger(expectedCount) || expectedCount <= 0) {
    console.error(`Invalid expected test count: ${expectedCountRaw}`)
    process.exit(1)
  }
  const summary = loadReportSummary(jsonPath)
  const result = evaluateSuiteGate("run", summary, expectedCount, mode, pwExitRaw)
  if (!result.ok) {
    for (const reason of result.reasons) console.error(reason)
    process.exit(1)
  }
}

function checkComparison(productJsonPath, baselineJsonPath, expectedCountRaw, prodPwExitRaw, basePwExitRaw) {
  const expectedCount = Number(expectedCountRaw)
  if (!Number.isInteger(expectedCount) || expectedCount <= 0) {
    console.error(`Invalid expected test count: ${expectedCountRaw}`)
    process.exit(1)
  }
  const prodSummary = loadReportSummary(productJsonPath)
  const baseSummary = loadReportSummary(baselineJsonPath)

  // Product (`ac4c1e1b`) must pass every required test (excluding the 2 allowlisted
  // observation-only tests) and have zero launch/count/unexecuted errors.
  const prodEval = evaluateSuiteGate("product", prodSummary, expectedCount, "strict", prodPwExitRaw)
  // Baseline (`caf84845`) is allowed to fail assertions, but must still launch Obsidian
  // and execute every expected test without infrastructure errors.
  const baseEval = evaluateSuiteGate("caf84845", baseSummary, expectedCount, "baseline", basePwExitRaw)

  const allReasons = [...prodEval.reasons, ...baseEval.reasons]
  if (allReasons.length > 0) {
    console.error("[tc554] Comparison job gate failed after rendering comparison table:")
    for (const reason of allReasons) console.error(`- ${reason}`)
    process.exit(1)
  }
}

function readJsonLines(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return []
  return fs
    .readFileSync(filePath, "utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => {
      try {
        return JSON.parse(line)
      } catch {
        return null
      }
    })
    .filter(Boolean)
}

function formatCellStatus(specCase) {
  if (!specCase) return "MISSING (起動の失敗)"
  if (specCase.ok) return "PASS"
  if (specCase.infraFailure) return "FAIL (起動の失敗)"
  return `FAIL (${specCase.status})`
}

function renderTable(productJsonPath, baselineJsonPath, observationsPath, productSha, baselineSha, outMdPath, outJsonPath) {
  const prodSummary = loadReportSummary(productJsonPath)
  const baseSummary = loadReportSummary(baselineJsonPath)
  const productByTitle = new Map(prodSummary.cases.map((c) => [c.fullTitle, c]))
  const baselineByTitle = new Map(baseSummary.cases.map((c) => [c.fullTitle, c]))
  const orderedTitles = [
    ...prodSummary.cases.map((c) => c.fullTitle),
    ...baseSummary.cases.map((c) => c.fullTitle).filter((t) => !productByTitle.has(t)),
  ]
  const observations = readJsonLines(observationsPath)

  const skippedByTest = new Map()
  for (const entry of observations) {
    if (entry.kind === "skipped-task-id-check" && entry.test && entry.check) {
      const set = skippedByTest.get(entry.test) ?? new Set()
      set.add(String(entry.check))
      skippedByTest.set(entry.test, set)
    }
  }

  const rows = orderedTitles.map((fullTitle) => {
    const prod = productByTitle.get(fullTitle) ?? null
    const base = baselineByTitle.get(fullTitle) ?? null
    const exemplar = prod ?? base
    const title = exemplar?.title ?? fullTitle
    const op = classifyOperation(title)
    const observationOnly = Boolean(exemplar?.observationOnly)
    const skippedChecks = [...(skippedByTest.get(title) ?? [])]
    const anyInfra = Boolean(!prod || !base || prod.infraFailure || base.infraFailure)

    let verdict = ""
    if (anyInfra) {
      verdict = "起動の失敗"
    } else if (observationOnly) {
      verdict = prod.ok && base.ok ? "記録のみ" : "記録のみ（合否対象外）"
    } else if (prod.ok && !base.ok) {
      verdict = "この版で解消"
    } else if (prod.ok && base.ok) {
      verdict = "両方合格"
    } else if (!prod.ok && base.ok) {
      verdict = "後退の疑い"
    } else {
      verdict = "両方失敗（前からある問題か要確認）"
    }

    return {
      op,
      title,
      fullTitle,
      observationOnly,
      productStatus: formatCellStatus(prod),
      productOk: Boolean(prod?.ok),
      productInfraFailure: Boolean(!prod || prod.infraFailure),
      productError: prod ? firstLineSummary(prod.errors) : prodSummary.parseError ?? "not executed",
      baselineStatus: formatCellStatus(base),
      baselineOk: Boolean(base?.ok),
      baselineInfraFailure: Boolean(!base || base.infraFailure),
      baselineError: base ? firstLineSummary(base.errors) : baseSummary.parseError ?? "not executed",
      verdict,
      skippedTaskIdChecks: skippedChecks,
    }
  })

  const shortProd = productSha.slice(0, 8)
  const shortBase = baselineSha.slice(0, 8)
  const lines = [
    `# 操作2〜7 比較結果（\`${shortProd}\` vs \`${shortBase}\`）`,
    "",
    `- 確かめる版：\`${productSha}\``,
    `- 比べる版：\`${baselineSha}\``,
    `- 比較条件：両版とも \`TC554_SKIP_TASK_ID_CHECKS=1\`（ノートへの \`taskId\` 自動付与に関する確認のみを除外し、行の数と保存された記録を同一条件で比較）`,
  ]

  const topNotices = [
    ...(prodSummary.parseError ? [`\`${shortProd}\`: ${prodSummary.parseError}`] : []),
    ...prodSummary.topErrors.map((e) => `\`${shortProd}\`: ${firstLineSummary([e])}`),
    ...(baseSummary.parseError ? [`\`${shortBase}\`: ${baseSummary.parseError}`] : []),
    ...baseSummary.topErrors.map((e) => `\`${shortBase}\`: ${firstLineSummary([e])}`),
  ]
  if (topNotices.length > 0) {
    lines.push("", "## 起動・全体エラー", "")
    for (const notice of topNotices) lines.push(`- ${notice}`)
  }

  lines.push(
    "",
    `| 操作 | 試験 | \`${shortProd}\` | \`${shortBase}\` | 判定 | 外した \`taskId\` 確認 / 失敗箇所 |`,
    "|---|---|---|---|---|---|",
  )

  for (const r of rows) {
    const notes = []
    if (r.skippedTaskIdChecks.length > 0) {
      notes.push(`除外: ${r.skippedTaskIdChecks.join("; ")}`)
    }
    if (!r.productOk && r.productError) {
      notes.push(`${shortProd}: ${r.productError}`)
    }
    if (!r.baselineOk && r.baselineError) {
      notes.push(`${shortBase}: ${r.baselineError}`)
    }
    lines.push(
      `| ${r.op} | ${r.title.replace(/\|/g, "\\|")} | ${r.productStatus} | ${r.baselineStatus} | ${r.verdict} | ${notes.join(" / ") || "-"} |`,
    )
  }

  const renameObs = observations.filter((o) => o.op === 7)
  if (renameObs.length > 0) {
    lines.push("", "## 操作7 の追加記録（合否には不使用）", "")
    for (const obs of renameObs) {
      const edition = obs.commit ? `\`${String(obs.commit).slice(0, 8)}\` ` : ""
      lines.push(`- ${edition}\`${obs.name ?? obs.variant ?? "op7"}\`: \`${JSON.stringify(obs)}\``)
    }
  }

  const beforeUnloadObs = observations.filter((o) => o.kind === "stripped-chromium-beforeunload")
  if (beforeUnloadObs.length > 0) {
    lines.push("", "## 除外した Chromium `beforeunload` 通知の回数", "")
    for (const obs of beforeUnloadObs) {
      const edition = obs.commit ? `\`${String(obs.commit).slice(0, 8)}\` ` : ""
      lines.push(`- ${edition}${obs.test ?? "(unknown test)"}: ${obs.strippedCount}回`)
    }
  }

  fs.mkdirSync(path.dirname(outMdPath), { recursive: true })
  fs.writeFileSync(outMdPath, `${lines.join("\n")}\n`)
  fs.writeFileSync(
    outJsonPath,
    JSON.stringify({ productSha, baselineSha, total: rows.length, rows }, null, 2),
  )
  console.log(lines.join("\n"))
}

function collectVaultsAndReports(e2eResultsDir, destDir) {
  if (!fs.existsSync(e2eResultsDir)) return
  fs.mkdirSync(destDir, { recursive: true })

  const reportDir = path.join(e2eResultsDir, "report")
  if (fs.existsSync(reportDir)) {
    fs.cpSync(reportDir, path.join(destDir, "html-report"), { recursive: true })
  }

  const outputDir = path.join(e2eResultsDir, "output")
  if (!fs.existsSync(outputDir)) return

  const outDest = path.join(destDir, "test-outputs")
  fs.mkdirSync(outDest, { recursive: true })

  for (const entry of fs.readdirSync(outputDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const srcTestDir = path.join(outputDir, entry.name)
    const dstTestDir = path.join(outDest, entry.name)
    fs.mkdirSync(dstTestDir, { recursive: true })

    for (const child of fs.readdirSync(srcTestDir, { withFileTypes: true })) {
      // Skip `home` and `run/config` (Chromium caches and 28MB app.asar links),
      // while keeping `run/vault` (every note and JSON file in the vault) and
      // Playwright attachments / error-context.md / screenshots.
      if (child.name === "home") continue
      if (child.name === "run" && child.isDirectory()) {
        const vaultSrc = path.join(srcTestDir, "run", "vault")
        if (fs.existsSync(vaultSrc)) {
          fs.cpSync(vaultSrc, path.join(dstTestDir, "vault"), { recursive: true })
        }
        continue
      }
      fs.cpSync(path.join(srcTestDir, child.name), path.join(dstTestDir, child.name), {
        recursive: true,
      })
    }
  }
}

function collectHomeVariants(rawVariants) {
  const set = new Set(rawVariants.filter(Boolean))
  for (const candidate of [...set, os.homedir(), os.userInfo().homedir]) {
    if (!candidate) continue
    set.add(candidate)
    set.add(candidate.replace(/\\/g, "/"))
    try {
      const real = fs.realpathSync(candidate)
      set.add(real)
      set.add(real.replace(/\\/g, "/"))
    } catch {
      // ignore non-existent variant
    }
  }
  return [...set].filter((v) => v && v.length > 1).sort((a, b) => b.length - a.length)
}

function scrubTextWithVariants(text, variants) {
  let out = text
  for (const v of variants) {
    out = out.split(v).join("<HOME>")
  }
  return out
}

function scrubFile(srcPath, dstPath, rawVariants) {
  if (!srcPath || !fs.existsSync(srcPath)) return
  const variants = collectHomeVariants(rawVariants)
  const cleaned = scrubTextWithVariants(fs.readFileSync(srcPath, "utf8"), variants)
  fs.mkdirSync(path.dirname(dstPath), { recursive: true })
  fs.writeFileSync(dstPath, cleaned)
}

function streamScrub(dstPath, rawVariants) {
  fs.mkdirSync(path.dirname(dstPath), { recursive: true })
  const fd = fs.openSync(dstPath, "w")
  const variants = collectHomeVariants(rawVariants)
  let carry = ""
  let closed = false

  const flushTail = () => {
    if (closed) return
    closed = true
    if (carry.length > 0) {
      const cleaned = scrubTextWithVariants(carry, variants)
      fs.writeSync(fd, cleaned)
      process.stdout.write(cleaned)
      carry = ""
    }
    try {
      fs.closeSync(fd)
    } catch {
      // already closed
    }
  }

  process.stdin.setEncoding("utf8")
  process.stdin.on("data", (chunk) => {
    carry += chunk
    const parts = carry.split("\n")
    carry = parts.pop() ?? ""
    if (parts.length > 0) {
      const block = `${parts.map((line) => scrubTextWithVariants(line, variants)).join("\n")}\n`
      fs.writeSync(fd, block)
      process.stdout.write(block)
    }
  })
  process.stdin.on("end", flushTail)
  process.on("SIGINT", () => {
    flushTail()
    process.exit(130)
  })
  process.on("SIGTERM", () => {
    flushTail()
    process.exit(143)
  })
}

const [, , command, ...rest] = process.argv
if (command === "check-run") {
  checkRun(rest[0], rest[1], rest[2] ?? "strict", rest[3])
} else if (command === "check-comparison") {
  checkComparison(rest[0], rest[1], rest[2], rest[3], rest[4])
} else if (command === "render-table") {
  renderTable(rest[0], rest[1], rest[2], rest[3], rest[4], rest[5], rest[6])
} else if (command === "collect-vaults") {
  collectVaultsAndReports(rest[0], rest[1])
} else if (command === "scrub-file") {
  scrubFile(rest[0], rest[1], rest.slice(2))
} else if (command === "stream-scrub") {
  streamScrub(rest[0], rest.slice(1))
} else {
  console.error(`Unknown command: ${command}`)
  process.exit(1)
}
