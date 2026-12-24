import fs from "node:fs"
import { expect, test } from "../fixtures"
import { PLUGIN_ID, enableAiTasks, openTaskChute, writeNodeCli } from "../helpers/aiTask"

// Measuring only, on ci/lev-749-terminal-tabs. Copied into the tests of each version. A program
// counts in a terminal of TaskChute while the settings open and close: does all of it arrive?

interface Manager {
  startShellSession(options: { name?: string; cols?: number; rows?: number }): { id: string }
  onTerminalData(runId: string, listener: (chunk: string) => void): () => void
  sendTerminalInput(runId: string, data: string): void
  settleShellSessionSupport(): Promise<void>
}
declare global {
  interface Window { lev749Out?: string }
}
const LAST = 400

for (const settings of [true, false]) {
  test(`terminal: a program counts, settings ${settings ? "open and close" : "stay closed"}`, async ({ obsidian, home }) => {
    test.setTimeout(120_000)
    const { page, errors } = obsidian
    await enableAiTasks(page, writeNodeCli(home!, "claude", "setTimeout(() => {}, 600000)"))
    await openTaskChute(page)
    const program = writeNodeCli(home!, "count", `let i = 0; const t = setInterval(() => { process.stdout.write("n" + ++i + ","); if (i === ${LAST}) { clearInterval(t); console.log("END") } }, 15)`)
    const run = await page.evaluate(async (id) => {
      const manager = (window.app.plugins.plugins[id] as { aiTaskManager: Manager }).aiTaskManager
      await manager.settleShellSessionSupport()
      const { id: runId } = manager.startShellSession({ name: "Terminal", cols: 100, rows: 30 })
      window.lev749Out = ""
      manager.onTerminalData(runId, (chunk) => { window.lev749Out += chunk })
      return runId
    }, PLUGIN_ID)
    const out = () => page.evaluate(() => window.lev749Out ?? "")
    await expect.poll(out, { timeout: 20_000 }).toMatch(/\S/)
    await page.waitForTimeout(1_000)
    await page.evaluate(([id, runId, text]) => {
      (window.app.plugins.plugins[id] as { aiTaskManager: Manager }).aiTaskManager.sendTerminalInput(runId, text)
    }, [PLUGIN_ID, run, `${program}\r`] as const)
    await expect.poll(out).toContain("n5,")
    let closes = 0
    const until = Date.now() + 12_000
    while (settings && Date.now() < until && !(await out()).includes(`n${LAST},`)) {
      const opened = page.context().waitForEvent("page", { timeout: 3_000 }).catch(() => null)
      await page.evaluate(() => window.app.setting.open())
      const own = await opened
      await page.waitForTimeout(150)
      const closed = own?.waitForEvent("close", { timeout: 5_000 }).catch(() => undefined)
      await page.evaluate(() => window.app.setting.close())
      await closed
      closes++
    }
    await page.waitForTimeout(settings ? 3_000 : 10_000)
    const text = (await out()).replace(/\s+/g, "")
    const lost: number[] = []
    for (let i = 1; i <= LAST; i++) if (!text.includes(`n${i},`)) lost.push(i)
    const result = {
      product: process.env.LEV749_SHA, obsidian: process.env.TASKCHUTE_E2E_OBSIDIAN_VERSION ?? "1.13.7", what: "terminal", settings, closes, lost,
      illegalAccess: errors.filter((e) => e.includes("illegal access")).length,
      otherErrors: [...new Set(errors.filter((e) => !e.includes("illegal access")))],
    }
    fs.appendFileSync(`${process.env.PROOF}/harm.jsonl`, `${JSON.stringify(result)}\n`)
    errors.length = 0
  })
}
