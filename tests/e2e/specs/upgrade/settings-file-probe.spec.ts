import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test as base } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, aiRuns, enableAiTasks, openTaskChute, rowState, showBoard, taskRow, todayKey } from "../../helpers/aiTask"
import { writeFakeAgent } from "../../helpers/fakeAgent"
import { releasedMainJs } from "../../helpers/pluginUpdate"
import { reloadWindow } from "../../helpers/reloadWindow"
import { createNotes } from "../../helpers/vault"

// A probe of LEV-864, not to be merged. An update that could not reload the window starts
// only when it can read data.json. Is that file there for everybody who used a release, and
// what does the next window do when it is cut short, empty or missing?
// One line for each run: "[settings] {...}".

const SETTINGS = `.obsidian/plugins/${PLUGIN_ID}/data.json`
const HUMAN = `${TASK_FOLDER}/Water the plants.md`
const AI = `${TASK_FOLDER}/Sum up the notes.md`

/** The release that is installed from the first start on, or null for this build. */
const test = base.extend<{ release: string | null }>({
  release: [null, { option: true }],
  seedVault: async ({ release }, use) => {
    await use(release === null ? undefined : { [`.obsidian/plugins/${PLUGIN_ID}/main.js`]: fs.readFileSync(await releasedMainJs(release), "utf8") })
  },
})

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function readSettings(vaultDir: string): string | null {
  const file = path.join(vaultDir, SETTINGS)
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null
}

/** The names in the file, or why there are none. Never what it says: only whether it was written. */
function namesIn(text: string | null): string[] | string {
  if (text === null) return "no file"
  try {
    return Object.keys(JSON.parse(text) as object)
  } catch {
    return `cannot be read, ${text.length} characters`
  }
}

async function task(page: Page, lines: string[]): Promise<string> {
  return ["---", "tags:", "  - task", `target_date: "${await todayKey(page)}"`, ...lines, "---", "", "## Prompt", "", "Say hello.", ""].join("\n")
}

for (const release of ["3.1.15", "3.2.0-beta.19", "3.2.0-beta.20"]) {
  test.describe(() => {
    test.use({ release })
    test(`${release}: when its settings are first saved`, async ({ obsidian, home }) => {
      test.setTimeout(120_000)
      const { page, vaultDir } = obsidian
      page.setDefaultTimeout(15_000)
      const seen: Record<string, string[] | string> = {}
      // Long enough for what is saved a moment later.
      const look = async (step: string) => {
        await sleep(3_000)
        seen[step] = namesIn(readSettings(vaultDir))
      }
      try {
        await look("1 switched on")
        await openTaskChute(page)
        await look("2 list opened")
        await createNotes(page, { [HUMAN]: await task(page, []) })
        const row = taskRow(page, HUMAN)
        await row.locator(".play-stop-button").click()
        await expect.poll(() => rowState(row)).toBe("running")
        await row.locator(".play-stop-button").click()
        await expect.poll(() => rowState(row)).toBe("done")
        await look("3 task started and stopped")
        if (release !== "3.1.15") {
          await enableAiTasks(page, writeFakeAgent(home!).cli)
          await showBoard(page, "mixed")
          await createNotes(page, { [AI]: await task(page, ["ai_task: true", "ai_task_host: claude"]) })
          await taskRow(page, AI).locator(".play-stop-button").click()
          await expect.poll(async () => (await aiRuns(page)).length, { timeout: 20_000 }).toBe(1)
          await look("4 chat opened")
        }
      } finally {
        console.log(`[settings] ${JSON.stringify({ release, seen })}`)
      }
    })
  })
}

const BROKEN: Record<string, (whole: string) => string | null> = {
  "cut short": (whole) => whole.slice(0, Math.floor(whole.length / 2)),
  empty: () => "",
  missing: () => null,
}

for (const [how, spoil] of Object.entries(BROKEN)) {
  test(`this build, opened again with its settings ${how}`, async ({ obsidian }) => {
    test.setTimeout(120_000)
    const { page, vaultDir } = obsidian
    page.setDefaultTimeout(15_000)
    await page.evaluate(async (id) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown>; saveSettings(): Promise<void> }
      plugin.settings.projectsFolder = "Projects"
      await plugin.saveSettings()
    }, PLUGIN_ID)
    const whole = readSettings(vaultDir)
    expect(whole).toContain("projectsFolder")
    const spoilt = spoil(whole!)
    const file = path.join(vaultDir, SETTINGS)
    if (spoilt === null) fs.unlinkSync(file)
    else fs.writeFileSync(file, spoilt)

    await reloadWindow(page)
    await page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, { timeout: 30_000 })
    await sleep(6_000)
    const starts = await page.evaluate((id) => {
      const plugin = window.app.plugins.plugins[id] as { settings?: { projectsFolder?: string } } | undefined
      return { loaded: plugin !== undefined, hasItsSettings: plugin?.settings !== undefined, project: plugin?.settings?.projectsFolder ?? null }
    }, PLUGIN_ID)
    const opens = await page
      .evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-taskchute-view`)
      .then(() => expect(page.locator(".taskchute-view-root")).toBeVisible({ timeout: 10_000 }))
      .then(() => true, () => false)
    await sleep(3_000)
    const after = readSettings(vaultDir)
    const errors = obsidian.errors.map((error) => error.split("\n")[0])
    console.log(`[settings] ${JSON.stringify({ how, starts, opens, unchanged: after === spoilt, after: namesIn(after), errors })}`)
    // Only counted: what Obsidian says about a broken file is in the line.
    obsidian.errors.length = 0
    if (how === "missing") expect(opens, "starts with the first settings").toBe(true)
  })
}
