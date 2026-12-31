import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, openTaskChute, todayKey } from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"
import { waitForTaskListSettled } from "../../helpers/tc554"
import { add, choice, closeSettings, data, input, posts } from "../tc554/common"
import { record, step } from "../tc554/trace"
import { arm } from "./clock"

const day = new Date().toISOString().slice(0, 10)
const file = "TaskChute/Log/" + day.slice(0, 7) + "-state.json"
const earlier = "Morning note"
const drafts = ["Note from tab one", "Note from tab two"]
const all = [earlier, ...drafts].sort()
const at = Date.parse(day + "T00:00:00Z")
const original = JSON.stringify({ days: { [day]: { comments: [{ id: "morning", text: earlier, at, updatedAt: at }] } } })

type Leaf = {
  setViewState(state: { type: string; active: boolean }): Promise<void>
  view: { containerEl: HTMLElement; getCurrentDateString(): string }
}
async function panels(p: Page) {
  await p.setViewportSize({ width: 1600, height: 980 })
  expect(await todayKey(p)).toBe(day)
  if (await p.evaluate(() => !window.app.workspace.getLeavesOfType("taskchute-view").length)) {
    await openTaskChute(p)
  }
  await p.evaluate(async () => {
    const ws = window.app.workspace as unknown as {
      getLeavesOfType(type: string): Leaf[]
      createLeafBySplit(leaf: Leaf, direction: "vertical", before: boolean): Leaf
    }
    const [one, two] = ws.getLeavesOfType("taskchute-view")
    if (!two) await ws.createLeafBySplit(one, "vertical", false).setViewState({ type: "taskchute-view", active: true })
  })
  await expect(p.locator(".taskchute-view-root:visible")).toHaveCount(2)
  await waitForTaskListSettled(p)
  const dates = await p.evaluate(() => {
    const leaves = window.app.workspace.getLeavesOfType("taskchute-view") as Leaf[]
    return leaves.map(({ view }, i) => {
      view.containerEl.dataset.probeTab = String(i + 1)
      return view.getCurrentDateString()
    })
  })
  expect(dates).toEqual([day, day])
  const out = []
  for (const n of [1, 2]) {
    const view = p.locator('[data-probe-tab="' + n + '"]')
    const panel = view.locator(".taskchute-day-comments-window")
    if (!await panel.isVisible()) await view.locator(".taskchute-day-comments-button").click()
    await expect(input(panel)).toBeVisible()
    out.push(panel)
  }
  return out
}
async function disk(root: string, name: string) {
  const target = path.join(root, name)
  if (!fs.existsSync(target)) return []
  type Month = { days: Record<string, { comments?: { text: string; deletedAt?: number }[] }> }
  const month = await readJsonFile<Month>(target)
  return (month.days[day]?.comments ?? []).filter(c => c.deletedAt === undefined).map(c => c.text).sort()
}
async function openLocation(p: Page) {
  const opening = p.context().waitForEvent("page")
  await p.evaluate(id => {
    window.app.setting.open()
    window.app.setting.openTabById(id)
  }, PLUGIN_ID)
  const prefs = await opening
  const select = prefs.locator(".setting-item").filter({
    has: prefs.getByText("Default storage location", { exact: true }),
  }).locator('select:not(.is-measuring):not([aria-hidden="true"]):visible')
  await expect(select).toHaveValue("specifiedFolder")
  return { prefs, select }
}

for (const scenario of ["A", "B"]) {
  test.describe("Two tabs " + scenario, () => {
    const switchBase = scenario === "A" && process.env.TC_GROUP === "two-tabs-development"
    const held = scenario === "A" && !switchBase
    const trigger = held ? "chooser" : switchBase ? "settings" : "ready"
    const seedVault: Record<string, string> = {
      [data]: JSON.stringify({
        dayCommentsEnabled: true,
        ...(held ? {} : { folderNames: { log: "Log" } }),
        ...(switchBase ? { locationMode: "specifiedFolder", specifiedFolder: "Before" } : {}),
      }),
      [file]: original,
    }
    if (scenario === "A") seedVault["TaskChute/Logs/other.md"] = "Other folder"
    if (switchBase) seedVault["Before/" + file] = original
    test.use({ seedVault })
    for (const first of [1, 2]) for (const gap of [0, 50, 500, 3000]) for (const trial of [1, 2, 3]) {
      test([scenario, first, gap, trial].join("-"), async ({ obsidian: s }) => {
        const p = s.page
        const meta = { scenario, trigger, first, gap, trial }
        step("prepare")
        const tabs = await panels(p)
        const visible = async (items: typeof tabs) =>
          Promise.all(items.map(async panel => (await posts(panel).allTextContents()).sort()))
        await waitForTaskListSettled(p)
        const before = await visible(tabs)
        record("ready", { ...meta, before })
        expect(before).toEqual(held ? [[], []] : [[earlier], [earlier]])
        expect(await disk(s.vaultDir, file)).toEqual([earlier])
        for (const i of [0, 1]) {
          await input(tabs[i]).fill(drafts[i])
          await expect(input(tabs[i])).toHaveValue(drafts[i])
        }
        const location = switchBase ? await openLocation(p) : null
        if (held) {
          await add(tabs[first - 1]).click()
          await expect(choice(p, "Log")).toBeVisible()
        }
        step("send")
        await arm(p, trigger, first, gap, file)
        if (location) await location.select.selectOption("vaultRoot")
        if (held) await choice(p, "Log").click()
        await p.waitForFunction(() => window.twoTabDone, undefined, { timeout: 9000 })
        // Observe a fixed window past the views' 500 ms modify debounce.
        // Never wait for success or retry either Add.
        await p.waitForTimeout(2000)
        await waitForTaskListSettled(p)
        const ticks = await p.evaluate(() => window.twoTabTicks)
        const screens = await visible(tabs)
        const stored = await disk(s.vaultDir, file)
        const other = await disk(s.vaultDir, file.replace("/Log/", "/Logs/"))
        const previous = await disk(s.vaultDir, "Before/" + file)
        const inputs = await Promise.all(tabs.map(panel => input(panel).inputValue()))
        const saved = await readJsonFile<{ folderNames?: { log?: string }; locationMode?: string }>(path.join(s.vaultDir, data))
        const config = { log: saved.folderNames?.log, mode: saved.locationMode ?? "vaultRoot" }
        const rawState = () => fs.readFileSync(path.join(s.vaultDir, file), "utf8")
        record("live", { ...meta, ticks, screens, stored, other, previous, inputs, config, raw: rawState() })
        if (location) await closeSettings(p, location.prefs)
        step("reopen")
        await s.reopen()
        const restored = await panels(s.page)
        await waitForTaskListSettled(s.page)
        const reopened = await visible(restored)
        const after = await disk(s.vaultDir, file)
        record("restarted", { ...meta, reopened, after, raw: rawState() })
        expect(ticks.filter(t => t.event === "add").map(t => [t.tab, t.text])).toEqual(
          [first, 3 - first].map(n => [n, drafts[n - 1]]))
        expect(ticks.some(t => t.event === "modify" && t.location === "Log")).toBe(true)
        expect(config).toEqual({ log: "Log", mode: "vaultRoot" })
        expect(other).toEqual([])
        expect(previous).toEqual(switchBase ? [earlier] : [])
        expect([...screens, stored, ...reopened, after]).toEqual(Array(6).fill(all))
      })
    }
  })
}
