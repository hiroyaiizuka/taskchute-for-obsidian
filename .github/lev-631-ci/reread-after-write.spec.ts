import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures"
import { PLUGIN_ID, openTaskChute, todayKey } from "../helpers/aiTask"

// LEV-631: a write of the month that is still running when the month is read
// again (a task rename, a save whose read returns after the cache dropped, or a
// write barrier flush beside a save of another view) keeps every change that
// was reported saved.

const logsDir = (vaultDir: string) => path.join(vaultDir, "TaskChute", "Logs")
const statePath = (vaultDir: string, monthKey: string) => path.join(logsDir(vaultDir), `${monthKey}-state.json`)
const inVault = (monthKey: string) => `TaskChute/Logs/${monthKey}-state.json`
const monthAhead = (today: string, years: number) => `${Number(today.slice(0, 4)) + years}${today.slice(4, 7)}`

function otherDayOf(today: string): string {
  const day = today.slice(8) === "01" ? "02" : "01"
  return `${today.slice(0, 8)}${day}`
}

const dayWith = (text: string, deletedPath?: string) => ({
  hiddenRoutines: [],
  deletedInstances: deletedPath
    ? [{ path: deletedPath, instanceId: "i-a", deletionType: "temporary", deletedAt: 1000 }]
    : [],
  duplicatedInstances: [],
  slotOverrides: {},
  orders: {},
  comments: [{ id: `c-${text}`, at: 1000, text, updatedAt: 1000 }],
})

type SavedDay = { comments?: Array<{ text: string }>; deletedInstances?: Array<{ path?: string }> }

function readDays(file: string): Record<string, SavedDay> | null {
  try {
    return (JSON.parse(fs.readFileSync(file, "utf8")) as { days: Record<string, SavedDay> }).days
  } catch {
    return null
  }
}

const commentsOn = (file: string, day: string) => readDays(file)?.[day]?.comments?.map((c) => c.text).sort() ?? []

/** Writes a file from outside Obsidian and waits until the vault knows it. */
async function writeOutside(page: Page, vaultDir: string, pathInVault: string, content: string) {
  const file = path.join(vaultDir, pathInVault)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
  await page.waitForFunction(
    ([p, size]) => {
      const vault = window.app.vault as unknown as { getAbstractFileByPath(path: string): { stat?: { size: number } } | null }
      return vault.getAbstractFileByPath(p)?.stat?.size === size
    },
    [pathInVault, Buffer.byteLength(content)] as const,
  )
}

async function enableDayComments(page: Page) {
  await page.evaluate(async (id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown>; saveSettings(): Promise<void> }
    plugin.settings.dayCommentsEnabled = true
    await plugin.saveSettings()
  }, PLUGIN_ID)
}

/**
 * Holds the visible view's write of the month, renames the task file while it
 * is held, and only then lets the write end. Returns whether the rename read
 * the month file while the write was held.
 */
async function renameWhileWriteHeld(page: Page, today: string, statePathInVault: string, from: string, to: string) {
  return page.evaluate(
    async ([day, state, oldPath, newPath]) => {
      const sleep = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms))
      const until = async (done: () => boolean, ms: number) => {
        const end = performance.now() + ms
        while (!done() && performance.now() < end) await sleep(10)
        return done()
      }
      type DayStore = {
        ensure(key: string): Promise<unknown>
        addCommentTo(key: string, comment: { text: string; at: number }): Promise<unknown>
      }
      type VaultFile = { path: string }
      type Vault = {
        modify(file: VaultFile, data: string, ...rest: unknown[]): Promise<void>
        read(file: VaultFile): Promise<string>
        getAbstractFileByPath(path: string): VaultFile | null
      }
      const app = window.app as unknown as {
        vault: Vault
        workspace: { getLeavesOfType(type: string): Array<{ view: unknown }> }
        fileManager: { renameFile(file: VaultFile, path: string): Promise<void> }
      }
      const vault = app.vault
      const visible = app.workspace.getLeavesOfType("taskchute-view")[0]?.view as { dayStateManager: DayStore } | undefined
      if (!visible) throw new Error("no visible view")
      const task = vault.getAbstractFileByPath(oldPath)
      if (!task) throw new Error("no task file")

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
        if (file.path === state && !held.used) {
          held.used = true
          held.now = true
          await released
          held.now = false
        }
        return modify(file, data, ...rest)
      }
      vault.read = async (file) => {
        if (held.now && file.path === state) held.readMeanwhile = true
        return read(file)
      }
      try {
        await visible.dayStateManager.ensure(day)
        await visible.dayStateManager.addCommentTo(day, { text: "from the visible view", at: Date.now() })
        if (!(await until(() => held.now, 5000))) throw new Error("the visible view did not start writing the month")
        await app.fileManager.renameFile(task, newPath)
        await until(() => held.readMeanwhile, 2000)
        // Time for a rename that read the file meanwhile to write it.
        await sleep(500)
        const readMeanwhile = held.readMeanwhile
        release()
        await sleep(1500)
        return readMeanwhile
      } finally {
        for (const key of ["modify", "read"] as const) {
          const descriptor = own[key]
          if (descriptor) Object.defineProperty(vault, key, descriptor)
          else delete (vault as Partial<Vault>)[key]
        }
        release()
      }
    },
    [today, statePathInVault, from, to] as const,
  )
}

/**
 * Starts saves of the 2nd and the 5th while the month is not cached, holds both
 * reads, lets the first read return and holds its write, drops the cache, lets
 * the second read return, and only then lets the write end.
 */
async function saveTwoDaysAcrossCacheDrop(page: Page, monthKey: string) {
  return page.evaluate(
    async ([id, month, state]) => {
      const sleep = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms))
      const until = async (done: () => boolean, ms: number) => {
        const end = performance.now() + ms
        while (!done() && performance.now() < end) await sleep(10)
        return done()
      }
      type DayState = Record<string, unknown>
      type VaultFile = { path: string }
      type Vault = {
        modify(file: VaultFile, data: string, ...rest: unknown[]): Promise<void>
        read(file: VaultFile): Promise<string>
      }
      const plugin = window.app.plugins.plugins[id] as {
        dayStateService: { saveDay(date: Date, state: DayState): Promise<void>; clearCache(): void }
      }
      const vault = window.app.vault as unknown as Vault
      const modify = vault.modify.bind(vault)
      const read = vault.read.bind(vault)
      const own = {
        modify: Object.getOwnPropertyDescriptor(vault, "modify"),
        read: Object.getOwnPropertyDescriptor(vault, "read"),
      }
      const heldReads: Array<() => void> = []
      let writeHeld = false
      let releaseWrite: () => void = () => undefined
      const writeReleased = new Promise<void>((resolve) => {
        releaseWrite = resolve
      })
      let readsSeen = 0
      vault.read = (file) => {
        if (file.path !== state || readsSeen >= 2) return read(file)
        readsSeen += 1
        return new Promise<string>((resolve, reject) => {
          heldReads.push(() => void read(file).then(resolve, reject))
        })
      }
      vault.modify = async (file, data, ...rest) => {
        if (file.path === state && !writeHeld) {
          writeHeld = true
          await writeReleased
        }
        return modify(file, data, ...rest)
      }
      const [year, monthNumber] = month.split("-").map(Number)
      const day = (text: string): DayState => ({
        hiddenRoutines: [],
        deletedInstances: [],
        duplicatedInstances: [],
        slotOverrides: {},
        orders: {},
        comments: [{ id: text, at: 2000, text, updatedAt: 2000 }],
      })
      try {
        plugin.dayStateService.clearCache()
        const saves = Promise.all([
          plugin.dayStateService.saveDay(new Date(year, monthNumber - 1, 2), day("on the 2nd")),
          plugin.dayStateService.saveDay(new Date(year, monthNumber - 1, 5), day("on the 5th")),
        ])
        if (!(await until(() => heldReads.length === 2, 5000))) throw new Error("the two saves did not both read the month")
        heldReads[0]()
        if (!(await until(() => writeHeld, 5000))) throw new Error("the first save did not start writing the month")
        plugin.dayStateService.clearCache()
        heldReads[1]()
        await sleep(500)
        releaseWrite()
        await saves
        await sleep(500)
      } finally {
        for (const key of ["modify", "read"] as const) {
          const descriptor = own[key]
          if (descriptor) Object.defineProperty(vault, key, descriptor)
          else delete (vault as Partial<Vault>)[key]
        }
        for (const go of heldReads) go()
        releaseWrite()
      }
    },
    [PLUGIN_ID, monthKey, inVault(monthKey)] as const,
  )
}

/**
 * Holds the first write of the month (a save of the 2nd from one view), then
 * starts a write barrier flush of the 5th from a second view and a save of the
 * 7th from a third, and only then lets the write end.
 */
async function flushBesideSaveWhileWriteHeld(page: Page, monthKey: string) {
  return page.evaluate(
    async ([id, month, state]) => {
      const sleep = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms))
      const until = async (done: () => boolean, ms: number) => {
        const end = performance.now() + ms
        while (!done() && performance.now() < end) await sleep(10)
        return done()
      }
      type DayState = Record<string, unknown>
      type VaultFile = { path: string }
      type Vault = { modify(file: VaultFile, data: string, ...rest: unknown[]): Promise<void> }
      type Files = {
        saveDay(date: Date, state: DayState): Promise<void>
        mergeAndSaveMonth(monthKey: string, days: Map<string, DayState>): Promise<void>
        forView(): Files
      }
      const plugin = window.app.plugins.plugins[id] as { dayStateService: Files }
      const vault = window.app.vault as unknown as Vault
      const modify = vault.modify.bind(vault)
      const own = Object.getOwnPropertyDescriptor(vault, "modify")
      let writeHeld = false
      let releaseWrite: () => void = () => undefined
      const writeReleased = new Promise<void>((resolve) => {
        releaseWrite = resolve
      })
      vault.modify = async (file, data, ...rest) => {
        if (file.path === state && !writeHeld) {
          writeHeld = true
          await writeReleased
        }
        return modify(file, data, ...rest)
      }
      const [year, monthNumber] = month.split("-").map(Number)
      const day = (text: string): DayState => ({
        hiddenRoutines: [],
        deletedInstances: [],
        duplicatedInstances: [],
        slotOverrides: {},
        orders: {},
        comments: [{ id: text, at: 2000, text, updatedAt: 2000 }],
      })
      const [a, b, c] = [plugin.dayStateService.forView(), plugin.dayStateService.forView(), plugin.dayStateService.forView()]
      try {
        const first = a.saveDay(new Date(year, monthNumber - 1, 2), day("on the 2nd"))
        if (!(await until(() => writeHeld, 5000))) throw new Error("the first save did not start writing the month")
        const flushing = b.mergeAndSaveMonth(month, new Map([[`${month}-05`, day("on the 5th")]]))
        const second = c.saveDay(new Date(year, monthNumber - 1, 7), day("on the 7th"))
        await sleep(500)
        releaseWrite()
        await Promise.all([first, flushing, second])
        await sleep(500)
      } finally {
        if (own) Object.defineProperty(vault, "modify", own)
        else delete (vault as Partial<Vault>).modify
        releaseWrite()
      }
    },
    [PLUGIN_ID, monthKey, inVault(monthKey)] as const,
  )
}

test("renaming a task file while a save of its month is being written keeps the save and the rename", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  await enableDayComments(page)
  const today = await todayKey(page)
  const monthKey = today.slice(0, 7)
  const otherDay = otherDayOf(today)
  const from = "TaskChute/Tasks/before rename.md"
  const to = "TaskChute/Tasks/after rename.md"
  await writeOutside(page, vaultDir, from, "# before rename\n")
  await writeOutside(
    page,
    vaultDir,
    inVault(monthKey),
    JSON.stringify({ days: { [otherDay]: dayWith("kept comment", from) }, metadata: { version: "1.0" } }, null, 2),
  )
  await openTaskChute(page)

  const readMeanwhile = await renameWhileWriteHeld(page, today, inVault(monthKey), from, to)
  console.log(`the rename read the month file while the write was held: ${readMeanwhile}`)

  const file = statePath(vaultDir, monthKey)
  await expect
    .poll(() => ({
      today: commentsOn(file, today),
      otherDay: commentsOn(file, otherDay),
      renamed: readDays(file)?.[otherDay]?.deletedInstances?.map((entry) => entry.path) ?? [],
    }))
    .toEqual({ today: ["from the visible view"], otherDay: ["kept comment"], renamed: [to] })
  expect(obsidian.errors, "unexpected console errors").toEqual([])
})

test("two saves whose reads straddle a cache drop both keep their day", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  const monthKey = monthAhead(await todayKey(page), 3)
  await writeOutside(
    page,
    vaultDir,
    inVault(monthKey),
    JSON.stringify({ days: { [`${monthKey}-01`]: dayWith("kept comment") }, metadata: { version: "1.0" } }, null, 2),
  )
  await openTaskChute(page)

  await saveTwoDaysAcrossCacheDrop(page, monthKey)

  const file = statePath(vaultDir, monthKey)
  await expect
    .poll(() => ({
      first: commentsOn(file, `${monthKey}-01`),
      second: commentsOn(file, `${monthKey}-02`),
      fifth: commentsOn(file, `${monthKey}-05`),
    }))
    .toEqual({ first: ["kept comment"], second: ["on the 2nd"], fifth: ["on the 5th"] })
  expect(obsidian.errors, "unexpected console errors").toEqual([])
})

test("a write barrier flush and a save of another view that both wait for a write keep every day", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  const monthKey = monthAhead(await todayKey(page), 4)
  await writeOutside(
    page,
    vaultDir,
    inVault(monthKey),
    JSON.stringify({ days: { [`${monthKey}-01`]: dayWith("kept comment") }, metadata: { version: "1.0" } }, null, 2),
  )
  await openTaskChute(page)

  await flushBesideSaveWhileWriteHeld(page, monthKey)

  const file = statePath(vaultDir, monthKey)
  await expect
    .poll(() => ({
      first: commentsOn(file, `${monthKey}-01`),
      second: commentsOn(file, `${monthKey}-02`),
      fifth: commentsOn(file, `${monthKey}-05`),
      seventh: commentsOn(file, `${monthKey}-07`),
    }))
    .toEqual({ first: ["kept comment"], second: ["on the 2nd"], fifth: ["on the 5th"], seventh: ["on the 7th"] })
  expect(obsidian.errors, "unexpected console errors").toEqual([])
})
