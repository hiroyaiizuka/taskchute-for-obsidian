import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks, openTaskChute, writeFakeClaude } from "../../helpers/aiTask"

// LEV-603: reloading the plugin (disable, then enable, as an update or a
// hot reload does) hands the live AI runtime to the next plugin instance, and
// an open + terminal stays with it. Its shell has to keep answering however
// many times that happens, not only after the first reload.
test.use({ isolatedHome: true })

const windows = process.platform === "win32"
const RELOADS = 3

interface ManagerHandle {
  startShellSession(options: { name?: string; cols?: number; rows?: number }): { id: string }
  onTerminalData(runId: string, listener: (chunk: string) => void): () => void
  sendTerminalInput(runId: string, data: string): void
  getRun(runId: string): { status: string } | undefined
  settleShellSessionSupport(): Promise<void>
  disposeAndWait(): Promise<void>
}

declare global {
  interface Window {
    __lev603Output?: string
    __lev603Unsubscribe?: () => void
    __lev603Manager?: unknown
  }
}

/** A command whose output differs from its echo, and which also writes that output to a file. */
function printCommand(marker: string, a: number, b: number, file: string): string {
  return windows
    ? `echo "${marker}_$(${a}+${b})" | Tee-Object -FilePath '${file}'\r`
    : `echo "${marker}_$((${a}+${b}))" | tee '${file}'\r`
}

async function recordOutput(page: Page, runId: string): Promise<void> {
  await page.evaluate(
    ([id, run]) => {
      const manager = (window.app.plugins.plugins[id] as { aiTaskManager: ManagerHandle }).aiTaskManager
      window.__lev603Unsubscribe?.()
      window.__lev603Output = ""
      window.__lev603Unsubscribe = manager.onTerminalData(run, (chunk) => {
        window.__lev603Output += chunk
      })
    },
    [PLUGIN_ID, runId] as const,
  )
}

async function output(page: Page): Promise<string> {
  return page.evaluate(() => window.__lev603Output ?? "")
}

async function type(page: Page, runId: string, data: string): Promise<void> {
  await page.evaluate(
    ([id, run, text]) => {
      const manager = (window.app.plugins.plugins[id] as { aiTaskManager: ManagerHandle }).aiTaskManager
      manager.sendTerminalInput(run, text)
    },
    [PLUGIN_ID, runId, data] as const,
  )
}

async function runStatus(page: Page, runId: string): Promise<string | undefined> {
  return page.evaluate(
    ([id, run]) => {
      const manager = (window.app.plugins.plugins[id] as { aiTaskManager?: ManagerHandle }).aiTaskManager
      return manager?.getRun(run)?.status
    },
    [PLUGIN_ID, runId] as const,
  )
}

/** Disable and enable the plugin in the same window, as Obsidian does when it updates one. */
async function reloadPlugin(page: Page, cli: string): Promise<void> {
  await page.evaluate((id) => {
    window.__lev603Manager = (window.app.plugins.plugins[id] as { aiTaskManager?: unknown }).aiTaskManager
  }, PLUGIN_ID)
  await page.evaluate(async (id) => {
    const plugins = window.app.plugins as unknown as {
      disablePlugin(id: string): Promise<void>
      enablePlugin(id: string): Promise<void>
    }
    await plugins.disablePlugin(id)
    await plugins.enablePlugin(id)
  }, PLUGIN_ID)
  await page.waitForFunction((id) => !!window.app.plugins.plugins[id], PLUGIN_ID)
  // The license stub lives on the old plugin instance; the new one needs it
  // again before it builds (here: adopts) its AI runtime.
  await enableAiTasks(page, cli, "terminal")
  const adopted = await page.evaluate(
    (id) => window.__lev603Manager === (window.app.plugins.plugins[id] as { aiTaskManager?: unknown }).aiTaskManager,
    PLUGIN_ID,
  )
  expect(adopted, "the new plugin instance took over the live AI runtime").toBe(true)
}

/** Type a command into the shell and wait for both its file and its output in the pane. */
async function expectShellAnswers(page: Page, runId: string, marker: string, a: number, b: number, dir: string): Promise<void> {
  const expected = `${marker}_${a + b}`
  const file = path.join(dir, `${marker}.txt`)
  await recordOutput(page, runId)
  await type(page, runId, printCommand(marker, a, b, file))
  const observe = async () => ({
    ranInShell: fs.existsSync(file) && fs.readFileSync(file, "utf8").includes(expected),
    shownInPane: (await output(page)).includes(expected),
  })
  await expect.poll(observe, { timeout: 30_000, message: `${expected} after typing it` }).toEqual({
    ranInShell: true,
    shownInPane: true,
  })
}

test("a + terminal keeps taking input after the plugin reloads several times in a row", async ({ obsidian, home }, testInfo) => {
  test.setTimeout(180_000)
  const { page } = obsidian
  if (!windows) {
    for (const rc of [".zshrc", ".bashrc", ".bash_profile", ".zprofile"]) {
      fs.writeFileSync(path.join(home!, rc), "PS1='$ '\n")
    }
  }
  const cli = writeFakeClaude(testInfo.outputPath("bin"), "runs-until-killed")
  const probes = testInfo.outputPath("probes")
  fs.mkdirSync(probes, { recursive: true })
  await enableAiTasks(page, cli, "terminal")
  await openTaskChute(page)

  try {
    const runId = await page.evaluate(async (id) => {
      const manager = (window.app.plugins.plugins[id] as { aiTaskManager: ManagerHandle }).aiTaskManager
      await manager.settleShellSessionSupport()
      return manager.startShellSession({ name: "Terminal", cols: 100, rows: 30 }).id
    }, PLUGIN_ID)
    await expectShellAnswers(page, runId, "BEFORE", 40, 2, probes)

    for (let reload = 1; reload <= RELOADS; reload++) {
      await reloadPlugin(page, cli)
      expect(await runStatus(page, runId), `the terminal is still running after reload ${reload}`).toBe("running")
      await expectShellAnswers(page, runId, `AFTER${reload}`, 50, reload, probes)
    }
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
