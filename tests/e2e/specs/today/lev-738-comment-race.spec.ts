// Throwaway (ci/lev-738-comment-race only): what happens to a comment when the list is read again
// while the comment is being saved, and how long one save takes. Reports; the numbers are read by hand.
import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, openTaskChute, todayKey } from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"

const pad = (n: number) => String(n).padStart(2, "0")
const now = new Date()
const MONTH = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`
const STATE = `TaskChute/Logs/${MONTH}-state.json`

/** A made-up month: every day has 25 ordered rows, 15 moved rows, 3 deletions and 5 comments. */
function madeUpMonth(): string {
  const at = now.getTime()
  const uuid = (d: number, i: number) => `00000000-0000-4000-8000-${pad(d)}${String(i).padStart(10, "0")}`
  const days: Record<string, unknown> = {}
  for (let d = 1; d <= 31; d++) {
    const range = (n: number) => Array.from({ length: n }, (_, i) => i)
    const slot = "12:00-16:00"
    days[`${MONTH}-${pad(d)}`] = {
      hiddenRoutines: [],
      deletedInstances: range(3).map((i) => ({ path: `TaskChute/Tasks/Sample task ${i}.md`, instanceId: uuid(d, i), deletionType: "temporary", timestamp: at, deletedAt: at })),
      duplicatedInstances: [],
      slotOverrides: Object.fromEntries(range(15).map((i) => [`tc-task-${uuid(d, i)}`, slot])),
      slotOverridesMeta: Object.fromEntries(range(15).map((i) => [`tc-task-${uuid(d, i)}`, { slotKey: slot, updatedAt: at }])),
      orders: Object.fromEntries(range(25).map((i) => [`tc-task-${uuid(d, i)}::${slot}`, i * 100])),
      ordersMeta: Object.fromEntries(range(25).map((i) => [`tc-task-${uuid(d, i)}::${slot}`, { order: i * 100, updatedAt: at }])),
      comments: d === now.getDate() ? [] : range(5).map((i) => ({ id: `tc-comment-${uuid(d, i)}`, at, updatedAt: at, text: "A sample comment of an ordinary length, about one line." })),
    }
  }
  return JSON.stringify({ days, metadata: { version: "1.0", lastUpdated: now.toISOString() } }, null, 2)
}

const report = (name: string, value: unknown) => {
  const line = `LEV738 ${name} ${JSON.stringify(value)}`
  process.stdout.write(`${line}\n`)
  fs.appendFileSync(path.join(process.env.PROOF ?? ".", "report.txt"), `${line}\n`)
}

const shown = async (page: Page) =>
  (await page.locator(".taskchute-day-comments-window .taskchute-comment-text").allTextContents()).map((t) => t.trim())

async function saved(vaultDir: string, today: string): Promise<string[]> {
  const file = path.join(vaultDir, STATE)
  if (!fs.existsSync(file)) return []
  const month = await readJsonFile<{ days?: Record<string, { comments?: { text: string }[] }> }>(file)
  return (month.days?.[today]?.comments ?? []).map((c) => c.text)
}

/** Records every save of the month; with `hold`, the write to the month's file waits for `release()`. */
async function watchSaves(page: Page): Promise<void> {
  await page.evaluate(([id, state]) => {
    const w = window as any
    const app = w.app
    const service = app.plugins.plugins[id].dayStateService
    const probe = (w.lev738 = { saves: [] as any[], writes: [] as any[], backups: [] as any[], hold: false, waiting: [] as (() => void)[] })
    const timed = (list: any[], run: () => Promise<unknown>, extra: object) => {
      const start = performance.now()
      return run().finally(() => list.push({ start, ms: performance.now() - start, ...extra }))
    }
    const save = service.saveDay.bind(service)
    service.saveDay = (...args: unknown[]) => timed(probe.saves, () => save(...args), {})
    const modify = app.vault.modify.bind(app.vault)
    app.vault.modify = async (file: any, data: string, ...rest: unknown[]) => {
      if (file.path !== state) return modify(file, data, ...rest)
      if (probe.hold) await new Promise<void>((resolve) => probe.waiting.push(resolve))
      return timed(probe.writes, () => modify(file, data, ...rest), { chars: data.length })
    }
    const write = app.vault.adapter.write.bind(app.vault.adapter)
    app.vault.adapter.write = (p: string, data: string, ...rest: unknown[]) =>
      p.includes("ackup") ? timed(probe.backups, () => write(p, data, ...rest), { chars: data.length }) : write(p, data, ...rest)
  }, [PLUGIN_ID, STATE] as const)
}

const hold = (page: Page) => page.evaluate(() => { (window as any).lev738.hold = true })
const release = (page: Page) =>
  page.evaluate(() => {
    const probe = (window as any).lev738
    probe.hold = false
    probe.waiting.splice(0).forEach((go: () => void) => go())
  })
const heldWrites = (page: Page) => page.evaluate(() => (window as any).lev738.waiting.length as number)

/** What a change of day, an added task or an edited routine ends in. */
const readListAgain = (page: Page) =>
  page.evaluate(async () => {
    const leaf = (window as any).app.workspace.getLeavesOfType("taskchute-view")[0]
    await leaf.view.reloadTasksAndRestore({ runBoundaryCheck: false })
  })

async function writeComment(page: Page, text: string): Promise<void> {
  const input = page.locator(".taskchute-day-comments-window__input textarea")
  await input.fill(text)
  await input.press("Enter")
  await expect.poll(() => shown(page)).toContain(text)
}

async function open(page: Page): Promise<string> {
  await page.evaluate(async (id) => {
    const plugin = (window as any).app.plugins.plugins[id]
    plugin.settings.dayCommentsEnabled = true
    await plugin.saveSettings()
  }, PLUGIN_ID)
  await openTaskChute(page)
  await page.locator(".taskchute-day-comments-button").click()
  await page.waitForTimeout(3_000)
  await watchSaves(page)
  return todayKey(page)
}

test.use({ isolatedHome: true, seedVault: { [STATE]: madeUpMonth() } })

test("time of one save", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  const today = await open(page)
  report("month file bytes", fs.statSync(path.join(vaultDir, STATE)).size)
  const one = async (name: string, text: string) => {
    await page.evaluate(() => { const p = (window as any).lev738; p.saves = []; p.writes = []; p.backups = [] })
    await writeComment(page, text)
    await expect.poll(() => saved(vaultDir, today)).toContain(text)
    await page.waitForTimeout(1_000)
    report(name, await page.evaluate(() => { const p = (window as any).lev738; return { saves: p.saves, writes: p.writes, backups: p.backups } }))
  }
  await one("time, first save since Obsidian started", "one")
  await one("time, the next save", "two")
  await page.evaluate((id) => { (window as any).app.plugins.plugins[id].settings.backupIntervalHours = 0 }, PLUGIN_ID)
  await one("time, a save with a backup due", "three")
})

test("way 1, then another comment", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  const today = await open(page)
  await hold(page)
  await writeComment(page, "first")
  await expect.poll(() => heldWrites(page)).toBe(1)
  await readListAgain(page)
  const during = await shown(page)
  await release(page)
  await expect.poll(() => saved(vaultDir, today)).toContain("first")
  await page.waitForTimeout(2_000)
  const after = { shown: await shown(page), saved: await saved(vaultDir, today) }
  await writeComment(page, "second")
  await expect.poll(() => saved(vaultDir, today)).toContain("second")
  await page.waitForTimeout(1_000)
  report("way 1", { during, after, afterSecondComment: { shown: await shown(page), saved: await saved(vaultDir, today) } })
})

test("way 1, then the list is read once more", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  const today = await open(page)
  await hold(page)
  await writeComment(page, "first")
  await expect.poll(() => heldWrites(page)).toBe(1)
  await readListAgain(page)
  await release(page)
  await expect.poll(() => saved(vaultDir, today)).toContain("first")
  const before = await shown(page)
  await readListAgain(page)
  await page.waitForTimeout(1_000)
  report("way 1, read once more", { before, shown: await shown(page), saved: await saved(vaultDir, today) })
})

test("way 2", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  const today = await open(page)
  await hold(page)
  await writeComment(page, "first")
  await expect.poll(() => heldWrites(page)).toBe(1)
  await writeComment(page, "second")
  await readListAgain(page)
  await release(page)
  await page.waitForTimeout(3_000)
  report("way 2", { shown: await shown(page), saved: await saved(vaultDir, today) })
})

test("control: the same steps with no reading in between", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  const today = await open(page)
  await hold(page)
  await writeComment(page, "first")
  await expect.poll(() => heldWrites(page)).toBe(1)
  await writeComment(page, "second")
  await release(page)
  await page.waitForTimeout(3_000)
  await readListAgain(page)
  await page.waitForTimeout(1_000)
  const result = { shown: await shown(page), saved: await saved(vaultDir, today) }
  report("control", result)
  expect(result.saved).toEqual(["first", "second"])
  expect([...result.shown].sort()).toEqual(["first", "second"])
})
