import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, openTaskChute } from "../../helpers/aiTask"
import { COPY, FILE, FIXED, OUT, PIECE, PLUGIN, VERSION, kindOf, parsed, putAway, readIfThere, save } from "./lev715-fix-shared"

// Scenes (a) and (e): Obsidian is started again on a settings file that is whole, missing, empty or cut short, with the
// copy and without it. The same steps run on the version before the fix, for the tables and the pictures.
// Everything in the vault is made up.

const LAYOUT = process.env.LAYOUT === "folder" ? "folder" : "root"
const BASE = LAYOUT === "root" ? "" : "Work/"
const DAY = 24 * 60 * 60 * 1000
const FOLDER = `.obsidian/${PLUGIN}`

test.use({ language: "ja" })

const pad = (value: number) => String(value).padStart(2, "0")
const now = new Date()
const MONTH = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`
const TODAY = `${MONTH}-${pad(now.getDate())}`
const FIRST = "tc-task-example"
const SECOND = "tc-task-second"
const OLD_BACKUPS = [5, 10, 15]

const OWN: Record<string, unknown> = {
  locationMode: LAYOUT === "root" ? "vaultRoot" : "specifiedFolder",
  ...(LAYOUT === "root" ? {} : { specifiedFolder: "Work" }),
  projectsFolder: "Plans",
  goalFeatureEnabled: true,
  goalsFolder: "Aims",
  goalTitlePrefix: "Aim - ",
  folderNames: { task: "Tasks", log: "Logs", review: "Reviews", project: "Projects", goal: "Goals" },
  useOrderBasedSort: true,
  slotKeys: { "tc-task-other": "9:00-13:00" },
  customSections: [
    { hour: 0, minute: 0 },
    { hour: 9, minute: 0 },
    { hour: 13, minute: 0 },
    { hour: 18, minute: 0 },
  ],
  estimateEnabled: true,
  desiredEndTimes: ["", "18:00", "18:00", "18:00", "18:00", "17:00", ""],
  backupIntervalHours: 6,
  backupRetentionDays: 30,
  defaultReminderMinutes: 15,
  collapsibleTimeSlots: true,
  dayCommentsEnabled: true,
  aiTaskEnabled: true,
  aiTaskDefaultHost: "codex",
  aiTaskEnabledHosts: ["codex"],
  aiTaskLogRetentionDays: 365,
  activeRunnerMachineId: "tc-dev-example",
  activeRunnerMachineName: "Example computer",
  googleCalendar: { enabled: true, defaultDurationMinutes: 30, includeNoteContent: true },
}
const WHOLE = JSON.stringify(OWN, null, 2)
const CUT = WHOLE.slice(0, Math.floor(WHOLE.length / 2))

const SLOT = "13:00-18:00"
const STATE = JSON.stringify({
  days: {
    [TODAY]: {
      hiddenRoutines: [],
      deletedInstances: [],
      duplicatedInstances: [],
      slotOverrides: { [FIRST]: SLOT, [SECOND]: SLOT },
      slotOverridesMeta: { [FIRST]: { slotKey: SLOT, updatedAt: 1000 }, [SECOND]: { slotKey: SLOT, updatedAt: 1000 } },
      orders: { [`${FIRST}::${SLOT}`]: 200, [`${SECOND}::${SLOT}`]: 100 },
      ordersMeta: {
        [`${FIRST}::${SLOT}`]: { order: 200, updatedAt: 1000 },
        [`${SECOND}::${SLOT}`]: { order: 100, updatedAt: 1000 },
      },
    },
  },
  metadata: { version: "1.0", lastUpdated: "2026-01-01T00:00:00.000Z" },
})

const LOGS = `${BASE}TaskChute/Logs`
const BACKUPS = `${LOGS}/backups/${MONTH}`
const backupName = (days: number) =>
  `${new Date(now.getTime() - days * DAY).toISOString().replace(/[:.]/g, "-")}.state.json`
const taskNote = (id: string) =>
  ["---", "tags:", "  - task", `target_date: "${TODAY}"`, `taskId: ${id}`, "---", ""].join("\n")

const SEED: Record<string, string | null> = {
  [`${BASE}TaskChute/Tasks/花に水をやる.md`]: taskNote(FIRST),
  [`${BASE}TaskChute/Tasks/本を返す.md`]: taskNote(SECOND),
  [`${BASE}TaskChute/Reviews`]: null,
  [`${LOGS}/${MONTH}-state.json`]: STATE,
  "Plans/庭の計画.md": "---\nstatus: in-progress\n---\n",
  "Aims/静かな庭.md": "---\n---\n",
  ...Object.fromEntries(OLD_BACKUPS.map((days) => [`${BACKUPS}/${backupName(days)}`, STATE])),
}

function look(vaultDir: string) {
  const text = readIfThere(path.join(vaultDir, FOLDER, FILE))
  const settings = parsed<Record<string, unknown>>(text)
  const state = parsed<{ days?: Record<string, { slotOverrides?: Record<string, string>; orders?: Record<string, number> }> }>(
    readIfThere(path.join(vaultDir, LOGS, `${MONTH}-state.json`)),
  )
  const day = state?.days?.[TODAY]
  const lost = settings && Object.keys(OWN).filter((key) => JSON.stringify(settings[key]) !== JSON.stringify(OWN[key]))
  return {
    file: kindOf(text),
    copy: kindOf(readIfThere(path.join(vaultDir, FOLDER, COPY))),
    lost,
    slotsKept: day?.slotOverrides?.[FIRST] === SLOT && day.slotOverrides[SECOND] === SLOT,
    ordersKept: day?.orders?.[`${FIRST}::${SLOT}`] === 200 && day.orders[`${SECOND}::${SLOT}`] === 100,
    oldBackups: OLD_BACKUPS.filter((days) => fs.existsSync(path.join(vaultDir, BACKUPS, backupName(days)))),
    setAside: fs.readdirSync(path.join(vaultDir, FOLDER)).filter((name) => name.startsWith("data-unreadable-")).length,
  }
}

const notices = (page: Page) =>
  page.evaluate(() => Array.from(document.querySelectorAll(".notice")).map((notice) => notice.textContent ?? ""))

/** What of TaskChute there is to open. */
const entrances = (page: Page) =>
  page.evaluate((id) => {
    window.app.setting.open()
    window.app.setting.openTabById(id)
    const settingTab = window.app.setting.activeTab?.id === id
    window.app.setting.close()
    return {
      commands: Object.keys(window.app.commands.commands).filter((command) => command.startsWith(`${id}:`)).length,
      settingTab,
      ribbon: Array.from(document.querySelectorAll(".side-dock-ribbon-action"))
        .filter((icon) => /taskchute|タスクシュート/i.test(icon.getAttribute("aria-label") ?? "")).length,
      listTabs: window.app.workspace.getLeavesOfType("taskchute-view").length,
      listDrawn: document.querySelectorAll(".taskchute-view-root").length,
      listTabText: Array.from(document.querySelectorAll(".workspace-leaf-content[data-type='taskchute-view'], .workspace-leaf-content[data-type='empty']"))
        .map((leaf) => (leaf.textContent ?? "").trim().slice(0, 200)),
    }
  }, PLUGIN_ID)

async function shot(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(500)
  await page.screenshot({ path: path.join(OUT, `${PIECE}-${VERSION}-${LAYOUT}-${name}.png`) })
}

async function startAgain(page: Page): Promise<number> {
  const from = Date.now()
  await page.reload()
  await page.waitForFunction(
    (id) => window.app?.workspace?.layoutReady === true && !!window.app.plugins.plugins[id],
    PLUGIN_ID,
    { timeout: 60_000 },
  )
  return Date.now() - from
}

interface Scene {
  before: string | null
  /** Whether the copy the plugin has made is there. */
  copy: boolean
}
const SCENES: Record<string, Scene> = {
  whole: { before: WHOLE, copy: true },
  missing: { before: null, copy: true },
  empty: { before: "", copy: true },
  cut: { before: CUT, copy: true },
  ...(LAYOUT === "root" ? { "empty-no-copy": { before: "", copy: false }, "cut-no-copy": { before: CUT, copy: false } } : {}),
}

for (const [name, scene] of Object.entries(SCENES)) {
  test.describe(name, () => {
    test.use({ seedVault: { ...SEED, [`${FOLDER}/${FILE}`]: WHOLE } })

    test(`start on ${name}`, async ({ obsidian }) => {
      test.setTimeout(120_000)
      const { page, vaultDir } = obsidian
      const file = path.join(vaultDir, FOLDER, FILE)
      const copy = path.join(vaultDir, FOLDER, COPY)
      for (const days of OLD_BACKUPS) {
        const at = new Date(now.getTime() - days * DAY)
        fs.utimesSync(path.join(vaultDir, BACKUPS, backupName(days)), at, at)
      }
      await page.waitForTimeout(3_000)
      const settled = look(vaultDir)
      // A copy is there after the first start, without any setting changed.
      expect(settled.copy).toBe(FIXED ? "readable" : "missing")
      // The list is a tab from before for the scenes that do not start.
      if (!scene.copy) {
        await openTaskChute(page)
        await page.waitForTimeout(2_000)
        putAway(copy)
      }
      if (scene.before === null) putAway(file)
      else fs.writeFileSync(file, scene.before)
      const copyWritten = fs.existsSync(copy) ? fs.statSync(copy).mtimeMs : null
      obsidian.errors.splice(0)

      const startedAfterMs = await startAgain(page)
      await page.waitForTimeout(4_000)
      const quiet = look(vaultDir)
      const said = await notices(page)
      const copyWrittenAgain = copyWritten !== null && fs.statSync(copy).mtimeMs !== copyWritten
      const result: Record<string, unknown> = { name, layout: LAYOUT, settled, startedAfterMs, quiet, said, copyWrittenAgain }
      const keep = () => save(`start-${LAYOUT}-${name}`, { ...result, errors: obsidian.errors })

      const halted = FIXED && !scene.copy
      if (halted) {
        result.entrances = await entrances(page)
        await shot(page, `${name}-halted`)
        result.beforeThePress = look(vaultDir)
        await page.locator(".notice button").click()
        await page.waitForFunction((id) => `${id}:open-taskchute-view` in window.app.commands.commands, PLUGIN_ID)
        await page.waitForTimeout(2_000)
        result.tabAfterThePress = await entrances(page)
      }
      await openTaskChute(page)
      await page.waitForTimeout(4_000)
      const list = look(vaultDir)
      result.list = list
      await shot(page, `${name}-list`)
      keep()
      obsidian.errors.splice(0)

      if (!FIXED) return
      if (name === "whole" || name === "missing") expect(said).toEqual([])
      if (name === "whole") {
        expect(copyWrittenAgain).toBe(false)
        expect(startedAfterMs).toBeLessThan(30_000)
      }
      if (["whole", "empty", "cut"].includes(name)) {
        for (const seen of [quiet, list]) {
          expect(seen).toMatchObject({ file: "readable", copy: "readable", lost: [], slotsKept: true, ordersKept: true, oldBackups: OLD_BACKUPS })
        }
      }
      if (name === "empty" || name === "cut") expect(said.join()).toContain("控えから設定を戻しました")
      // A new user's start: the copy is not looked at.
      if (name === "missing") expect(quiet.lost).toContain("customSections")
      if (halted) {
        expect(said.join()).toContain("TaskChute を始めていません")
        expect(result.beforeThePress).toMatchObject({
          file: scene.before === "" ? "empty" : "cut short", copy: "missing",
          slotsKept: true, ordersKept: true, oldBackups: OLD_BACKUPS, setAside: 0,
        })
        expect(result.entrances).toMatchObject({ commands: 0, settingTab: false, ribbon: 0, listDrawn: 0 })
        expect(list).toMatchObject({ file: "readable", copy: "readable", setAside: 1 })
      }
    })
  })
}

// A write that fails: whether Obsidian says so, and that the next save goes through.
if (FIXED && LAYOUT === "root") {
  test.describe("refused", () => {
    test.use({ seedVault: { ...SEED, [`${FOLDER}/${FILE}`]: WHOLE } })

    test("a settings file that cannot be written, and then can", async ({ obsidian }) => {
      const { page, vaultDir } = obsidian
      const file = path.join(vaultDir, FOLDER, FILE)
      const change = (prefix: string) =>
        page.evaluate(async ([id, value]) => {
          const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown>; saveSettings(): Promise<void> }
          plugin.settings.projectTitlePrefix = value
          return plugin.saveSettings().then(() => "resolved", (error: Error) => `rejected: ${error.message.slice(0, 80)}`)
        }, [PLUGIN_ID, prefix] as const)
      const held = () => [FILE, COPY].map((name) =>
        parsed<{ projectTitlePrefix?: string }>(readIfThere(path.join(vaultDir, FOLDER, name)))?.projectTitlePrefix ?? null)
      await page.waitForTimeout(2_000)
      fs.chmodSync(file, 0o444)
      const refused = { answer: await change("one"), held: held() }
      fs.chmodSync(file, 0o644)
      const after = { answer: await change("two"), held: held() }
      save("refused", { refused, after, errors: obsidian.errors })
      obsidian.errors.splice(0)
      expect(after).toEqual({ answer: "resolved", held: ["two", "two"] })
    })
  })
}
