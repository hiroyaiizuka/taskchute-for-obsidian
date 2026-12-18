import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, taskRow, todayKey, writeFakeClaude, writeNodeCli } from "../../helpers/aiTask"

// LEV-603: reloading the plugin (disable, then enable, as an update or a
// hot reload does) hands the live AI runtime to the next plugin instance, and
// the open terminals stay with it. A + terminal's shell and an AI task's CLI
// have to keep answering however many times that happens, not only after the
// first reload.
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

/** What to type for marker_(a+b) to come back, both in the output the manager streams and in the file. */
type Ask = (marker: string, a: number, b: number, file: string) => string

/** A shell command whose output differs from its echo. */
const askShell: Ask = (marker, a, b, file) =>
  windows
    ? `echo "${marker}_$(${a}+${b})" | Tee-Object -FilePath '${file}'\r`
    : `echo "${marker}_$((${a}+${b}))" | tee '${file}'\r`

/** A line for the fake AI below. */
const askAi: Ask = (marker, a, b) => `ADD ${marker} ${a} ${b}\r`

/**
 * A stand-in for an AI CLI in a terminal: for each line `ADD M A B` it prints
 * M_(A+B) and writes it to dir/M.txt, and it runs until it is killed.
 */
function writeFakeAi(binDir: string, dir: string): string {
  return writeNodeCli(binDir, "claude-adds", [
    'const fs = require("node:fs")',
    'const path = require("node:path")',
    'console.log("Fake AI ready")',
    'let pending = ""',
    'process.stdin.setEncoding("utf8")',
    'process.stdin.on("data", (chunk) => {',
    '  pending += chunk',
    '  const lines = pending.split(/[\\r\\n]/)',
    '  pending = lines.pop()',
    '  for (const line of lines) {',
    '    const m = /^ADD (\\w+) (\\d+) (\\d+)$/.exec(line.trim())',
    '    if (!m) continue',
    '    const answer = m[1] + "_" + (Number(m[2]) + Number(m[3]))',
    `    fs.writeFileSync(path.join(${JSON.stringify(dir)}, m[1] + ".txt"), answer)`,
    '    console.log(answer)',
    '  }',
    '})',
    'setTimeout(() => {}, 600_000)',
  ].join("\n"))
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

/** Type into the terminal through the manager and wait for both the file and its output stream (not the xterm in the pane). */
async function expectAnswer(page: Page, runId: string, ask: Ask, marker: string, a: number, b: number, dir: string): Promise<void> {
  const expected = `${marker}_${a + b}`
  const file = path.join(dir, `${marker}.txt`)
  await recordOutput(page, runId)
  await type(page, runId, ask(marker, a, b, file))
  const observe = async () => ({
    ranInShell: fs.existsSync(file) && fs.readFileSync(file, "utf8").includes(expected),
    inManagerOutput: (await output(page)).includes(expected),
  })
  await expect.poll(observe, { timeout: 30_000, message: `${expected} after typing it` }).toEqual({
    ranInShell: true,
    inManagerOutput: true,
  })
}

async function startShell(page: Page, name: string): Promise<string> {
  return page.evaluate(
    async ([id, title]) => {
      const manager = (window.app.plugins.plugins[id] as { aiTaskManager: ManagerHandle }).aiTaskManager
      await manager.settleShellSessionSupport()
      return manager.startShellSession({ name: title, cols: 100, rows: 30 }).id
    },
    [PLUGIN_ID, name] as const,
  )
}

/**
 * Check the terminal answers before the first reload and after each of
 * RELOADS, and that a + terminal opened after the first reload, which the new
 * plugin instance starts, answers alongside it after each one from then on.
 */
async function expectAnswersAcrossReloads(page: Page, cli: string, runId: string, ask: Ask, dir: string): Promise<void> {
  await expectAnswer(page, runId, ask, "BEFORE", 40, 2, dir)
  let openedAfterReload: string | undefined
  for (let reload = 1; reload <= RELOADS; reload++) {
    await reloadPlugin(page, cli)
    expect(await runStatus(page, runId), `the terminal is still running after reload ${reload}`).toBe("running")
    await expectAnswer(page, runId, ask, `AFTER${reload}`, 50, reload, dir)
    openedAfterReload ??= await startShell(page, "Opened after reload 1")
    expect(await runStatus(page, openedAfterReload), `the terminal opened after reload 1 is running after reload ${reload}`).toBe("running")
    await expectAnswer(page, openedAfterReload, askShell, `OPENED_AFTER${reload}`, 60, reload, dir)
  }
}

async function disposeRuntime(page: Page): Promise<void> {
  // The broker outlives the Obsidian process group the fixture kills.
  await page
    .evaluate(async (id) => {
      const manager = (window.app.plugins.plugins[id] as { aiTaskManager?: ManagerHandle }).aiTaskManager
      await manager?.disposeAndWait()
    }, PLUGIN_ID)
    .catch(() => undefined)
}

test("a + terminal keeps taking input after the plugin reloads several times in a row", async ({ obsidian, home }, testInfo) => {
  test.setTimeout(240_000)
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
    const runId = await startShell(page, "Terminal")
    await expectAnswersAcrossReloads(page, cli, runId, askShell, probes)
  } finally {
    await disposeRuntime(page)
  }
})

test("an AI task in a terminal keeps taking input after the plugin reloads several times in a row", async ({ obsidian, home }, testInfo) => {
  test.setTimeout(240_000)
  const { page } = obsidian
  if (!windows) {
    for (const rc of [".zshrc", ".bashrc", ".bash_profile", ".zprofile"]) {
      fs.writeFileSync(path.join(home!, rc), "PS1='$ '\n")
    }
  }
  const probes = testInfo.outputPath("probes")
  fs.mkdirSync(probes, { recursive: true })
  const cli = writeFakeAi(testInfo.outputPath("bin"), probes)
  await enableAiTasks(page, cli, "terminal")
  const taskPath = `${TASK_FOLDER}/Add numbers.md`
  const note = ["---", "tags:", "  - task", `target_date: "${await todayKey(page)}"`, "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "Add numbers.", ""].join("\n")
  await page.evaluate(
    async ([folder, file, content]) => {
      const vault = window.app.vault as unknown as {
        getAbstractFileByPath(path: string): unknown
        createFolder(path: string): Promise<unknown>
        create(path: string, data: string): Promise<unknown>
      }
      if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder).catch(() => undefined)
      await vault.create(file, content)
    },
    [TASK_FOLDER, taskPath, note] as const,
  )
  await page.waitForFunction((p) => {
    const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: unknown } | null } }
    return !!app.metadataCache.getCache(p)?.frontmatter
  }, taskPath)
  await openTaskChute(page)

  try {
    await taskRow(page, taskPath).locator(".play-stop-button").click()
    const runIdOf = () =>
      page.evaluate(
        ([id, p]) => {
          const manager = (window.app.plugins.plugins[id] as { aiTaskManager?: { getRuns(): Array<{ id: string; taskPath: string }> } }).aiTaskManager
          return manager?.getRuns().find((run) => run.taskPath === p)?.id ?? ""
        },
        [PLUGIN_ID, taskPath] as const,
      )
    await expect.poll(runIdOf, { timeout: 30_000 }).not.toBe("")
    const runId = await runIdOf()
    await expect.poll(() => runStatus(page, runId), { timeout: 30_000 }).toBe("running")
    await recordOutput(page, runId)
    await expect.poll(() => output(page), { timeout: 30_000 }).toContain("Fake AI ready")
    await expectAnswersAcrossReloads(page, cli, runId, askAi, probes)
  } finally {
    await disposeRuntime(page)
  }
})
