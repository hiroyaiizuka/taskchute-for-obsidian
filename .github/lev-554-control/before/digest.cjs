const fs = require("node:fs")

// build: condense one scope's Playwright report and its CHECK lines into a text.
// emit:  print a slice of that text as run annotations, the only part of a
//        run that can be read without signing in.
const [mode, ...rest] = process.argv.slice(2)
const EXPECTED = { terminal: 12, conversation: 12, ids: 6, config: 80, "startup-pr": 40, "startup-older": 40, "startup-reload": 40, "terminal-stopped": 3, updater: 5, broken: 2, shipped: 7, "shipped-ids": 1, probe: 3, "overlap-booked-fixed": 46, "overlap-booked-control": 20, "overlap-underway-fixed": 66, "overlap-underway-control": 30, "overlap-none-fixed": 20, "overlap-none-control": 20, screen: 17, shots: 17 }
const plain = (text) => String(text ?? "").replace(/\u001b\[[0-9;]*m/g, "")

if (mode === "build") {
  const [resultsPath, scope, logPath, outPath] = rest
  const lines = []
  let ok = true
  let report = null
  try {
    report = JSON.parse(fs.readFileSync(resultsPath, "utf8"))
  } catch (error) {
    lines.push(`NO REPORT ${scope}: ${plain(error.message).slice(0, 200)}`)
    ok = false
  }
  const log = fs.existsSync(logPath) ? plain(fs.readFileSync(logPath, "utf8")) : ""
  if (report) {
    const counts = report.stats
    lines.push(
      `SUMMARY ${scope} passed ${counts.expected} failed ${counts.unexpected} skipped ${counts.skipped} flaky ${counts.flaky} setup-failures ${report.errors.length} seconds ${Math.round(counts.duration / 1000)}`,
    )
    if (counts.unexpected || counts.flaky || counts.skipped || report.errors.length || !counts.expected) ok = false
    if (EXPECTED[scope] !== undefined && counts.expected !== EXPECTED[scope]) ok = false
    for (const error of report.errors) lines.push(`SETUP ${plain(error.message).split("\n").slice(0, 4).join(" | ").slice(0, 600)}`)
    const visit = (node) => {
      for (const spec of node.specs || []) {
        for (const test of spec.tests) {
          const last = test.results[test.results.length - 1]
          lines.push(`TEST ${test.status} ${Math.round((last?.duration ?? 0) / 1000)}s ${spec.title}`)
          if (test.status === "expected") continue
          for (const result of test.results) {
            for (const error of result.errors) {
              const where = error.location ? ` @${String(error.location.file).split("/").pop()}:${error.location.line}` : ""
              lines.push(`  ERROR${where} ${plain(error.message).split("\n").filter(Boolean).slice(0, 14).join(" | ").slice(0, 1400)}`)
            }
          }
        }
      }
      for (const child of node.suites || []) visit(child)
    }
    visit(report)
  }
  for (const line of log.split("\n")) if (line.startsWith("CHECK ")) lines.push(line.slice(0, 8000))
  if (!report) for (const line of log.split("\n").slice(-25)) lines.push(`LOG ${line.slice(0, 300)}`)
  fs.writeFileSync(outPath, lines.join("\n") + "\n")
  process.exitCode = ok ? 0 : 1
} else if (mode === "emit") {
  const [digestPath, scope, step, perStep, size] = rest
  const text = fs.existsSync(digestPath) ? fs.readFileSync(digestPath, "utf8") : `NO DIGEST ${scope}\n`
  const limit = Number(size)
  const chunks = []
  let current = ""
  for (const line of text.split("\n")) {
    for (let offset = 0; offset < Math.max(line.length, 1); offset += limit - 1) {
      const piece = line.slice(offset, offset + limit - 1)
      if (current.length + piece.length + 1 > limit) {
        chunks.push(current)
        current = ""
      }
      current += piece + "\n"
    }
  }
  if (current.trim()) chunks.push(current)
  const first = Number(step) * Number(perStep)
  const escape = (value) => value.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A")
  chunks.slice(first, first + Number(perStep)).forEach((chunk, index) => {
    const number = String(first + index + 1).padStart(2, "0")
    console.log(`::notice title=update check ${scope} ${number} of ${String(chunks.length).padStart(2, "0")}::${escape(chunk.trimEnd())}`)
  })
} else {
  process.exitCode = 2
}
