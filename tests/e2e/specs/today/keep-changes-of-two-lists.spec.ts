import fs from "node:fs"
import path from "node:path"
import type { Locator, Page, TestInfo } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, openTaskChute, todayKey } from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"
import { createNotes } from "../../helpers/vault"

// LEV-868: every list keeps the day as it read it and saved all of it, so the
// next save of one list put back what the other had changed since.

test.use({ isolatedHome: true })

const TASKS = ["Plan week", "Write report", "Call the bank"]
const ROUTINE = "Morning review"
const notePath = (title: string) => `${TASK_FOLDER}/${title}.md`
const idOf = (title: string) => `tc-${title.toLowerCase().replace(/ /g, "-")}`

interface Day {
  orders?: Record<string, number>
  hiddenRoutines?: (string | { path?: string })[]
  deletedInstances?: { path?: string }[]
  duplicatedInstances?: { originalPath?: string }[]
}

async function savedDay(vaultDir: string, dateKey: string): Promise<Day> {
  const file = path.join(vaultDir, "TaskChute", "Logs", `${dateKey.slice(0, 7)}-state.json`)
  if (!fs.existsSync(file)) return {}
  return (await readJsonFile<{ days?: Record<string, Day> }>(file)).days?.[dateKey] ?? {}
}

/** The tasks the file has a place for, first to last. */
async function savedOrder(vaultDir: string, dateKey: string): Promise<string[]> {
  const orders = (await savedDay(vaultDir, dateKey)).orders ?? {}
  const place = (title: string) => Object.entries(orders).find(([key]) => key.startsWith(`${idOf(title)}::`))?.[1]
  return TASKS.filter((title) => place(title) !== undefined).sort((a, b) => place(a)! - place(b)!)
}

async function savedAsOff(vaultDir: string, dateKey: string): Promise<boolean> {
  const day = await savedDay(vaultDir, dateKey)
  return [...(day.hiddenRoutines ?? []), ...(day.deletedInstances ?? [])].some(
    (entry) => (typeof entry === "string" ? entry : entry.path) === notePath(ROUTINE),
  )
}

const savedCopies = async (vaultDir: string, dateKey: string) =>
  ((await savedDay(vaultDir, dateKey)).duplicatedInstances ?? []).filter((copy) => copy.originalPath === notePath(TASKS[0])).length

const lists = (page: Page) => page.locator(".taskchute-view-root")
const rowIn = (list: Locator, title: string) => list.locator(`.task-item[data-task-path="${notePath(title)}"]`)
const shownTasks = (list: Locator) =>
  list.locator(".task-item").evaluateAll(
    (rows, paths) => rows.map((row) => row.getAttribute("data-task-path") ?? "").filter((p) => paths.includes(p)),
    TASKS.map(notePath),
  )

async function openDay(page: Page): Promise<void> {
  const today = await todayKey(page)
  const note = (title: string, lines: string[]) => ["---", "tags:", "  - task", `taskId: ${idOf(title)}`, ...lines, "---", ""].join("\n")
  await createNotes(page, {
    ...Object.fromEntries(TASKS.map((title) => [notePath(title), note(title, [`target_date: "${today}"`])])),
    [notePath(ROUTINE)]: note(ROUTINE, [
      "isRoutine: true",
      "routine_type: daily",
      "routine_interval: 1",
      "routine_enabled: true",
      `routine_start: "${today}"`,
    ]),
  })
  await openTaskChute(page)
  await expect(lists(page).locator(".task-item")).toHaveCount(TASKS.length + 1)
}

/** As "Split right" in the menu of the tab. The second list is the right one. */
async function openSecondList(page: Page): Promise<{ left: Locator; right: Locator }> {
  await page.evaluate(async () => {
    type Leaf = { view: { containerEl: HTMLElement } }
    const workspace = window.app.workspace as unknown as {
      getLeavesOfType(type: string): Leaf[]
      duplicateLeaf(leaf: Leaf, type: "split", direction: "vertical"): Promise<Leaf>
    }
    const first = workspace.getLeavesOfType("taskchute-view")[0]
    first.view.containerEl.querySelector(".taskchute-view-root")!.setAttribute("data-list", "left")
    const second = await workspace.duplicateLeaf(first, "split", "vertical")
    second.view.containerEl.querySelector(".taskchute-view-root")!.setAttribute("data-list", "right")
  })
  const left = page.locator('.taskchute-view-root[data-list="left"]')
  const right = page.locator('.taskchute-view-root[data-list="right"]')
  for (const list of [left, right]) await expect(list.locator(".task-item")).toHaveCount(TASKS.length + 1)
  return { left, right }
}

async function dragBelow(page: Page, row: Locator, target: Locator): Promise<void> {
  await row.hover()
  const from = (await row.locator(".drag-handle").boundingBox())!
  const to = (await target.boundingBox())!
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(to.x + to.width / 2, to.y + to.height - 3, { steps: 10 })
  await page.mouse.up()
}

async function takeRoutineOff(page: Page, list: Locator): Promise<void> {
  await rowIn(list, ROUTINE).locator(".settings-task-button").click()
  await page.locator(".task-settings-tooltip .tooltip-item", { hasText: "Delete task" }).click()
  await page.locator(".modal-container .mod-warning").click()
  await expect(rowIn(list, ROUTINE)).toHaveCount(0)
}

/** Closes every list and opens one, which reads the day from the file. */
async function openAgain(page: Page): Promise<Locator> {
  await page.evaluate(() => window.app.workspace.detachLeavesOfType("taskchute-view"))
  await openTaskChute(page)
  await expect(lists(page).locator(".task-item").first()).toBeVisible()
  return lists(page)
}

async function attach(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await testInfo.attach(name, { body: await page.screenshot(), contentType: "image/png" })
}

test.describe("Keep the changes made in two lists of the same day", () => {
  test("the order set in the left list stays after a routine is taken off today in the right one", async ({ obsidian }, testInfo) => {
    const { page, vaultDir } = obsidian
    const today = await todayKey(page)
    await openDay(page)
    const { left, right } = await openSecondList(page)
    const before = await shownTasks(left)
    const [first, , last] = before
    const titles = (paths: string[]) => paths.map((p) => TASKS.find((title) => notePath(title) === p)!)
    const moved = [...before.slice(1), first]

    await dragBelow(page, left.locator(`.task-item[data-task-path="${first}"]`), left.locator(`.task-item[data-task-path="${last}"]`))
    await expect.poll(() => shownTasks(left)).toEqual(moved)
    await expect.poll(() => savedOrder(vaultDir, today)).toEqual(titles(moved))
    // Long after the save and everything that follows a change of the file: it is not about timing.
    await page.waitForTimeout(3_500)
    await attach(page, testInfo, "1-moved-in-the-left-list")

    await takeRoutineOff(page, right)
    await expect.poll(() => savedAsOff(vaultDir, today)).toBe(true)
    // Soft, so a build without the fix also shows what the screen has.
    expect.soft(await savedOrder(vaultDir, today), "the order in the file").toEqual(titles(moved))
    expect.soft(await shownTasks(left), "the order in the left list").toEqual(moved)
    await attach(page, testInfo, "2-taken-off-in-the-right-list")

    const list = await openAgain(page)
    await expect(rowIn(list, ROUTINE)).toHaveCount(0)
    await attach(page, testInfo, "3-opened-again")
    expect(await shownTasks(list), "the order after opening the list again").toEqual(moved)
  })

  test("a copy made in a second list stays after that list is closed and a routine is taken off today in the first one", async ({ obsidian }, testInfo) => {
    const { page, vaultDir } = obsidian
    const today = await todayKey(page)
    await openDay(page)
    const { left, right } = await openSecondList(page)
    const title = TASKS[0]

    await rowIn(right, title).locator(".settings-task-button").click()
    await page.locator(".task-settings-tooltip .tooltip-item", { hasText: "Duplicate task" }).click()
    await expect(rowIn(right, title)).toHaveCount(2)
    await expect.poll(() => savedCopies(vaultDir, today)).toBe(1)
    await attach(page, testInfo, "1-copied-in-the-second-list")
    await page.evaluate(() => {
      const { workspace } = window.app as unknown as { workspace: { getLeavesOfType(type: string): { view: { containerEl: HTMLElement }; detach(): void }[] } }
      workspace.getLeavesOfType("taskchute-view").find((leaf) => leaf.view.containerEl.querySelector('[data-list="right"]'))!.detach()
    })
    await expect(lists(page)).toHaveCount(1)
    await page.waitForTimeout(3_500)
    expect(await savedCopies(vaultDir, today), "the copies in the file before the first list saves").toBe(1)

    await takeRoutineOff(page, left)
    await expect.poll(() => savedAsOff(vaultDir, today)).toBe(true)
    // Soft, so a build without the fix also shows what the screen has.
    expect.soft(await savedCopies(vaultDir, today), "the copies in the file").toBe(1)

    const list = await openAgain(page)
    await attach(page, testInfo, "2-opened-again")
    await expect(rowIn(list, ROUTINE)).toHaveCount(0)
    await expect(rowIn(list, title)).toHaveCount(2)
  })
})
