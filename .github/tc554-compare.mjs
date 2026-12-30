import fs from "node:fs"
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

function stripAnsi(text) {
  return String(text ?? "").replace(/\u001b\[[0-9;]*m/g, "")
}

function collectSpecsFromSuites(suites, parents = [], acc = []) {
  for (const suite of suites ?? []) {
    const nextParents = suite.title ? [...parents, suite.title] : parents
    for (const spec of suite.specs ?? []) {
      const tests = spec.tests ?? []
      const results = tests.flatMap((t) => t.results ?? [])
      const lastResult = results.at(-1)
      const errors = results
        .flatMap((r) => [
          ...(r.errors ?? []).map((e) => stripAnsi(e.message || e.stack || "")),
          r.error ? stripAnsi(r.error.message || r.error.stack || "") : "",
        ])
        .filter(Boolean)
      const status = lastResult?.status ?? (spec.ok ? "passed" : "not-run")
      const durationMs = results.reduce((sum, r) => sum + (Number(r.duration) || 0), 0)
      acc.push({
        file: suite.file || spec.file || "",
        title: spec.title,
        fullTitle: [...nextParents.filter((p) => !p.endsWith(".spec.ts")), spec.title].join(" › "),
        ok: Boolean(spec.ok) && status === "passed",
        status,
        durationMs,
        errors,
      })
    }
    collectSpecsFromSuites(suite.suites, nextParents, acc)
  }
  return acc
}

function classifyOperation(title) {
  if (/reopening Obsidian on a running note without an ID/i.test(title)) return "2"
  if (/closing Obsidian right after stopping/i.test(title)) return "3"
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
  const first = errors[0]
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0)
  return (first ?? "").replace(/\|/g, "\\|").slice(0, 140)
}

function checkRun(jsonPath, expectedCountRaw, mode) {
  const expectedCount = Number(expectedCountRaw)
  if (!Number.isInteger(expectedCount) || expectedCount <= 0) {
    console.error(`Invalid expected test count: ${expectedCountRaw}`)
    process.exit(1)
  }
  if (!fs.existsSync(jsonPath)) {
    console.error(`Playwright JSON report was not produced: ${jsonPath}`)
    process.exit(1)
  }
  const report = JSON.parse(fs.readFileSync(jsonPath, "utf8"))
  const topErrors = (report.errors ?? []).map((e) => stripAnsi(e.message || e.stack || "")).filter(Boolean)
  if (topErrors.length > 0) {
    console.error(`Top-level Playwright / global-setup errors (${topErrors.length}):\n${topErrors.join("\n")}`)
    process.exit(1)
  }

  const cases = collectSpecsFromSuites(report.suites)
  if (cases.length !== expectedCount) {
    console.error(`Expected ${expectedCount} executed tests, but JSON report recorded ${cases.length}.`)
    process.exit(1)
  }

  const unexecuted = cases.filter((c) => c.status === "skipped" || c.status === "not-run" || c.status === "interrupted")
  if (unexecuted.length > 0) {
    console.error(
      `Tests did not run to completion (${unexecuted.length}): ${unexecuted.map((c) => `${c.title} [${c.status}]`).join(", ")}`,
    )
    process.exit(1)
  }

  const infraFailures = cases.filter((c) =>
    c.errors.some((msg) => INFRA_ERROR_PATTERNS.some((pattern) => pattern.test(msg))),
  )
  if (infraFailures.length > 0) {
    console.error("Obsidian launch / plugin load infrastructure failure detected:")
    for (const fail of infraFailures) {
      console.error(`- ${fail.fullTitle}: ${firstLineSummary(fail.errors)}`)
    }
    process.exit(1)
  }

  const passed = cases.filter((c) => c.ok).length
  const failed = cases.length - passed
  console.log(`[tc554] check-run (${mode}): total=${cases.length} passed=${passed} failed=${failed}`)

  if (mode === "strict" && failed > 0) {
    for (const fail of cases.filter((c) => !c.ok)) {
      console.error(`FAIL: ${fail.fullTitle} -> ${firstLineSummary(fail.errors)}`)
    }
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

function renderTable(productJsonPath, baselineJsonPath, observationsPath, productSha, baselineSha, outMdPath, outJsonPath) {
  const productReport = JSON.parse(fs.readFileSync(productJsonPath, "utf8"))
  const baselineReport = JSON.parse(fs.readFileSync(baselineJsonPath, "utf8"))
  const productCases = collectSpecsFromSuites(productReport.suites)
  const baselineCases = collectSpecsFromSuites(baselineReport.suites)
  const baselineByTitle = new Map(baselineCases.map((c) => [c.fullTitle, c]))
  const observations = readJsonLines(observationsPath)

  const skippedByTest = new Map()
  for (const entry of observations) {
    if (entry.kind === "skipped-task-id-check" && entry.test && entry.check) {
      const set = skippedByTest.get(entry.test) ?? new Set()
      set.add(String(entry.check))
      skippedByTest.set(entry.test, set)
    }
  }

  const rows = productCases.map((prod) => {
    const base = baselineByTitle.get(prod.fullTitle)
    const op = classifyOperation(prod.title)
    const isObservationOnly = /記録のみ/.test(op)
    const skippedChecks = [...(skippedByTest.get(prod.title) ?? [])]
    let verdict = ""
    if (isObservationOnly) {
      verdict = "記録のみ"
    } else if (prod.ok && base && !base.ok) {
      verdict = "この版で解消"
    } else if (prod.ok && base?.ok) {
      verdict = "両方合格"
    } else if (!prod.ok && base?.ok) {
      verdict = "後退の疑い"
    } else {
      verdict = "両方失敗（前からある問題か要確認）"
    }
    return {
      op,
      title: prod.title,
      fullTitle: prod.fullTitle,
      productStatus: prod.ok ? "PASS" : `FAIL (${prod.status})`,
      productOk: prod.ok,
      productError: firstLineSummary(prod.errors),
      baselineStatus: base ? (base.ok ? "PASS" : `FAIL (${base.status})`) : "MISSING",
      baselineOk: Boolean(base?.ok),
      baselineError: base ? firstLineSummary(base.errors) : "not found",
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
    "",
    `| 操作 | 試験 | \`${shortProd}\` | \`${shortBase}\` | 判定 | 外した \`taskId\` 確認 / 失敗箇所 |`,
    "|---|---|---|---|---|---|",
  ]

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
      lines.push(`- \`${obs.name ?? obs.variant ?? "op7"}\`: \`${JSON.stringify(obs)}\``)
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

const [, , command, ...rest] = process.argv
if (command === "check-run") {
  checkRun(rest[0], rest[1], rest[2] ?? "strict")
} else if (command === "render-table") {
  renderTable(rest[0], rest[1], rest[2], rest[3], rest[4], rest[5], rest[6])
} else if (command === "collect-vaults") {
  collectVaultsAndReports(rest[0], rest[1])
} else {
  console.error(`Unknown command: ${command}`)
  process.exit(1)
}
