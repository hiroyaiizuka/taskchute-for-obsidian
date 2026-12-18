import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import type { ObsidianSession } from "../../obsidian/launch"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, writeNodeCli } from "../../helpers/aiTask"

// LEV-595: Obsidian killed a moment after a terminal AI started. localStorage
// reaches the disk seconds after it is written, so before the fix the next
// start had no record of the terminal: no tab, the run ledger said
// interrupted, and starting the task again ran a second AI beside the first.
// The same scene ran 24 times between 0 and 4 seconds in CI; these are two.
const TASK = `${TASK_FOLDER}/Crash.md`

test.use({
  seedVault: {
    [TASK]: "---\ntags:\n  - task\ntaskId: tc-e2e-crash\nai_task: true\nai_task_host: claude\n---\n\n## Prompt\n\nwork\n",
  },
})

interface Manager {
  startRun(file: unknown, options: { mode: string }): Promise<{ id: string }>
  getRun(id: string): { status: string } | undefined
  sendTerminalInput(id: string, data: string): void
}

const manager = (page: Page, call: string, ...args: unknown[]) =>
  page.evaluate(
    async ([id, name, file, rest]) => {
      const aiTaskManager = (window.app.plugins.plugins[id] as { aiTaskManager: Manager }).aiTaskManager
      const vault = window.app.vault as unknown as { getAbstractFileByPath(path: string): unknown }
      switch (name) {
        case "start":
          return (await aiTaskManager.startRun(vault.getAbstractFileByPath(file), { mode: "terminal" })).id
        case "startAgain":
          return aiTaskManager.startRun(vault.getAbstractFileByPath(file), { mode: "terminal" }).then(
            () => "started",
            (error: Error) => error.name,
          )
        case "status":
          return aiTaskManager.getRun(rest[0] as string)?.status ?? null
        default:
          aiTaskManager.sendTerminalInput(rest[0] as string, rest[1] as string)
          return null
      }
    },
    [PLUGIN_ID, call, TASK, args] as const,
  )

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** What the run ledger says of a run, read as another program reads it. */
function ledgerStatus(home: string, vaultDir: string, runId: string): string | undefined {
  const mark = crypto.createHash("sha256").update(fs.realpathSync.native(vaultDir).normalize("NFC"), "utf8").digest("hex").slice(0, 24)
  try {
    const ledger = JSON.parse(fs.readFileSync(path.join(home, ".taskchute", "runtime", `${mark}.json`), "utf8")) as {
      runs: Array<{ runId: string; status: string }>
    }
    return ledger.runs.find((run) => run.runId === runId)?.status
  } catch {
    return undefined
  }
}

test.describe("Get a terminal AI back after Obsidian is killed", () => {
  for (const seconds of [0, 2]) {
    test(`a terminal AI started ${seconds} seconds before Obsidian is killed is back after reopening, and takes input`, async ({ obsidian, home }, testInfo) => {
      test.setTimeout(150_000)
      const bin = testInfo.outputPath("bin")
      // Writes its pid, and every input it reads, under its run id.
      const cli = writeNodeCli(bin, "claude", [
        `const fs = require("node:fs")`,
        `const run = process.env.TCO_RUN_ID`,
        `fs.writeFileSync(__dirname + "/pid-" + run, String(process.pid))`,
        `process.stdin.on("data", (data) => fs.appendFileSync(__dirname + "/input-" + run, data))`,
        `setInterval(() => undefined, 1000)`,
      ].join("\n"))
      const pidFile = (id: string) => path.join(bin, `pid-${id}`)
      const inputOf = (id: string) => (fs.existsSync(path.join(bin, `input-${id}`)) ? fs.readFileSync(path.join(bin, `input-${id}`), "utf8") : "")

      await enableAiTasks(obsidian.page, cli, "terminal")
      await obsidian.page.waitForFunction((file) => {
        const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: { ai_task?: unknown } } | null } }
        return app.metadataCache.getCache(file)?.frontmatter?.ai_task === true
      }, TASK)
      const id =(await manager(obsidian.page, "start")) as string
      await expect.poll(() => fs.existsSync(pidFile(id)), { timeout: 30_000, intervals: [10] }).toBe(true)
      const pid = Number(fs.readFileSync(pidFile(id), "utf8"))
      await new Promise((resolve) => setTimeout(resolve, seconds * 1_000))
      await obsidian.crash()

      let again: ObsidianSession | undefined
      try {
        again = await obsidian.reopen()
        const { page } = again
        await enableAiTasks(page, cli, "terminal")
        await expect.poll(() => manager(page, "status", id), { timeout: 15_000 }).toBe("running")
        await openTaskChute(page)
        await expect(page.locator(`.ai-run-pane__tab[data-run-id="${id}"]`)).toHaveCount(1)

        await manager(page, "send", id, "still there?\r")
        await expect.poll(() => inputOf(id), { timeout: 10_000 }).toContain("still there?")
        expect(isAlive(pid)).toBe(true)
        expect(fs.readFileSync(pidFile(id), "utf8")).toBe(String(pid))

        expect(await manager(page, "startAgain")).toBe("AiRunAlreadyActiveError")
        expect(fs.readdirSync(bin).filter((name) => name.startsWith("pid-"))).toEqual([`pid-${id}`])
        await expect.poll(() => ledgerStatus(home!, obsidian.vaultDir, id), { timeout: 15_000 }).toBe("running")
        expect(again.errors, "console errors after reopening").toEqual([])
      } finally {
        await again?.close()
        if (isAlive(pid)) process.kill(pid, "SIGKILL")
      }
    })
  }
})
