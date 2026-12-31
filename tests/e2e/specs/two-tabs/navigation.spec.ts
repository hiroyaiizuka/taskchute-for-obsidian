import fs from "node:fs"
import path from "node:path"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { openTaskChute, todayKey } from "../../helpers/aiTask"
import { waitForTaskListSettled } from "../../helpers/tc554"
import type { ObsidianSession } from "../../obsidian/launch"
import { add, comments, data, input, posts, type Comment } from "../tc554/common"
import { record, step } from "../tc554/trace"

const today = new Date().toISOString().slice(0, 10)
const at = Date.parse(today + "T00:00:00Z")
const tomorrow = new Date(at + 86_400_000).toISOString().slice(0, 10)
const file = "TaskChute/Log/" + today.slice(0, 7) + "-state.json"
const original = { id: "morning", text: "Morning note", at, updatedAt: at }
const draft = "My unfinished rewrite"

test.use({ seedVault: {
  [data]: JSON.stringify({ dayCommentsEnabled: true, folderNames: { log: "Log" } }),
  [file]: JSON.stringify({ days: { [today]: { comments: [original] } } }),
} })

type Leaf = {
  setViewState(state: { type: string; active: boolean }): Promise<void>
  view: { getCurrentDateString(): string }
}

function dates(p: Page) {
  return p.evaluate(() => (window.app.workspace.getLeavesOfType("taskchute-view") as Leaf[])
    .map(leaf => leaf.view.getCurrentDateString()))
}

async function openPanels(p: Page, count: 1 | 2) {
  await p.setViewportSize({ width: 1600, height: 980 })
  expect(await todayKey(p)).toBe(today)
  if (await p.evaluate(() => !window.app.workspace.getLeavesOfType("taskchute-view").length)) {
    await openTaskChute(p)
  }
  if (count === 2) {
    await p.evaluate(async () => {
      const ws = window.app.workspace as unknown as {
        getLeavesOfType(type: string): Leaf[]
        createLeafBySplit(leaf: Leaf, direction: "vertical", before: boolean): Leaf
      }
      const [first, second] = ws.getLeavesOfType("taskchute-view")
      if (!second) await ws.createLeafBySplit(first, "vertical", false).setViewState({ type: "taskchute-view", active: true })
    })
  }
  const roots = p.locator(".taskchute-view-root:visible")
  await expect(roots).toHaveCount(count)
  await waitForTaskListSettled(p)
  expect(await dates(p)).toEqual(Array(count).fill(today))
  const panels = []
  for (const root of await roots.all()) {
    const panel = root.locator(".taskchute-day-comments-window")
    if (!await panel.isVisible()) await root.locator(".taskchute-day-comments-button").click()
    await expect(input(panel)).toBeVisible()
    panels.push(panel)
  }
  return panels
}

async function shot(p: Page, name: string) {
  const dir = process.env.EVIDENCE_DIR
  if (!dir || !fs.statSync(dir).isDirectory()) throw Error("EVIDENCE_DIR must point to an existing directory")
  const sha = process.env.TC554_TARGET_SHA?.match(/^[a-f0-9]{40}$/)?.[0]
  const png = name + (sha ? "-" + sha.slice(0, 12) : "") + ".png"
  await p.screenshot({ path: path.join(dir, png) })
  record("screenshot", { name: png })
}

function stored(root: string) {
  type Month = { days: Record<string, { comments?: Comment[] }> }
  const raw: Record<string, string> = {}
  const rows: Comment[] = []
  const elsewhere = []
  for (const folder of ["TaskChute/Log", "TaskChute/Logs"]) {
    const dir = path.join(root, folder)
    if (!fs.existsSync(dir)) continue
    for (const name of fs.readdirSync(dir).filter(n => /^\d{4}-\d{2}-state\.json$/.test(n))) {
      const location = folder + "/" + name
      raw[location] = fs.readFileSync(path.join(dir, name), "utf8")
      const month = JSON.parse(raw[location]) as Month
      for (const [date, day] of Object.entries(month.days)) {
        if (!day.comments?.length) continue
        if (location === file && date === today) rows.push(...day.comments)
        else elsewhere.push({ location, date, comments: day.comments })
      }
    }
  }
  record("disk", { file, today, raw, rows, elsewhere })
  return { rows, elsewhere }
}

async function observe(s: ObsidianSession, panels: Locator[], name: string) {
  const screens = await Promise.all(panels.map(async panel => ({
    posts: await posts(panel).allTextContents(),
    edits: await panel.locator("textarea.taskchute-comment-editor__input:visible:enabled")
      .evaluateAll(nodes => nodes.map(node => (node as HTMLTextAreaElement).value)),
    empty: await panel.locator(".taskchute-comment-empty").isVisible(),
  })))
  record(name, { dates: await dates(s.page), screens })
  const disk = stored(s.vaultDir)
  await shot(s.page, name)
  return { screens, disk }
}

async function results(s: ObsidianSession, panels: Locator[], prefix: "nav" | "edit") {
  // Let both tabs process the 500 ms file watcher without retrying a failed action.
  step("live")
  await s.page.waitForTimeout(2000)
  await waitForTaskListSettled(s.page)
  const live = await observe(s, panels, prefix + "-after")
  step("reopen")
  await s.reopen()
  const reopened = await openPanels(s.page, prefix === "nav" ? 1 : 2)
  await waitForTaskListSettled(s.page)
  const restarted = await observe(s, reopened, prefix + "-restarted")
  step("compare")
  return { live, restarted }
}

test("Both posts stay on today after a round trip to tomorrow", async ({ obsidian: s }) => {
  step("prepare")
  const p = s.page
  const [panel] = await openPanels(p, 1)
  await expect(posts(panel)).toHaveText([original.text])
  const first = "Before leaving today"
  const second = "Back on today"
  const arrows = p.locator(".taskchute-view-root .date-nav-arrow")
  step("add and navigate")
  await input(panel).fill(first)
  await expect(input(panel)).toHaveValue(first)
  await observe(s, [panel], "nav-before")
  await add(panel).click()
  record("add", { text: first, time: Date.now() })
  await arrows.last().click()
  await expect(panel.locator(".taskchute-day-comments-window__only-today")).toBeVisible()
  const next = { dates: await dates(p), posts: await posts(panel).allTextContents() }
  record("next", { ...next, time: Date.now() })
  await arrows.first().click()
  await input(panel).fill(second)
  await expect(input(panel)).toHaveValue(second)
  const back = await dates(p)
  await add(panel).click()
  record("back and add", { dates: back, text: second, time: Date.now() })
  const { live, restarted } = await results(s, [panel], "nav")
  const expected = [original.text, first, second]
  expect.soft(next).toEqual({ dates: [tomorrow], posts: [] })
  expect.soft(back).toEqual([today])
  for (const { screens, disk } of [live, restarted]) {
    expect.soft(screens).toEqual([{ posts: expected, edits: [], empty: false }])
    expect.soft(disk.elsewhere).toEqual([])
    expect.soft(disk.rows.map(c => c.text).sort()).toEqual([...expected].sort())
    expect.soft(disk.rows).toContainEqual(original)
    expect.soft(new Set(disk.rows.map(c => c.id)).size).toBe(3)
    expect.soft(disk.rows.every(c => c.id && !c.instanceId && c.deletedAt === undefined)).toBe(true)
  }
  expect.soft(restarted.disk.rows).toEqual(live.disk.rows)
  record("comparison", { mismatches: test.info().errors.length })
})

test("Saving an edit after deletion in another tab keeps the draft and the deletion", async ({ obsidian: s }) => {
  step("prepare")
  const p = s.page
  const tabs = await openPanels(p, 2)
  for (const panel of tabs) await expect(posts(panel)).toHaveText([original.text])
  const [a, b] = tabs
  step("edit in first tab")
  await a.locator("li").hover()
  await a.locator(".taskchute-comment-edit").click()
  const editor = a.locator("li.is-editing textarea")
  await expect(editor).toBeFocused()
  await expect(editor).toHaveValue(original.text)
  await editor.fill(draft)
  await expect(editor).toHaveValue(draft)
  await observe(s, tabs, "edit-before")
  step("delete in second tab")
  await b.locator("li").hover()
  await b.locator(".taskchute-comment-delete").click()
  const modal = p.locator(".taskchute-confirm-modal")
  await expect(modal).toContainText(original.text)
  await shot(p, "edit-confirm")
  await modal.locator(".mod-warning").click()
  record("confirm delete", { time: Date.now() })
  const deadline = Date.now() + 3000
  while (Date.now() < deadline && (await comments(s, today, "Log"))[0]?.deletedAt === undefined) {
    await p.waitForTimeout(20)
  }
  const deleted = stored(s.vaultDir)
  step("save in first tab")
  const save = a.locator(".taskchute-comment-editor__buttons .mod-cta")
  const beforeSave = await editor.evaluateAll(nodes => nodes.map(node => (node as HTMLTextAreaElement).value))
  let clicked = false
  try {
    await save.click({ timeout: 2000 })
    clicked = true
  } catch (error) {
    // A redraw can remove the editor between observing the draft and pressing Save.
    if (!(error instanceof Error && error.name === "TimeoutError") || await save.isVisible()) throw error
  }
  record("save", { beforeSave, clicked, time: Date.now() })
  const { live, restarted } = await results(s, tabs, "edit")
  const empty = { posts: [], edits: [], empty: true }
  expect.soft(beforeSave).toEqual([draft])
  expect.soft(clicked).toBe(true)
  expect.soft(deleted).toEqual({
    rows: [{ ...original, updatedAt: expect.any(Number), deletedAt: expect.any(Number) }],
    elsewhere: [],
  })
  expect.soft(live.screens).toEqual([{ posts: [], edits: [draft], empty: false }, empty])
  expect.soft(live.disk).toEqual(deleted)
  expect.soft(restarted.screens).toEqual([empty, empty])
  expect.soft(restarted.disk).toEqual(deleted)
  record("comparison", { mismatches: test.info().errors.length })
})
