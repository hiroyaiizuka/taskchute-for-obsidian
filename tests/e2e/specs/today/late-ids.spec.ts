import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, openTaskChute, taskRow, todayKey } from "../../helpers/aiTask"
import { reloadWindow } from "../../helpers/reloadWindow"
import { reindexVault } from "../../helpers/vault"
import { PLUGIN_ID } from "../../obsidian/paths"

// A measurement that is not to be merged: how long a row refuses what is done
// to it, while its note has an ID that the row does not know yet.

const ROWS = 30
const PROJECTS = "Projects"

interface Seen {
  stamped: Record<string, number>
  known: Record<string, number>
  rowsFrom: number | null
  refusedRows: Array<[number, number]>
  listed: Record<string, number>
  refusedFrom: Record<string, number>
  refusedTo: Record<string, number>
  ticks: number[]
  order: string[]
  notices: Array<[number, string]>
}

/** Runs in the window from its first moment on. */
function watch(): void {
  // The frames that Obsidian draws things in have no app, and may not run scripts.
  if (window.top !== window) return
  const seen: Seen = { stamped: {}, known: {}, rowsFrom: null, refusedRows: [], listed: {}, refusedFrom: {}, refusedTo: {}, ticks: [], order: [], notices: [] }
  ;(window as unknown as { __late: Seen }).__late = seen
  type Instance = { task: { path: string; taskId?: string } }
  type App = {
    fileManager?: { processFrontMatter: (file: { path: string }, fn: (fm: Record<string, unknown>) => unknown, o?: unknown) => Promise<void>; __hooked?: boolean }
    workspace?: { getLeavesOfType?(type: string): Array<{ view: { taskInstances?: Instance[] } }> }
  }
  let lastRefused = -1
  window.setInterval(() => {
    const app = (window as unknown as { app?: App }).app
    const manager = app?.fileManager
    if (manager && !manager.__hooked) {
      manager.__hooked = true
      const original = manager.processFrontMatter.bind(manager)
      manager.processFrontMatter = (file, fn, o) =>
        original(
          file,
          (fm) => {
            const before = fm.taskId
            const result = fn(fm)
            if (!before && fm.taskId) {
              seen.stamped[file.path] = performance.now()
              seen.order.push(file.path)
            }
            return result
          },
          o,
        )
    }
    const now = performance.now()
    seen.ticks.push(now)
    const rows = app?.workspace?.getLeavesOfType?.("taskchute-view")[0]?.view.taskInstances ?? []
    if (rows.length && seen.rowsFrom === null) seen.rowsFrom = now
    let refused = 0
    for (const { task } of rows) {
      seen.listed[task.path] ??= now
      if (task.taskId) seen.known[task.path] ??= now
      else if (seen.stamped[task.path]) {
        refused++
        seen.refusedFrom[task.path] ??= now
        seen.refusedTo[task.path] = now
      }
    }
    if (rows.length && refused !== lastRefused) {
      seen.refusedRows.push([Math.round(now), refused])
      lastRefused = refused
    }
  }, 10)
  new MutationObserver((changes) => {
    for (const change of changes) {
      for (const node of Array.from(change.addedNodes)) {
        const notice = node instanceof HTMLElement ? (node.matches(".notice") ? node : node.querySelector(".notice")) : null
        if (notice) seen.notices.push([Math.round(performance.now()), notice.textContent ?? ""])
      }
    }
  }).observe(document, { childList: true, subtree: true })
}

const note = (date: string, more: string[] = []) => ["---", "tags:", "  - task", `target_date: "${date}"`, ...more, "---", ""].join("\n")
const numbered = (i: number) => `${TASK_FOLDER}/Note ${String(i).padStart(4, "0")}.md`

function say(name: string, what: unknown): void {
  console.log(`LATEID ${name} ${JSON.stringify(what)}`)
}

const middle = (values: number[], at: number) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * at))]

async function setUpProjects(page: Page): Promise<void> {
  await page.evaluate(
    ([id, folder]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.projectsFolder = folder
    },
    [PLUGIN_ID, PROJECTS] as const,
  )
}

for (const count of [100, 1000]) {
  test(`start with ${count} notes without an ID`, async ({ obsidian }) => {
    test.setTimeout(300_000)
    const { page, vaultDir } = obsidian
    await reindexVault(page)
    const today = await todayKey(page)
    fs.mkdirSync(path.join(vaultDir, TASK_FOLDER), { recursive: true })
    await openTaskChute(page)
    // The rows of today are spread over the folder, so that some get their ID late.
    const every = Math.floor(count / ROWS)
    const isToday = (i: number) => i % every === 0 && i / every < ROWS
    for (let i = 0; i < count; i++) fs.writeFileSync(path.join(vaultDir, numbered(i)), note(isToday(i) ? today : "2031-05-05"))
    await page.waitForFunction(
      ([folder, n]) => {
        const app = window.app as unknown as {
          vault: { getMarkdownFiles(): Array<{ path: string }> }
          metadataCache: { getFileCache(file: unknown): { frontmatter?: Record<string, unknown> } | null }
        }
        const files = app.vault.getMarkdownFiles().filter((file) => file.path.startsWith(`${folder}/Note `))
        return files.length === n && files.every((file) => app.metadataCache.getFileCache(file)?.frontmatter)
      },
      [TASK_FOLDER, count] as const,
      { timeout: 120_000 },
    )
    await expect(page.locator(".taskchute-view-root .task-item")).toHaveCount(ROWS, { timeout: 60_000 })
    await page.waitForTimeout(3_000)
    const left = Array.from({ length: count }, (_, i) => fs.readFileSync(path.join(vaultDir, numbered(i)), "utf8")).filter((text) => /taskId:/.test(text)).length

    await page.addInitScript(watch)
    await reloadWindow(page)
    await page.waitForFunction((n) => {
      const seen = (window as unknown as { __late?: Seen }).__late
      return !!seen && Object.keys(seen.stamped).length >= n
    }, count - left, { timeout: 200_000, polling: 200 })
    await page.waitForTimeout(6_000)
    const seen = await page.evaluate(() => (window as unknown as { __late: Seen }).__late)
    const stamps = Object.values(seen.stamped)
    const rows = Array.from({ length: count }, (_, i) => i).filter(isToday).map(numbered)
    const refusedFor = rows.filter((file) => seen.refusedFrom[file] !== undefined).map((file) => Math.round(seen.refusedTo[file] - seen.refusedFrom[file]))
    const refusing = seen.refusedRows.filter(([, n]) => n > 0)
    say(`start-${count}`, {
      hadIdBefore: left,
      listedAt: Math.round(seen.rowsFrom ?? -1),
      firstStamp: Math.round(Math.min(...stamps)),
      lastStamp: Math.round(Math.max(...stamps)),
      stampingMs: Math.round(Math.max(...stamps) - Math.min(...stamps)),
      longestGapOfTheSampler: Math.round(Math.max(...seen.ticks.slice(1).map((at, i) => at - seen.ticks[i]))),
      rowRefusesMs: { rows: refusedFor.length, median: middle(refusedFor, 0.5), p90: middle(refusedFor, 0.9), max: middle(refusedFor, 1) },
      // place among the stamps, listed, stamped, refused from, refused to, known
      each: rows.map((file) => [seen.order.indexOf(file), ...[seen.listed, seen.stamped, seen.refusedFrom, seen.refusedTo, seen.known].map((at) => Math.round(at[file] ?? -1))]),
      rowsNeverKnown: rows.filter((file) => seen.known[file] === undefined).length,
      someRowRefusesFromTo: refusing.length ? [refusing[0][0], seen.refusedRows[seen.refusedRows.length - 1]] : null,
      mostRowsAtOnce: Math.max(0, ...seen.refusedRows.map(([, n]) => n)),
      refusedRows: seen.refusedRows.slice(0, 60),
    })
  })
}

async function openPicker(page: Page, taskPath: string) {
  await taskRow(page, taskPath).locator(".settings-task-button").click()
  await page.locator(".task-settings-tooltip .tooltip-item", { hasText: /Set project/ }).click()
  const picker = page.locator(".taskchute-project-picker")
  await expect(picker).toBeVisible()
  return { input: picker.locator(".prompt-input"), rows: picker.locator(".suggestion-item") }
}

test("a note made outside gets no ID by itself, and one that gets its ID from outside refuses for a moment", async ({ obsidian }) => {
  test.setTimeout(120_000)
  const { page, vaultDir } = obsidian
  await page.addInitScript(watch)
  await reloadWindow(page)
  await page.waitForFunction((id) => !!window.app?.workspace?.layoutReady && !!window.app.plugins?.plugins?.[id], PLUGIN_ID)
  await reindexVault(page)
  await setUpProjects(page)
  await openTaskChute(page)
  await page.waitForTimeout(3_000)
  const today = await todayKey(page)
  const file = `${TASK_FOLDER}/From outside.md`
  const disk = path.join(vaultDir, file)
  const read = () => fs.readFileSync(disk, "utf8")
  const projectNotes = () => (fs.existsSync(path.join(vaultDir, PROJECTS)) ? fs.readdirSync(path.join(vaultDir, PROJECTS)) : [])
  const notices = () => page.evaluate(() => (window as unknown as { __late: Seen }).__late.notices)

  fs.mkdirSync(path.dirname(disk), { recursive: true })
  fs.writeFileSync(disk, note(today))
  await expect(taskRow(page, file)).toBeVisible()
  await page.waitForTimeout(3_000)
  const idByItself = /taskId:/.test(read())

  const first = await openPicker(page, file)
  await first.input.fill("Before any ID")
  await first.rows.first().click()
  await page.waitForTimeout(2_000)
  const linkedWithoutId = read().includes("Before any ID")
  await page.waitForTimeout(3_000)

  const before = (await notices()).length
  const second = await openPicker(page, file)
  await second.input.fill("While the ID arrives")
  await expect(second.rows.first()).toContainText("While the ID arrives")
  fs.writeFileSync(disk, read().replace("tags:", "taskId: tc-task-from-another-device\ntags:"))
  await second.rows.first().click()
  await page.waitForTimeout(1_500)
  const during = { linked: read().includes("While the ID arrives"), notices: (await notices()).slice(before), projects: projectNotes(), kept: read().includes("tc-task-from-another-device") }

  const third = await openPicker(page, file)
  await third.input.fill("While the ID arrives")
  await third.rows.first().click()
  await page.waitForTimeout(1_500)
  say("outside", {
    idByItself,
    linkedWithoutId,
    during,
    again: { linked: read().includes("While the ID arrives"), projects: projectNotes() },
  })
})
