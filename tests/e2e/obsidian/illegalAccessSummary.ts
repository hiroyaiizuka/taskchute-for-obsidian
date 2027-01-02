import fs from "node:fs"
import os from "node:os"
import path from "node:path"

// How often Obsidian's own "illegal access" (see illegalAccess.ts) was let through, shown at the end
// of every run. Not a reporter: `--reporter` on the command line replaces those of the config.

/** A file with the name of a test on a line for each time. The workers inherit the variable. */
const LOG_VARIABLE = "TASKCHUTE_E2E_ILLEGAL_ACCESS_LOG"
const HEADING = "illegal access（設定の窓を閉じた直後、Linux）"

/** Called in a worker. Never throws: the count must not change how a test ends. */
export function noteIllegalAccess(titlePath: readonly string[]): void {
  try {
    fs.appendFileSync(process.env[LOG_VARIABLE] ?? "", `${JSON.stringify(titlePath.join(" › "))}\n`)
  } catch (error) {
    console.warn(`An "illegal access" is missing from the count: ${String(error)}`)
  }
}

function summaryOf(log: string): string {
  const times = new Map<string, number>()
  const titles = fs.readFileSync(log, "utf8").split("\n").filter(Boolean)
  for (const line of titles) {
    const title = JSON.parse(line) as string
    times.set(title, (times.get(title) ?? 0) + 1)
  }
  return [`${HEADING}：${titles.length}件`, ...Array.from(times, ([title, n]) => `- ${title}：${n}件`)].join("\n")
}

/** Called once, before the tests. Prints as the process ends, after what any reporter has to say. */
export function summarizeIllegalAccessAtExit(): void {
  let log = ""
  try {
    log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "taskchute-e2e-")), "illegal-access.jsonl")
    fs.writeFileSync(log, "")
  } catch {
    // Reading it back says why there is no count.
  }
  process.env[LOG_VARIABLE] = log
  process.once("exit", () => {
    let summary: string
    try {
      summary = summaryOf(log)
    } catch (error) {
      summary = `${HEADING}：数えられませんでした（${String(error)}）`
    }
    console.log(`\n${summary}`)
    try {
      if (log) fs.rmSync(path.dirname(log), { recursive: true, force: true })
    } catch {
      // A small folder left under os.tmpdir() harms nothing.
    }
    if (!process.env.GITHUB_STEP_SUMMARY) return
    try {
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n\n`)
    } catch (error) {
      console.warn(`The count did not reach the job summary: ${String(error)}`)
    }
  })
}
