import fs from "node:fs"
import path from "node:path"
import { isDeepStrictEqual } from "node:util"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { openTaskChute, todayKey } from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"
import { waitForTaskListSettled } from "../../helpers/tc554"
import { data, input, posts, regression, type Comment } from "../tc554/common"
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

function disk(root: string, name: string) {
  const raw = fs.readFileSync(path.join(root, name), "utf8")
  const month = JSON.parse(raw) as { days: Record<string, { comments?: Comment[] }> }
  const comments = month.days[day]?.comments ?? []
  return { raw, comments, texts: comments.map(c => c.text).sort() }
}

function otherFiles(root: string) {
  return [file.replace("/Log/", "/Logs/"), "Before/" + file]
    .filter(name => fs.existsSync(path.join(root, name)))
    .map(name => ({ name, ...disk(root, name) }))
}

test.describe("Two tabs B", () => {
  test.use({ seedVault: {
    [data]: JSON.stringify({ dayCommentsEnabled: true, folderNames: { log: "Log" } }),
    [file]: original,
  } })
  for (const first of [1, 2]) for (const gap of [0, 3000]) {
    const title = `B-${first}-${gap}-1`
    test(title, async ({ obsidian: s }) => {
      const dir = process.env.EVIDENCE_DIR
      if (!dir || !fs.statSync(dir).isDirectory()) throw Error("Missing EVIDENCE_DIR")
      const meta = { scenario: "B", trigger: "ready", first, gap, trial: 1 }
      const capture = async (name: string) => {
        const png = `${title}-${name}-${process.env.TC554_TARGET_SHA?.slice(0, 12)}.png`
        await s.page.screenshot({ path: path.join(dir, png) })
        return png
      }
      step("prepare")
      const tabs = await panels(s.page)
      const visible = async (items: typeof tabs) =>
        Promise.all(items.map(async panel => (await posts(panel).filter({ visible: true }).allTextContents()).sort()))
      await waitForTaskListSettled(s.page)
      const before = await visible(tabs)
      const initial = disk(s.vaultDir, file)
      expect(before).toEqual([[earlier], [earlier]])
      expect(initial.texts).toEqual([earlier])
      for (const i of [0, 1]) {
        await input(tabs[i]).fill(drafts[i])
        await expect(input(tabs[i])).toHaveValue(drafts[i])
      }
      record("ready", { ...meta, before, drafts, raw: initial.raw, png: await capture("before") })

      step("send")
      await arm(s.page, "ready", first, gap, file)
      await s.page.waitForFunction(() => window.twoTabDone, undefined, { timeout: 9000 })
      // Both clicks are single-shot. Observe past the 500 ms modify debounce without polling for success.
      await s.page.waitForTimeout(2000)
      await waitForTaskListSettled(s.page)
      const ticks = await s.page.evaluate(() => window.twoTabTicks)
      const screens = await visible(tabs)
      const live = disk(s.vaultDir, file)
      const other = otherFiles(s.vaultDir)
      const inputs = await Promise.all(tabs.map(panel => input(panel).inputValue()))
      const saved = await readJsonFile<{ folderNames?: { log?: string }; locationMode?: string }>(path.join(s.vaultDir, data))
      const config = { log: saved.folderNames?.log, mode: saved.locationMode ?? "vaultRoot" }
      record("live", { ...meta, ticks, screens, stored: live.texts, raw: live.raw, other, inputs, config, png: await capture("live") })

      step("reopen")
      await s.reopen()
      const restored = await panels(s.page)
      await waitForTaskListSettled(s.page)
      const reopened = await visible(restored)
      const after = disk(s.vaultDir, file)
      const otherAfter = otherFiles(s.vaultDir)
      record("restarted", { ...meta, reopened, after: after.texts, raw: after.raw, otherAfter, png: await capture("restarted") })

      step("compare")
      const clicks = ticks.filter(t => t.event === "add")
      expect(clicks.map(t => [t.tab, t.text])).toEqual([first, 3 - first].map(n => [n, drafts[n - 1]]))
      expect(ticks.some(t => t.event === "modify" && t.location === "Log")).toBe(true)
      expect(config).toEqual({ log: "Log", mode: "vaultRoot" })
      const actual = [...screens, live.texts, ...reopened, after.texts]
      const expected = Array(6).fill(all)
      const last = [earlier, drafts[2 - first]].sort()
      const lostFirst = isDeepStrictEqual(actual, [[earlier, drafts[0]], [earlier, drafts[1]], last, last, last, last])
      record("comparison", { match: isDeepStrictEqual(actual, expected), lostFirst, gapMs: clicks[1].ms - clicks[0].ms })
      expect(inputs).toEqual(["", ""])
      for (const entry of [...other, ...otherAfter]) expect(entry.comments).toEqual([])
      for (const { comments } of [live, after]) {
        expect(comments.every(c => !!c.id && c.deletedAt === undefined && c.instanceId === undefined)).toBe(true)
        expect(new Set(comments.map(c => c.id)).size).toBe(comments.length)
        expect(comments.find(c => c.id === "morning")?.text).toBe(earlier)
      }
      if (lostFirst) regression(title, "first post missing after restart")
      expect(actual).toEqual(expected)
    })
  }
})
