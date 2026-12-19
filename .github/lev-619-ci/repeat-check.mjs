// Counts the passed and failed runs of the repeated test in a Playwright list log.
import fs from "node:fs"

const [logPath, repeats] = process.argv.slice(2)
const Q = "a month file emptied to 0 bytes, two earlier dates looked at in the Log, then saved and backed up past the retention, can still be restored from a set from before"
let passed = 0
let failed = 0
for (const line of fs.readFileSync(logPath, "utf8").split("\n")) {
  const match = /^\s+([✓✘])\s+\d+ .* › ([^›]+?) \(\d+(?:\.\d+)?m?s\)\s*$/u.exec(line)
  if (!match || !match[2].includes(Q)) continue
  if (match[1] === "✓") passed += 1
  else failed += 1
}
const refused = (fs.readFileSync(logPath, "utf8").match(/Skipped saving the day state/gu) ?? []).length
console.log(`runs ${repeats}: passed ${passed}, failed ${failed}, "Skipped saving" in the log ${refused}`)
process.exit(passed === Number(repeats) && failed === 0 ? 0 : 1)
