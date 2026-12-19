import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks, openTaskChute, writeFakeClaude, writeNodeCli } from "../../helpers/aiTask"

// LEV-600: a session started with a name (brainstorming a goal or a project,
// resuming a conversation) keeps that name in the AI pane's row and tab while
// the agent runs, and after a reload. What the agent calls its terminal is in
// the tooltip. Before, the row and tab took the agent's name ("Antigravity").
// The goal and project entry points pass their names through the same
// startAgentSession call made here; unit tests check the name each passes.
test.use({ isolatedHome: true })

const SESSION_NAME = "プロジェクトの壁打ち：新LP"

interface ManagerHandle {
  settleSessionResumeSupport(): Promise<void>
  startAgentSession(options: {
    host: string
    cwd: string
    name: string
    prompt: string
    cols?: number
    rows?: number
  }): Promise<{ id: string }>
  getRun(runId: string): { status: string; terminalLabel?: string } | undefined
  disposeAndWait(): Promise<void>
}

/** A stand-in for Antigravity's `agy`: names its terminal, then waits. */
function writeFakeAgy(dir: string): string {
  return writeNodeCli(
    dir,
    "agy",
    [
      'process.stdout.write("\\u001b]0;Antigravity\\u0007")',
      'process.stdout.write("Fake Antigravity is listening\\r\\n")',
      "setInterval(() => {}, 1_000)",
    ].join("\n"),
  )
}

async function startNamedSession(page: Page): Promise<string> {
  return page.evaluate(
    async ([id, name]) => {
      const manager = (window.app.plugins.plugins[id] as { aiTaskManager: ManagerHandle }).aiTaskManager
      await manager.settleSessionResumeSupport()
      const cwd = (window.app.vault.adapter as unknown as { getBasePath(): string }).getBasePath()
      const record = await manager.startAgentSession({ host: "antigravity", cwd, name, prompt: "go", cols: 100, rows: 30 })
      return record.id
    },
    [PLUGIN_ID, SESSION_NAME] as const,
  )
}

async function runOf(page: Page, runId: string): Promise<{ status: string; terminalLabel?: string } | null> {
  return page.evaluate(
    ([id, run]) => {
      const manager = (window.app.plugins.plugins[id] as { aiTaskManager?: ManagerHandle }).aiTaskManager
      const record = manager?.getRun(run)
      return record ? { status: record.status, terminalLabel: record.terminalLabel } : null
    },
    [PLUGIN_ID, runId] as const,
  )
}

async function setAgyPath(page: Page, agy: string): Promise<void> {
  await page.evaluate(
    ([id, bin]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.aiTaskAntigravityPath = bin
    },
    [PLUGIN_ID, agy] as const,
  )
}

test.describe("Brainstorm a project with AI and find the session by its name", () => {
  test("the row and tab keep the session's name while the agent runs, and after a reload", async ({ obsidian, home }, testInfo) => {
    test.skip(process.platform === "win32", "the stand-in agy is a POSIX launcher")
    test.setTimeout(120_000)
    const { page } = obsidian
    for (const rc of [".zshrc", ".bashrc", ".bash_profile", ".zprofile"]) {
      fs.writeFileSync(path.join(home!, rc), "PS1='$ '\n")
    }
    const cli = writeFakeClaude(testInfo.outputPath("bin"), "runs-until-killed")
    const agy = writeFakeAgy(testInfo.outputPath("agy-bin"))
    await enableAiTasks(page, cli, "terminal")
    await setAgyPath(page, agy)
    await openTaskChute(page)

    try {
      const runId = await startNamedSession(page)
      const row = page.locator(`.ai-run-pane__run[data-run-id="${runId}"] .ai-run-pane__run-name`)
      const tab = page.locator(`.ai-run-pane__tab[data-run-id="${runId}"] .ai-run-pane__tab-label`)

      // The agent has named its terminal.
      await expect.poll(async () => (await runOf(page, runId))?.terminalLabel, { timeout: 30_000 }).toBe("Antigravity")
      await row.click()
      await expect(tab).toBeVisible()
      await page.locator(".ai-run-pane").screenshot({ path: testInfo.outputPath("session-name-running.png") })
      // Soft, so a build without the fix is checked after the reload too.
      await expect.soft(row).toHaveText(SESSION_NAME)
      await expect.soft(tab).toHaveText(SESSION_NAME)
      await expect.soft(tab).toHaveAttribute("title", `${SESSION_NAME}\nAntigravity`)
      await expect.soft(row).toHaveAttribute("title", `${SESSION_NAME}\nAntigravity`)

      await page.reload()
      await page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, { timeout: 60_000 })
      await page.waitForFunction((id) => !!window.app.plugins.plugins[id], PLUGIN_ID, { timeout: 60_000 })
      await enableAiTasks(page, cli, "terminal")
      await setAgyPath(page, agy)
      await expect.poll(async () => (await runOf(page, runId))?.status, { timeout: 30_000 }).toBe("running")
      await expect.poll(async () => (await runOf(page, runId))?.terminalLabel, { timeout: 30_000 }).toBe("Antigravity")
      await openTaskChute(page)
      await row.click()
      await expect(tab).toBeVisible()
      await page.locator(".ai-run-pane").screenshot({ path: testInfo.outputPath("session-name-after-reload.png") })
      await expect(row).toHaveText(SESSION_NAME)
      await expect(tab).toHaveText(SESSION_NAME)
      await expect(tab).toHaveAttribute("title", `${SESSION_NAME}\nAntigravity`)
      await expect(row).toHaveAttribute("title", `${SESSION_NAME}\nAntigravity`)
    } finally {
      // The broker outlives the Obsidian process group the fixture kills.
      await page
        .evaluate(async (id) => {
          const manager = (window.app.plugins.plugins[id] as { aiTaskManager?: ManagerHandle }).aiTaskManager
          await manager?.disposeAndWait()
        }, PLUGIN_ID)
        .catch(() => undefined)
    }
  })
})
