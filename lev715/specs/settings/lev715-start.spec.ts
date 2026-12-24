import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, openTaskChute } from "../../helpers/aiTask"
import type { ObsidianSession } from "../../obsidian/launch"
import { DATA, OUT, PIECE, VERSION, kindOf, putAway, readIfThere, reload, save, takeErrors } from "./lev715-shared"

// LEV-715: Obsidian is started again on a settings file that is missing, empty, cut short, `null` or whole. The file,
// the day's list and the folders are looked at with nothing done, with the list open, and with one setting changed.
// Everything in the vault is made up.

// "root": TaskChute's folder is in the vault's root, where the defaults look too. "folder": it is in a chosen folder.
const LAYOUT = process.env.LAYOUT === "folder" ? "folder" : "root"
const BASE = LAYOUT === "root" ? "" : "Work/"
const DAY = 24 * 60 * 60 * 1000
const GOALS_ROW = "ゴール機能を有効化"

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
  aiTaskAgentDefaults: { codex: { modelId: "example-model", effort: "high" } },
  activeRunnerMachineId: "tc-dev-example",
  activeRunnerMachineName: "Example computer",
  googleCalendar: { enabled: true, defaultDurationMinutes: 30, includeNoteContent: true },
}
const WHOLE = JSON.stringify(OWN, null, 2)
const CUT = WHOLE.slice(0, Math.floor(WHOLE.length / 2))

/** Two tasks put by hand into one of the person's own time slots, in an order of their own. */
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
  // Within the 30 days the person keeps them, past the one day of the defaults.
  ...Object.fromEntries(OLD_BACKUPS.map((days) => [`${BACKUPS}/${backupName(days)}`, STATE])),
}

interface Scene {
  before: string | null
  /** Something else finishes the file, this long after the plugin is there. */
  wholeAfterMs?: number
}
const SCENES: Record<string, Scene> = {
  whole: { before: WHOLE },
  missing: { before: null },
  empty: { before: "" },
  cut: { before: CUT },
  null: { before: "null" },
}
if (LAYOUT === "root") {
  SCENES["cut-then-whole-at-once"] = { before: CUT, wholeAfterMs: 0 }
  SCENES["cut-then-whole-after-3s"] = { before: CUT, wholeAfterMs: 3_000 }
}

interface Change {
  at: number
  kind: string
  size: number
}

/** Notes each time the file is not what it was. */
function follow(file: string): { changes: Change[]; stop: () => void } {
  const changes: Change[] = []
  let last: string | null | undefined
  const look = () => {
    const text = readIfThere(file)
    if (text === last) return
    last = text
    changes.push({ at: Date.now(), kind: kindOf(text, WHOLE), size: text?.length ?? -1 })
  }
  look()
  const timer = setInterval(look, 2)
  return { changes, stop: () => clearInterval(timer) }
}

function foldersOf(root: string, relative = ""): string[] {
  return fs.readdirSync(path.join(root, relative), { withFileTypes: true }).flatMap((entry) => {
    if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "backups") return []
    const own = path.join(relative, entry.name)
    return [own, ...foldersOf(root, own)]
  })
}

function parsed<T>(text: string | null): T | null {
  try {
    return JSON.parse(text ?? "null") as T | null
  } catch {
    return null
  }
}

function look(vaultDir: string) {
  const text = readIfThere(path.join(vaultDir, DATA))
  const settings = parsed<Record<string, unknown>>(text)
  const state = parsed<{ days?: Record<string, { slotOverrides?: unknown; orders?: unknown }> }>(
    readIfThere(path.join(vaultDir, LOGS, `${MONTH}-state.json`)),
  )
  const day = state?.days?.[TODAY]
  return {
    file: kindOf(text, WHOLE),
    lost: settings && Object.keys(OWN).filter((key) => JSON.stringify(settings[key]) !== JSON.stringify(OWN[key])),
    settings,
    slotOverrides: day?.slotOverrides,
    orders: day?.orders,
    oldBackups: OLD_BACKUPS.filter((days) => fs.existsSync(path.join(vaultDir, BACKUPS, backupName(days)))),
    folders: foldersOf(vaultDir).sort(),
  }
}

/** What the plugin keeps on this device, by name only. */
const deviceKeys = (page: Page) =>
  page.evaluate(() => Object.keys(localStorage).filter((key) => key.includes("taskchute")).sort())

async function shot(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(500)
  await page.screenshot({ path: path.join(OUT, `${PIECE}-${VERSION}-${LAYOUT}-${name}.png`) })
}

/** Clicks a row of the settings, in whichever window holds them. */
async function changeOneSetting(page: Page, name: string): Promise<boolean> {
  const popout = page.context().waitForEvent("page", { timeout: 4_000 }).catch(() => null)
  await page.evaluate((id) => {
    window.app.setting.open()
    window.app.setting.openTabById(id)
  }, PLUGIN_ID)
  await shot((await popout) ?? page, `${name}-settings`).catch(() => undefined)
  return page.evaluate((rowName) => {
    const rows = window.app.setting.activeTab?.containerEl.querySelectorAll<HTMLElement>(".setting-item") ?? []
    const row = Array.from(rows).find(
      (el) => el.querySelector(".setting-item-name")?.textContent?.trim() === rowName,
    )
    const toggle = row?.querySelector<HTMLElement>(".checkbox-container")
    toggle?.click()
    return !!toggle
  }, GOALS_ROW)
}

async function stages(obsidian: ObsidianSession, name: string, scene: Scene) {
  const { page, vaultDir } = obsidian
  if (scene.wholeAfterMs !== undefined) {
    await page.waitForTimeout(scene.wholeAfterMs)
    fs.writeFileSync(path.join(vaultDir, DATA), WHOLE)
  }
  // Longer than the second after which the remembered folder names are saved.
  await page.waitForTimeout(4_000)
  const quiet = look(vaultDir)
  await openTaskChute(page)
  await page.waitForTimeout(4_000)
  const list = look(vaultDir)
  await shot(page, `${name}-list`)
  const clicked = await changeOneSetting(page, name)
  await page.waitForTimeout(1_500)
  return { clicked, quiet, list, changed: look(vaultDir) }
}

for (const [name, scene] of Object.entries(SCENES)) {
  test.describe(name, () => {
    test.use({ seedVault: { ...SEED, [DATA]: WHOLE } })

    test(`start on ${name}`, async ({ obsidian }) => {
      test.setTimeout(150_000)
      const { page, vaultDir } = obsidian
      const file = path.join(vaultDir, DATA)
      for (const days of OLD_BACKUPS) {
        const at = new Date(now.getTime() - days * DAY)
        fs.utimesSync(path.join(vaultDir, BACKUPS, backupName(days)), at, at)
      }
      // Nothing is left to be written by the window that goes away.
      await page.waitForTimeout(3_000)
      const settled = look(vaultDir)
      const keysBefore = await deviceKeys(page)
      if (scene.before === null) putAway(file)
      else fs.writeFileSync(file, scene.before)
      await page.waitForTimeout(500)
      const errorsBefore = takeErrors(obsidian)

      const followed = follow(file)
      const reloadedAt = Date.now()
      await reload(page, PLUGIN_ID)
      const pluginThereAt = Date.now() - reloadedAt
      const result = await stages(obsidian, name, scene)
      followed.stop()
      save(`start-${LAYOUT}-${name}`, {
        name,
        layout: LAYOUT,
        settled,
        pluginThereAt,
        ...result,
        changes: followed.changes.map((change) => ({ ...change, at: change.at - reloadedAt })),
        deviceKeys: { before: keysBefore, after: await deviceKeys(page) },
        errorsBefore,
        errors: takeErrors(obsidian),
      })

      // The control: a whole file is still there, with the list open too.
      expect(settled.file).toBe("whole")
      if (name === "whole") expect([result.quiet.file, result.list.file]).toEqual(["whole", "whole"])
      expect(result.clicked).toBe(true)
    })
  })
}

// The very first time the plugin runs, rather than after a reload.
test.describe("first", () => {
  test.use({ seedVault: { ...SEED, [DATA]: CUT } })

  test("start for the first time on a cut file", async ({ obsidian }) => {
    test.skip(LAYOUT !== "root", "once is enough")
    await obsidian.page.waitForTimeout(4_000)
    save("start-root-first-time-cut", { quiet: look(obsidian.vaultDir), errors: takeErrors(obsidian) })
  })
})
