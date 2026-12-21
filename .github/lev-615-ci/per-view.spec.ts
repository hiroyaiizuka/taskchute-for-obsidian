import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures"
import { PLUGIN_ID, openTaskChute, todayKey } from "../helpers/aiTask"

// LEV-615: a TaskChute view opened in the background (an AI task run, a URI
// request) must not free the month the visible view read half written, or the
// visible view's next save replaces the day another device wrote.

const logsDir = (vaultDir: string) => path.join(vaultDir, "TaskChute", "Logs")
const statePath = (vaultDir: string, monthKey: string) => path.join(logsDir(vaultDir), `${monthKey}-state.json`)

function otherDayOf(today: string): string {
  const day = today.slice(8) === "01" ? "02" : "01"
  return `${today.slice(0, 8)}${day}`
}

const dayWith = (text: string, instanceId: string) => ({
  hiddenRoutines: [],
  deletedInstances: [{ path: `TaskChute/Tasks/${instanceId}.md`, instanceId, deletionType: "temporary", deletedAt: 1000 }],
  duplicatedInstances: [],
  slotOverrides: {},
  orders: {},
  comments: [{ id: `c-${instanceId}`, at: 1000, text, updatedAt: 1000 }],
})

/** The month once another device's change to today has synced in. */
function syncedFile(today: string, otherDay: string): string {
  return JSON.stringify(
    {
      days: { [otherDay]: dayWith("kept comment", "i-a"), [today]: dayWith("other device today", "i-t") },
      metadata: { version: "1.0", lastUpdated: "2026-01-01T00:00:00.000Z" },
    },
    null,
    2,
  )
}

const halfOf = (text: string) => text.slice(0, Math.floor(text.length / 2))

type SavedDay = { comments?: Array<{ text: string }>; deletedInstances?: Array<{ instanceId?: string }> }

function readDays(file: string): Record<string, SavedDay> | null {
  try {
    return (JSON.parse(fs.readFileSync(file, "utf8")) as { days: Record<string, SavedDay> }).days
  } catch {
    return null
  }
}

async function enableDayComments(page: Page) {
  await page.evaluate(async (id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown>; saveSettings(): Promise<void> }
    plugin.settings.dayCommentsEnabled = true
    await plugin.saveSettings()
  }, PLUGIN_ID)
}

/** Writes the file from outside Obsidian and waits until the vault knows it. */
async function writeOutside(page: Page, vaultDir: string, monthKey: string, content: string) {
  fs.mkdirSync(logsDir(vaultDir), { recursive: true })
  fs.writeFileSync(statePath(vaultDir, monthKey), content)
  await page.waitForFunction(
    ([p, size]) => {
      const vault = window.app.vault as unknown as { getAbstractFileByPath(path: string): { stat?: { size: number } } | null }
      return vault.getAbstractFileByPath(p)?.stat?.size === size
    },
    [`TaskChute/Logs/${monthKey}-state.json`, Buffer.byteLength(content)] as const,
  )
}

/**
 * Opens a TaskChute view in the background the way an AI task run does, waits
 * until it has loaded today, and closes it, all before the visible view merges
 * the change (500 ms after it). Returns how long that took.
 */
async function openBackgroundViewOnce(page: Page, today: string): Promise<number> {
  return page.evaluate(
    async ([id, day]) => {
      const started = performance.now()
      type Session = { view: { dayStateManager: { snapshot(key: string): unknown } }; close(): void }
      const plugin = window.app.plugins.plugins[id] as {
        viewController: { createBackgroundView(): Promise<Session | null> }
      }
      const session = await plugin.viewController.createBackgroundView()
      if (!session) throw new Error("no background view")
      for (let i = 0; i < 100 && !session.view.dayStateManager.snapshot(day); i += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 5))
      }
      const loaded = Boolean(session.view.dayStateManager.snapshot(day))
      session.close()
      if (!loaded) throw new Error("the background view did not load today")
      return performance.now() - started
    },
    [PLUGIN_ID, today] as const,
  )
}

const dayButton = (page: Page) => page.locator(".taskchute-day-comments-button")
const dayWindow = (page: Page) => page.locator(".taskchute-day-comments-window")
const dayInput = (page: Page) => dayWindow(page).locator(".taskchute-day-comments-window__input textarea")

async function addDayComment(page: Page, text: string) {
  if (!(await dayWindow(page).isVisible())) await dayButton(page).click()
  await dayInput(page).fill(text)
  await dayInput(page).press("Enter")
  await expect(dayWindow(page).locator(".taskchute-comment-text", { hasText: text })).toBeVisible()
}

/** Only the errors a half-written file is expected to log may be logged. */
function takeExpectedErrors(errors: string[]) {
  const unexpected = errors.filter(
    (line) => !/Failed to parse day state file|Skipped saving the day state/.test(line),
  )
  expect(unexpected, "unexpected console errors").toEqual([])
  errors.splice(0)
}

test("a view opened in the background keeps the day another device wrote from being replaced", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  await enableDayComments(page)
  const today = await todayKey(page)
  const monthKey = today.slice(0, 7)
  const otherDay = otherDayOf(today)
  const synced = syncedFile(today, otherDay)
  await writeOutside(page, vaultDir, monthKey, halfOf(synced))
  await openTaskChute(page)

  await writeOutside(page, vaultDir, monthKey, synced)
  const backgroundViewMs = await openBackgroundViewOnce(page, today)
  console.log(`background view opened, loaded today, and closed in ${Math.round(backgroundViewMs)} ms`)
  // The visible view merges an outside change after a 500 ms pause.
  await page.waitForTimeout(3000)
  await addDayComment(page, "mine")

  await expect
    .poll(() => readDays(statePath(vaultDir, monthKey))?.[today]?.comments?.map((c) => c.text).sort() ?? [])
    .toEqual(["mine", "other device today"])
  const days = readDays(statePath(vaultDir, monthKey))
  expect(days?.[today]?.deletedInstances?.map((d) => d.instanceId), "today's temporary deletion").toEqual(["i-t"])
  expect(days?.[otherDay]?.comments?.map((c) => c.text)).toEqual(["kept comment"])
  expect(days?.[otherDay]?.deletedInstances?.map((d) => d.instanceId)).toEqual(["i-a"])
  takeExpectedErrors(obsidian.errors)
})

/**
 * With the month file empty, a background view loads another day of the month,
 * then the visible view and the background view each add a comment to their
 * own day in the same tick, as two views of one Obsidian can.
 */
async function commentFromTwoViewsAtOnce(page: Page, today: string, otherDay: string) {
  await page.evaluate(
    async ([id, day, other]) => {
      type DayStore = {
        snapshot(key: string): unknown
        ensure(key: string): Promise<unknown>
        addCommentTo(key: string, comment: { text: string; at: number }): Promise<unknown>
      }
      type View = { dayStateManager: DayStore }
      const workspace = window.app.workspace as unknown as { getLeavesOfType(type: string): Array<{ view: unknown }> }
      const visible = workspace.getLeavesOfType("taskchute-view")[0]?.view as View | undefined
      if (!visible) throw new Error("no visible view")
      const plugin = window.app.plugins.plugins[id] as {
        viewController: { createBackgroundView(): Promise<{ view: View; close(): void } | null> }
      }
      const session = await plugin.viewController.createBackgroundView()
      if (!session) throw new Error("no background view")
      try {
        for (let i = 0; i < 100 && !session.view.dayStateManager.snapshot(day); i += 1) {
          await new Promise((resolve) => window.setTimeout(resolve, 5))
        }
        await session.view.dayStateManager.ensure(other)
        const at = Date.now()
        await Promise.all([
          visible.dayStateManager.addCommentTo(day, { text: "from the visible view", at }),
          session.view.dayStateManager.addCommentTo(other, { text: "from the background view", at }),
        ])
        await new Promise((resolve) => window.setTimeout(resolve, 1000))
      } finally {
        session.close()
      }
    },
    [PLUGIN_ID, today, otherDay] as const,
  )
}

test("two views saving into an empty month at once both keep their day", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  await enableDayComments(page)
  const today = await todayKey(page)
  const monthKey = today.slice(0, 7)
  const otherDay = otherDayOf(today)
  await writeOutside(page, vaultDir, monthKey, "")
  await openTaskChute(page)

  await commentFromTwoViewsAtOnce(page, today, otherDay)

  const commentsOn = (day: string) => readDays(statePath(vaultDir, monthKey))?.[day]?.comments?.map((c) => c.text) ?? []
  await expect.poll(() => ({ today: commentsOn(today), otherDay: commentsOn(otherDay) })).toEqual({
    today: ["from the visible view"],
    otherDay: ["from the background view"],
  })
  takeExpectedErrors(obsidian.errors)
})

/**
 * The visible view adds a comment to today and its write of the month is held.
 * A background view opens meanwhile (it drops every cache and loads today) and
 * adds a comment to another day, and only then does the held write end.
 * Returns whether the background view read the file while the write was held.
 */
async function openViewWhileWriteHeld(page: Page, today: string, otherDay: string, monthKey: string): Promise<boolean> {
  return page.evaluate(
    async ([id, day, other, statePathInVault]) => {
      const sleep = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms))
      const until = async (done: () => boolean, ms: number) => {
        const end = performance.now() + ms
        while (!done() && performance.now() < end) await sleep(10)
        return done()
      }
      type DayStore = {
        snapshot(key: string): unknown
        ensure(key: string): Promise<unknown>
        addCommentTo(key: string, comment: { text: string; at: number }): Promise<unknown>
      }
      type View = { dayStateManager: DayStore }
      type Session = { view: View; close(): void }
      type VaultFile = { path: string }
      type Vault = {
        modify(file: VaultFile, data: string, ...rest: unknown[]): Promise<void>
        read(file: VaultFile): Promise<string>
      }
      const vault = window.app.vault as unknown as Vault
      const workspace = window.app.workspace as unknown as { getLeavesOfType(type: string): Array<{ view: unknown }> }
      const visible = workspace.getLeavesOfType("taskchute-view")[0]?.view as View | undefined
      if (!visible) throw new Error("no visible view")
      const plugin = window.app.plugins.plugins[id] as {
        viewController: { createBackgroundView(): Promise<Session | null> }
      }

      const modify = vault.modify.bind(vault)
      const read = vault.read.bind(vault)
      const own = {
        modify: Object.getOwnPropertyDescriptor(vault, "modify"),
        read: Object.getOwnPropertyDescriptor(vault, "read"),
      }
      const held = { used: false, now: false, readMeanwhile: false }
      let release: () => void = () => undefined
      const released = new Promise<void>((resolve) => {
        release = resolve
      })
      vault.modify = async (file, data, ...rest) => {
        if (file.path === statePathInVault && !held.used) {
          held.used = true
          held.now = true
          await released
          held.now = false
        }
        return modify(file, data, ...rest)
      }
      vault.read = async (file) => {
        if (held.now && file.path === statePathInVault) held.readMeanwhile = true
        return read(file)
      }
      const background: { session?: Session } = {}
      try {
        await visible.dayStateManager.ensure(day)
        const at = Date.now()
        await visible.dayStateManager.addCommentTo(day, { text: "from the visible view", at })
        if (!(await until(() => held.now, 5000))) throw new Error("the visible view did not start writing the month")
        const commenting = plugin.viewController.createBackgroundView().then(async (session) => {
          if (!session) throw new Error("no background view")
          background.session = session
          await until(() => Boolean(session.view.dayStateManager.snapshot(day)), 2000)
          await session.view.dayStateManager.addCommentTo(other, { text: "from the background view", at })
        })
        await until(() => held.readMeanwhile, 3000)
        // Time for a background view that read the file meanwhile to queue its save.
        await sleep(500)
        const readMeanwhile = held.readMeanwhile
        release()
        await commenting
        await sleep(1500)
        return readMeanwhile
      } finally {
        for (const key of ["modify", "read"] as const) {
          const descriptor = own[key]
          if (descriptor) Object.defineProperty(vault, key, descriptor)
          else delete (vault as Partial<Vault>)[key]
        }
        release()
        background.session?.close()
      }
    },
    [PLUGIN_ID, today, otherDay, `TaskChute/Logs/${monthKey}-state.json`] as const,
  )
}

test("a view opened while another view's save is still being written keeps that save", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  await enableDayComments(page)
  const today = await todayKey(page)
  const monthKey = today.slice(0, 7)
  const otherDay = otherDayOf(today)
  await writeOutside(
    page,
    vaultDir,
    monthKey,
    JSON.stringify({ days: { [otherDay]: dayWith("kept comment", "i-a") }, metadata: { version: "1.0" } }, null, 2),
  )
  await openTaskChute(page)

  const readMeanwhile = await openViewWhileWriteHeld(page, today, otherDay, monthKey)
  console.log(`the background view read the file while the write was held: ${readMeanwhile}`)

  const commentsOn = (day: string) =>
    readDays(statePath(vaultDir, monthKey))?.[day]?.comments?.map((c) => c.text).sort() ?? []
  await expect.poll(() => ({ today: commentsOn(today), otherDay: commentsOn(otherDay) })).toEqual({
    today: ["from the visible view"],
    otherDay: ["from the background view", "kept comment"],
  })
  expect(readDays(statePath(vaultDir, monthKey))?.[otherDay]?.deletedInstances).toMatchObject([
    { instanceId: "i-a", deletionType: "temporary" },
  ])
  takeExpectedErrors(obsidian.errors)
})
