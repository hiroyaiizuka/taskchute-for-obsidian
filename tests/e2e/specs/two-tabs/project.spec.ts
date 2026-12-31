import fs from "node:fs"
import path from "node:path"
import { isDeepStrictEqual } from "node:util"
import type { Page } from "@playwright/test"
import type { Vault, Workspace } from "obsidian"
import { expect, test } from "../../fixtures"
import { openTaskChute, todayKey } from "../../helpers/aiTask"
import { waitForTaskListSettled } from "../../helpers/tc554"
import { add, type Comment, data, day, input, posts } from "../tc554/common"
import { record, step } from "../tc554/trace"

const date = new Date().toISOString().slice(0, 10)
const file = "TaskChute/Log/" + date.slice(0, 7) + "-state.json"
const projectPath = "TaskChute/Projects/Course site.md"
const at = Date.parse(date + "T00:00:00Z")
const morning = { id: "morning", text: "Morning note", at, updatedAt: at }
const fromProject = "Note from project Today"
const fromList = "Note from daily list"

test.use({ seedVault: {
  [data]: JSON.stringify({ dayCommentsEnabled: true, projectCommentsEnabled: true, folderNames: { log: "Log" } }),
  [projectPath]: "---\nstatus: todo\n---\n",
  [file]: JSON.stringify({ days: { [date]: { comments: [morning] } } }),
} })

async function panels(page: Page) {
  await page.setViewportSize({ width: 1800, height: 980 })
  expect(await todayKey(page)).toBe(date)
  await openTaskChute(page)
  await page.evaluate(async projectPath => {
    const ws = window.app.workspace as unknown as Workspace
    const [list] = ws.getLeavesOfType("taskchute-view")
    const [project] = ws.getLeavesOfType("taskchute-project")
    if (project) await ws.revealLeaf(project)
    else await ws.createLeafBySplit(list, "vertical", false).setViewState({
      type: "taskchute-project", active: true, state: { path: projectPath },
    })
  }, projectPath)
  await expect(page.locator(".project-screen__title")).toContainText("Course site")
  await waitForTaskListSettled(page)
  const list = await day(page)
  await page.locator(".project-screen-frame > .taskchute-day-comments-button").click()
  const project = page.locator(".project-screen-frame > .taskchute-day-comments-window")
  const today = project.getByRole("button", { name: "Today", exact: true })
  await today.click()
  await expect(today).toHaveAttribute("aria-pressed", "true")
  await expect(input(project)).toBeVisible()
  return { list, project }
}

async function holdProjectWrite(page: Page) {
  return page.evaluateHandle(({ file, fromProject }) => {
    const vault = window.app.vault as unknown as Vault
    const original = vault.modify.bind(vault)
    const own = Object.getOwnPropertyDescriptor(vault, "modify")
    let release: () => void
    const resume = new Promise<void>(resolve => { release = resolve })
    const gate = {
      heldAt: 0,
      restore() {
        if (own) Object.defineProperty(vault, "modify", own)
        else Reflect.deleteProperty(vault, "modify")
        release()
        const current = Object.getOwnPropertyDescriptor(vault, "modify")
        const restored = own ? !!current && current.value === own.value && current.get === own.get : !current
        return { restored, releasedAt: Date.now() }
      },
    }
    vault.modify = async (note, payload, options) => {
      if (!gate.heldAt && note.path === file && payload.includes(fromProject)) {
        gate.heldAt = Date.now()
        await resume
      }
      return original(note, payload, options)
    }
    return gate
  }, { file, fromProject })
}

test("Project Today and the daily list keep both posts when the list sends during a project save", async ({ obsidian: s }) => {
  const dir = process.env.EVIDENCE_DIR
  if (!dir || !fs.statSync(dir).isDirectory()) throw Error("EVIDENCE_DIR must point to an existing directory")
  const revision = process.env.TC554_TARGET_SHA?.match(/^[a-f0-9]{8}/)?.[0] ?? "local"
  const target = path.join(s.vaultDir, file)
  const snapshot = async (stage: string, { list, project }: Awaited<ReturnType<typeof panels>>) => {
    const raw = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : null
    const month = raw === null ? null : JSON.parse(raw) as { days: Record<string, { comments?: Comment[] }> }
    const rows = month?.days[date]?.comments ?? []
    const observed = {
      project: (await posts(project).filter({ visible: true }).allTextContents()).sort(),
      list: (await posts(list).filter({ visible: true }).allTextContents()).sort(),
      stored: rows.map(c => c.text).sort(),
      distinctDayPosts: rows.every(c => c.id && !c.instanceId && c.deletedAt === undefined)
        && new Set(rows.map(c => c.id)).size === rows.length,
    }
    const screenshot = `project-${revision}-${stage}.png`
    const inputs = { project: await input(project).inputValue(), list: await input(list).inputValue() }
    record(stage, { scenario: "B", date, file, raw, inputs, ...observed, screenshot })
    await s.page.screenshot({ path: path.join(dir, screenshot) })
    return observed
  }
  step("prepare")
  const tabs = await panels(s.page)
  await expect(posts(tabs.list)).toHaveText([morning.text])
  await expect(posts(tabs.project)).toHaveText([morning.text])
  await input(tabs.project).fill(fromProject)
  await input(tabs.list).fill(fromList)
  await expect(input(tabs.project)).toHaveValue(fromProject)
  await expect(input(tabs.list)).toHaveValue(fromList)
  const before = await snapshot("ready", tabs)
  expect(before.stored).toEqual([morning.text])

  step("send")
  const gate = await holdProjectWrite(s.page)
  try {
    const projectAt = Date.now()
    await add(tabs.project).click()
    record("add", { tab: "project", text: fromProject, unixMs: projectAt })
    await expect.poll(() => gate.evaluate(g => g.heldAt)).toBeGreaterThan(0)
    record("modify-held", { file, heldAt: await gate.evaluate(g => g.heldAt) })
    const listAt = Date.now()
    await add(tabs.list).click()
    record("add", { tab: "list", text: fromList, unixMs: listAt })
    // Both writes can share a queue. Waiting for the second save here would deadlock.
    await snapshot("held", tabs)
  } finally {
    const result = await gate.evaluate(g => g.restore())
    await gate.dispose()
    record("modify-released", { file, ...result })
    expect(result.restored).toBe(true)
  }

  // Take one observation past the refresh timers, even if a post disappeared.
  await s.page.waitForTimeout(2000)
  await waitForTaskListSettled(s.page)
  const live = await snapshot("live", tabs)
  step("reopen")
  await s.reopen()
  const reopened = await panels(s.page)
  await s.page.waitForTimeout(2000)
  await waitForTaskListSettled(s.page)
  const restarted = await snapshot("restarted", reopened)

  step("compare")
  const texts = [morning.text, fromProject, fromList].sort()
  const expected = { project: texts, list: texts, stored: texts, distinctDayPosts: true }
  const match = isDeepStrictEqual(live, expected) && isDeepStrictEqual(restarted, expected)
  record("comparison", { match, expected, live, restarted })
  expect({ live, restarted }).toEqual({ live: expected, restarted: expected })
})
