import fs from "node:fs"
import path from "node:path"
import type { Locator, Page, TestInfo } from "@playwright/test"
import { PLUGIN_ID, TASK_FOLDER, openTaskChute } from "./aiTask"
import { reindexVault } from "./vault"

// LEV-665: does an opened day turn empty in a real Obsidian? Shared by the
// e1-*.spec.ts measurements. They judge nothing: every value is printed as an
// `E1 {json}` line, the counts as `E1_SUM`, the order of events as `E1_TRACE`.

export const BIG = process.env.E1_LOAD === "large"
export const LOAD = BIG ? "large" : "small"
/** Task notes beside the ones with rows; the list reads each one at every load. */
export const FILLER_NOTES = Number(process.env.E1_NOTES ?? (BIG ? 300 : 30))
const MONTH_BYTES = 400_000

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** mulberry32: the same delays in every run. */
export function random(seed: number): () => number {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const pad = (n: number) => String(n).padStart(2, "0")
export const keyOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number)
  return keyOf(new Date(y, m - 1, d + n))
}
export const TODAY = keyOf(new Date())

// --- the vault ---------------------------------------------------------------

export const routine = (n: number) => `${TASK_FOLDER}/Routine ${n}.md`
export const taskId = (n: number) => `tc-task-e1-${n}`
export const once = (day: string) => `${TASK_FOLDER}/Once ${day}.md`
export const filler = (n: number) => `${TASK_FOLDER}/Later ${n}.md`
const RECIPE = "TaskChute/Recipes/Weekly.md"

function note(fields: string[], body = "Some text the note holds."): string {
  return ["---", "tags:", "  - task", ...fields, "---", "", "# Note", "", body, ""].join("\n")
}
export const onceNote = (day: string) => note([`target_date: "${day}"`])
const routineFields = (id: string, start: string) => [
  `taskId: ${id}`,
  "isRoutine: true",
  "routine_type: daily",
  "routine_interval: 1",
  "routine_enabled: true",
  `routine_start: "${start}"`,
]
export const fillerNote = (n: number, body?: string) => note(routineFields(`tc-task-later-${n}`, "2099-01-01"), body)

function recipeNote(): string {
  return [
    "---",
    "taskchute_recipe: true",
    "taskchute_recipe_version: 2",
    'title: "Weekly"',
    "---",
    "",
    "<!-- taskchute-recipe:goal:start -->",
    "<!-- taskchute-recipe:goal:end -->",
    "<!-- taskchute-recipe:checklist:start -->",
    ...["One", "Two", "Three", "Four", "Five", "Six"].map(
      (text, i) => `- [ ] ${text} <!-- taskchute-step-id: step-${i + 1} -->`,
    ),
    "<!-- taskchute-recipe:checklist:end -->",
    "<!-- taskchute-recipe:quality-checklist:start -->",
    "<!-- taskchute-recipe:quality-checklist:end -->",
    "<!-- taskchute-recipe:constraints:start -->",
    "<!-- taskchute-recipe:constraints:end -->",
    "",
  ].join("\n")
}

export interface Day {
  hiddenRoutines: Array<{ path: string; instanceId: string | null; hiddenAt?: number }>
  deletedInstances: Array<{
    instanceId?: string
    path?: string
    deletionType?: string
    taskId?: string
    timestamp?: number
    deletedAt?: number
  }>
  duplicatedInstances: Array<{
    instanceId: string
    originalPath: string
    slotKey?: string
    originalSlotKey?: string
    timestamp?: number
    createdMillis?: number
    originalTaskId?: string
  }>
  slotOverrides: Record<string, string>
  slotOverridesMeta?: Record<string, { slotKey: string; updatedAt: number }>
  orders: Record<string, number>
  ordersMeta?: Record<string, { order: number; updatedAt: number }>
  recipeProgress?: Record<
    string,
    { recipePath: string; checkedStepIds: string[]; stepOrder?: string[]; updatedAt: number }
  >
  comments?: Array<{ id: string; at: number; text: string; updatedAt: number; instanceId?: string }>
}
export interface Month {
  days: Record<string, Day>
  metadata: { version: string; lastUpdated: string }
}

export const copyId = (day: string, n: number) => `${routine(1)}_${day}_1700000000000_seed${n}`
const recipeKey = `task:${taskId(5)}::${RECIPE}`

/**
 * A day in use, with the 8 records `gone` looks for: routine 1 has two copies
 * (one commented on), 2 a moved slot, 3 is hidden, 4 deleted for the day, 5 one
 * checked recipe step, and the day itself a comment.
 */
export function seededDay(day: string): Day {
  const [y, m, d] = day.split("-").map(Number)
  const at = new Date(y, m - 1, d, 9).getTime()
  const orders: Day["orders"] = {}
  const ordersMeta: NonNullable<Day["ordersMeta"]> = {}
  const keys = [`${taskId(1)}::none`, `${taskId(5)}::none`, `${copyId(day, 1)}::none`, `${copyId(day, 2)}::none`]
  for (const [i, key] of [...keys, `${taskId(2)}::16:00-0:00`].entries()) {
    orders[key] = (i + 1) * 100
    ordersMeta[key] = { order: (i + 1) * 100, updatedAt: at }
  }
  return {
    hiddenRoutines: [{ path: routine(3), instanceId: null, hiddenAt: at }],
    deletedInstances: [
      {
        instanceId: `${routine(4)}_${day}_base`,
        path: routine(4),
        deletionType: "temporary",
        taskId: taskId(4),
        timestamp: at,
        deletedAt: at,
      },
    ],
    duplicatedInstances: [1, 2].map((n) => ({
      instanceId: copyId(day, n),
      originalPath: routine(1),
      slotKey: "none",
      originalSlotKey: "none",
      timestamp: at + n,
      createdMillis: at + n,
      originalTaskId: taskId(1),
    })),
    slotOverrides: { [taskId(2)]: "16:00-0:00" },
    slotOverridesMeta: { [taskId(2)]: { slotKey: "16:00-0:00", updatedAt: at } },
    orders,
    ordersMeta,
    recipeProgress: {
      [recipeKey]: {
        recipePath: RECIPE,
        checkedStepIds: ["step-1"],
        stepOrder: [1, 2, 3, 4, 5, 6].map((n) => `step-${n}`),
        updatedAt: at,
      },
    },
    comments: [
      { id: `day-${day}`, at, text: `Comment on ${day}`, updatedAt: at },
      { id: `row-${day}`, at, text: "Comment on the first copy", updatedAt: at, instanceId: copyId(day, 1) },
    ],
  }
}

/** Which of the 8 seeded records of `day` are not in `state`. */
export function gone(day: string, state: Day | null | undefined): string[] {
  const found: Record<string, boolean | undefined> = {
    copy1: state?.duplicatedInstances?.some((x) => x.instanceId === copyId(day, 1)),
    copy2: state?.duplicatedInstances?.some((x) => x.instanceId === copyId(day, 2)),
    comment: state?.comments?.some((x) => x.id === `day-${day}`),
    rowComment: state?.comments?.some((x) => x.id === `row-${day}`),
    deletion: state?.deletedInstances?.some((x) => x.instanceId === `${routine(4)}_${day}_base`),
    hidden: state?.hiddenRoutines?.some((x) => x.path === routine(3)),
    slot: state?.slotOverrides ? taskId(2) in state.slotOverrides : false,
    recipe: state?.recipeProgress?.[recipeKey]?.checkedStepIds.includes("step-1"),
  }
  return Object.keys(found).filter((name) => !found[name])
}

export function monthText(days: string[], large: boolean): string {
  const month: Month = { days: {}, metadata: { version: "1.0", lastUpdated: "2024-01-01T00:00:00.000Z" } }
  for (const day of days) month.days[day] = seededDay(day)
  let text = JSON.stringify(month, null, 2)
  for (let i = 0; large && text.length < MONTH_BYTES; i++) {
    for (const day of days) {
      const state = month.days[day]
      const at = state.comments![0].at + i
      state.comments!.push({
        id: `more-${day}-${i}`,
        at,
        text: `Note ${i}: ${"what was done and what is next. ".repeat(6)}`,
        updatedAt: at,
        instanceId: `${TASK_FOLDER}/Gone ${i}.md_${day}_base`,
      })
      const key = `tc-task-gone-${i}::none`
      state.orders[key] = 1000 + i
      state.ordersMeta![key] = { order: 1000 + i, updatedAt: at }
    }
    text = JSON.stringify(month, null, 2)
  }
  return text
}

/**
 * `count` day changes a → b, each onto a day no other one uses. A small month
 * holds two days in use (about 5 KB), a large one every day (about 400 KB).
 */
export function dayChanges(count: number, from = "2018-01"): Array<{ a: string; b: string }> {
  const out: Array<{ a: string; b: string }> = []
  let [y, m] = from.split("-").map(Number)
  while (out.length < count) {
    for (const d of BIG ? [2, 5, 8, 11, 14, 17, 20, 23, 26] : [5, 20]) {
      if (out.length < count) out.push({ a: `${y}-${pad(m)}-${pad(d - 1)}`, b: `${y}-${pad(m)}-${pad(d)}` })
    }
    m += 1
    if (m > 12) {
      m = 1
      y += 1
    }
  }
  return out
}

export const statePath = (month: string) => `TaskChute/Logs/${month}-state.json`

/** Month files in which `days` are in use (in a large vault, every day of their months). */
export function monthFiles(days: string[]): Record<string, string> {
  const months = new Map<string, Set<string>>()
  for (const day of days) {
    const month = day.slice(0, 7)
    const set = months.get(month) ?? new Set<string>()
    set.add(day)
    if (BIG) for (let d = 1; d <= 28; d++) set.add(`${month}-${pad(d)}`)
    months.set(month, set)
  }
  return Object.fromEntries(
    Array.from(months, ([month, set]) => [statePath(month), monthText(Array.from(set).sort(), BIG)]),
  )
}

export function vaultFiles(extra: Record<string, string> = {}): Record<string, string> {
  const files: Record<string, string> = { [RECIPE]: recipeNote() }
  for (const n of [1, 2, 3, 4, 5]) {
    files[routine(n)] = note([
      ...routineFields(taskId(n), "2015-01-01"),
      ...(n === 5 ? [`recipe: "[[${RECIPE}]]"`] : []),
    ])
  }
  for (let i = 0; i < FILLER_NOTES; i++) files[filler(i)] = fillerNote(i)
  return { ...files, ...extra }
}

/** The month as the file has it now; read again while it is half written. */
export function readMonth(vaultDir: string, month: string): Month {
  const file = path.join(vaultDir, statePath(month))
  for (let i = 0; ; i++) {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8")) as Month
    } catch (error) {
      if (i > 100) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5)
    }
  }
}
export const fileDay = (vaultDir: string, day: string): Day | undefined =>
  readMonth(vaultDir, day.slice(0, 7)).days[day]

/**
 * The month as another device saved it: the file as it is, with one more
 * comment on `day`. Nothing is taken away.
 */
export function changedElsewhere(vaultDir: string, day: string, id: string): string {
  const month = readMonth(vaultDir, day.slice(0, 7))
  const state = (month.days[day] ??= seededDay(day))
  const at = Date.now()
  state.comments = [...(state.comments ?? []), { id, at, text: `From another device ${id}`, updatedAt: at }]
  month.metadata.lastUpdated = new Date(at).toISOString()
  return JSON.stringify(month, null, 2)
}

// --- what happens inside Obsidian --------------------------------------------

/** t: ms on the page's clock. v: which TaskChute screen (v1, v2, …). on: while a load held the write barrier. */
export interface Ev {
  t: number
  ev: string
  v?: string
  day?: string
  by?: string
  n?: number
  on?: boolean
}

interface Store {
  cache: Map<string, Day>
  currentState: Day | null
  barrierDepth: number
  options: { getCurrentDateString(): string }
}
export interface View {
  dayStateManager: Store & { isBarrierActive(): boolean }
  taskInstances: Array<{ instanceId: string; task: { path: string } }>
  taskMutationService: { moveInstanceToSlot(inst: unknown, slot: string): Promise<void> }
  taskHeaderController: { refreshDateLabel(): void }
  currentDate: Date
  containerEl: HTMLElement
  getCurrentDateString(): string
  reloadTasksAndRestore(options: { runBoundaryCheck?: boolean; clearDayStateCache?: string }): Promise<void>
}
export interface Recorder {
  ev: Ev[]
  open: number
  slowState: number
  slowNote: { path: string; ms: number } | null
  log(e: Omit<Ev, "t">): void
  name(store: unknown): string
}
export interface E1Window {
  __e1: Recorder
  __e1View(n?: number): View
}

/**
 * Notes what the plugin does without changing it: each wrapped method runs as
 * it is and hands back its own promise. The switches that do change something
 * (slowState, slowNote: hold a read back) are off unless a test named DELAYED
 * turns them on.
 */
export async function record(page: Page): Promise<void> {
  await page.evaluate((id) => {
    const w = window as unknown as E1Window
    if (w.__e1) return
    const leaves = () => window.app.workspace.getLeavesOfType("taskchute-view") as unknown as Array<{ view: View }>
    w.__e1View = (n = 0) => leaves()[n].view
    const names = new WeakMap<object, string>()
    let count = 0
    const name = (store: unknown) => {
      if (!store || typeof store !== "object") return "?"
      let known = names.get(store)
      if (!known) names.set(store, (known = `v${++count}`))
      return known
    }
    const e1: Recorder = {
      ev: [],
      open: 0,
      slowState: 0,
      slowNote: null,
      name,
      log: (e) => {
        e1.ev.push({ t: Math.round(performance.now() * 10) / 10, ...e })
      },
    }
    w.__e1 = e1
    const caller = () =>
      (new Error().stack ?? "")
        .split("\n")
        .slice(4, 11)
        .map((line) => /at (?:async )?(?:new )?(?:[\w$]+\.)?([\w$<>]+)/.exec(line)?.[1] ?? "?")
        .join("<")
    type Fn = (this: unknown, ...args: unknown[]) => unknown
    const wrap = (
      target: object,
      method: string,
      around: (self: unknown, args: unknown[], run: () => unknown) => unknown,
    ) => {
      const holder = target as Record<string, Fn>
      const original = holder[method]
      if (typeof original !== "function") throw new Error(`no method ${method}`)
      holder[method] = function (this: unknown, ...args: unknown[]) {
        return around(this, args, () => original.apply(this, args))
      }
    }
    const after = (result: unknown, then: () => void) => {
      void Promise.resolve(result).then(then, then)
      return result
    }

    const view = leaves()[0].view
    const store = Object.getPrototypeOf(view.dayStateManager) as object
    const marks = (day?: Day) => (day ? (day.duplicatedInstances?.length ?? 0) + (day.comments?.length ?? 0) : -1)
    wrap(store, "getStateFor", (self, args, run) => {
      const s = self as Store
      const day = (args[0] as string | undefined) ?? s.options.getCurrentDateString()
      if (!s.cache.has(day)) e1.log({ ev: "EMPTY-MADE", v: name(s), day, by: caller(), on: s.barrierDepth > 0 })
      return run()
    })
    wrap(store, "getCurrent", (self, _args, run) => {
      const s = self as Store
      const day = s.options.getCurrentDateString()
      if (!s.currentState && !s.cache.has(day)) {
        e1.log({ ev: "EMPTY-MADE", v: name(s), day, by: caller(), on: s.barrierDepth > 0 })
      }
      return run()
    })
    wrap(store, "clear", (self, args, run) => {
      e1.log({ ev: "clear", v: name(self), day: (args[0] as string | undefined) ?? "all" })
      return run()
    })
    wrap(store, "ensure", (self, args, run) => {
      const s = self as Store
      const day = (args[0] as string | undefined) ?? s.options.getCurrentDateString()
      if (s.cache.has(day)) return run()
      e1.log({ ev: "read+", v: name(s), day })
      return after(run(), () => e1.log({ ev: "read-", v: name(s), day, n: marks(s.cache.get(day)) }))
    })
    wrap(store, "beginWriteBarrier", (self, _args, run) => {
      e1.log({ ev: "load+", v: name(self) })
      return run()
    })
    wrap(store, "endWriteBarrier", (self, _args, run) =>
      after(run(), () => e1.log({ ev: "load-", v: name(self) })),
    )
    wrap(store, "persist", (self, args, run) => {
      e1.log({ ev: "persist", v: name(self), day: args[0] as string | undefined })
      return run()
    })

    const proto = Object.getPrototypeOf(view) as object
    const nameOf = (self: unknown) => name((self as View).dayStateManager)
    wrap(proto, "reloadTasksAndRestore", (self, args, run) => {
      const mode = (args[0] as { clearDayStateCache?: string } | undefined)?.clearDayStateCache ?? "current"
      e1.log({ ev: "reload+", v: nameOf(self), by: mode, day: (self as View).getCurrentDateString() })
      e1.open += 1
      return after(run(), () => {
        e1.open -= 1
        e1.log({ ev: "reload-", v: nameOf(self) })
      })
    })
    wrap(proto, "renderTaskList", (self, _args, run) => {
      const result = run()
      const v = nameOf(self)
      const day = (self as View).getCurrentDateString()
      e1.log({ ev: "render", v, day, n: (self as View).containerEl.querySelectorAll(".task-item").length })
      requestAnimationFrame(() => e1.log({ ev: "paint", v, day }))
      return result
    })
    wrap(proto, "scheduleExternalStateChangeProcessing", (self, _args, run) => {
      e1.log({ ev: "outside-change", v: nameOf(self), on: (self as View).dayStateManager.isBarrierActive() })
      return run()
    })
    const service = (window.app.plugins.plugins[id] as { dayStateService: object }).dayStateService
    const servicePrototype = Object.getPrototypeOf(service) as object
    wrap(servicePrototype, "mergeExternalChange", (_self, _args, run) => {
      e1.log({ ev: "merge+" })
      e1.open += 1
      const result = run() as Promise<{ affectedDateKeys: string[] } | null>
      void result.then(
        (r) => {
          e1.open -= 1
          e1.log({ ev: "merge-", n: r?.affectedDateKeys.length ?? -1 })
        },
        () => {
          e1.open -= 1
          e1.log({ ev: "merge-failed" })
        },
      )
      return result
    })
    wrap(servicePrototype, "writeMonthNow", (_self, args, run) => {
      e1.log({ ev: "write+", day: args[0] as string })
      return after(run(), () => e1.log({ ev: "write-" }))
    })

    const vault = window.app.vault as unknown as { read(file: { path: string }): Promise<string> }
    const read = vault.read.bind(vault)
    vault.read = (file) => {
      const ms =
        e1.slowState > 0 && file.path.endsWith("-state.json")
          ? e1.slowState
          : e1.slowNote?.path === file.path
            ? e1.slowNote.ms
            : 0
      if (ms === 0) return read(file)
      return new Promise<void>((resolve) => {
        window.setTimeout(resolve, ms)
      }).then(() => read(file))
    }

    for (const type of ["pointerdown", "click", "change"]) {
      document.addEventListener(
        type,
        (event) => {
          const el = event.target instanceof Element ? event.target : null
          const hit = el?.closest("button, .tooltip-item, input, label, .drag-handle, .task-item") ?? el
          const row = el?.closest(".task-item")?.getAttribute("data-instance-id") ?? ""
          e1.log({
            ev: type,
            by: String(hit?.getAttribute("class") ?? hit?.tagName ?? "?").slice(0, 60),
            day: /_(\d{4}-\d\d-\d\d)_/.exec(row)?.[1],
          })
        },
        true,
      )
    }
    new MutationObserver((changes) => {
      for (const change of changes) {
        for (const node of Array.from(change.addedNodes)) {
          if (!(node instanceof HTMLElement)) continue
          const notice = node.classList.contains("notice") ? node : node.querySelector(".notice")
          if (notice) e1.log({ ev: "NOTICE", by: (notice.textContent ?? "").slice(0, 120) })
        }
      }
    }).observe(document.body, { childList: true, subtree: true })
  }, PLUGIN_ID)
}

export async function start(page: Page): Promise<void> {
  await reindexVault(page)
  await page.evaluate(async (id) => {
    const plugin = window.app.plugins.plugins[id] as {
      settings: Record<string, unknown>
      saveSettings(): Promise<void>
    }
    plugin.settings.recipeFeatureEnabled = true
    plugin.settings.dayCommentsEnabled = true
    await plugin.saveSettings()
  }, PLUGIN_ID)
  await page.waitForFunction(
    (paths) => {
      const app = window.app as unknown as {
        metadataCache: { getCache(path: string): { frontmatter?: unknown } | null }
      }
      return paths.every((p) => !!app.metadataCache.getCache(p)?.frontmatter)
    },
    [routine(1), routine(5), RECIPE, filler(FILLER_NOTES - 1)],
    { timeout: 60_000 },
  )
  await openTaskChute(page)
  await page.locator(".taskchute-view-root .task-item").first().waitFor()
  await record(page)
  await settle(page)
}

/** Waits until nothing has happened for `quiet` ms (the plugin's own waits are 500 ms). */
export async function settle(page: Page, quiet = 850): Promise<void> {
  await page.waitForFunction(
    (ms) => {
      const { ev, open } = (window as unknown as E1Window).__e1
      const last = ev.length > 0 ? ev[ev.length - 1].t : 0
      return open === 0 && performance.now() - last > ms
    },
    quiet,
    { polling: 50, timeout: 60_000 },
  )
}

/** Preparation, not a measured step: puts screen `n` on `day`. */
export async function showDay(page: Page, day: string, n = 0): Promise<void> {
  await page.evaluate(
    async ([key, index]) => {
      const view = (window as unknown as E1Window).__e1View(index)
      const [y, m, d] = key.split("-").map(Number)
      view.currentDate = new Date(y, m - 1, d)
      view.taskHeaderController.refreshDateLabel()
      await view.reloadTasksAndRestore({ runBoundaryCheck: true })
    },
    [day, n] as const,
  )
  await settle(page)
}

export const mark = (page: Page) => page.evaluate(() => (window as unknown as E1Window).__e1.ev.length)
export const eventsFrom = (page: Page, from: number): Promise<Ev[]> =>
  page.evaluate((n) => (window as unknown as E1Window).__e1.ev.slice(n), from)

export interface Look {
  held: Day | null
  rows: string[]
  day: string
}
/** What screen `n` holds for `day` in memory, and the rows it shows now. */
export const look = (page: Page, day: string, n = 0): Promise<Look> =>
  page.evaluate(
    ([key, index]) => {
      const view = (window as unknown as E1Window).__e1View(index)
      const held = view.dayStateManager.cache.get(key)
      return {
        held: held ? (JSON.parse(JSON.stringify(held)) as Day) : null,
        rows: Array.from(view.containerEl.querySelectorAll(".task-item")).map(
          (el) => el.getAttribute("data-instance-id") ?? "",
        ),
        day: view.getCurrentDateString(),
      }
    },
    [day, n] as const,
  )

/**
 * EMPTY: all 8 records of the day are gone from what the screen holds, which is
 * what it saves next. LOSS: some are. FILE-LOSS: only the file has lost some.
 * ok: none. unread: the screen does not hold the day at all, so nothing can be
 * said (the round went wrong).
 */
export interface Verdict {
  verdict: "EMPTY" | "LOSS" | "FILE-LOSS" | "ok" | "unread"
  heldGone: string[]
  fileGone: string[]
  /** Seeded copies on screen (2 when all is well), and hidden or deleted rows on screen (0). */
  copiesShown: number
  hiddenShown: number
  shows: string
}
export async function judge(page: Page, vaultDir: string, day: string, n = 0): Promise<Verdict> {
  const seen = await look(page, day, n)
  const heldGone = gone(day, seen.held)
  const fileGone = gone(day, fileDay(vaultDir, day))
  let verdict: Verdict["verdict"] = "ok"
  if (!seen.held) verdict = "unread"
  else if (heldGone.length === 8) verdict = "EMPTY"
  else if (heldGone.length > 0) verdict = "LOSS"
  else if (fileGone.length > 0) verdict = "FILE-LOSS"
  return {
    verdict,
    heldGone,
    fileGone,
    copiesShown: seen.rows.filter((id) => id === copyId(day, 1) || id === copyId(day, 2)).length,
    hiddenShown: seen.rows.filter((id) => id.startsWith(routine(3)) || id.startsWith(routine(4))).length,
    shows: seen.day,
  }
}

// --- hands -------------------------------------------------------------------

export const nextArrow = (page: Page) => page.locator(".taskchute-view-root .date-nav-arrow").last()
export const prevArrow = (page: Page) => page.locator(".taskchute-view-root .date-nav-arrow").first()
export const rowOf = (page: Page, notePath: string) =>
  page.locator(`.taskchute-view-root .task-item[data-task-path="${notePath}"]`).first()

export interface Point {
  x: number
  y: number
}
export async function centre(target: Locator): Promise<Point> {
  await target.scrollIntoViewIfNeeded({ timeout: 3_000 })
  const box = await target.boundingBox({ timeout: 3_000 })
  if (!box) throw new Error("not on screen")
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}
/** A press of the mouse: it goes there, goes down, and comes up 60 ms later. */
export async function press(page: Page, at: Point): Promise<void> {
  await page.mouse.move(at.x, at.y, { steps: 4 })
  await page.mouse.down()
  await sleep(60)
  await page.mouse.up()
}
export const pressOn = async (page: Page, target: Locator) => press(page, await centre(target))

/** Between two presses of one hand that goes from one button to another. */
export const HAND = 250

export async function duplicateByHand(page: Page, notePath: string): Promise<void> {
  await pressOn(page, rowOf(page, notePath).locator(".settings-task-button"))
  await sleep(HAND)
  await pressOn(page, page.locator(".task-settings-tooltip .tooltip-item", { hasText: "Duplicate" }))
}
export async function deleteByHand(page: Page, notePath: string): Promise<void> {
  await pressOn(page, rowOf(page, notePath).locator(".settings-task-button"))
  await sleep(HAND)
  await pressOn(page, page.locator(".task-settings-tooltip .delete-item"))
  const confirm = page.locator(".modal-container .mod-warning")
  await confirm.waitFor({ timeout: 3_000 })
  await sleep(HAND)
  await pressOn(page, confirm)
}
/** Drags the row onto a slot's heading: about 300 ms from the press to the drop. */
export async function moveByHand(page: Page, notePath: string, slot = "8:00-12:00"): Promise<void> {
  const from = await centre(rowOf(page, notePath).locator(".drag-handle"))
  const to = await centre(page.locator(".taskchute-view-root .time-slot-header", { hasText: slot }).first())
  await page.mouse.move(from.x, from.y, { steps: 3 })
  await page.mouse.down()
  for (let i = 1; i <= 10; i++) {
    await page.mouse.move(from.x + ((to.x - from.x) * i) / 10, from.y + ((to.y - from.y) * i) / 10)
    await sleep(25)
  }
  await page.mouse.up()
}
export const recipeBox = (page: Page, n: number) =>
  page.locator(".recipe-run-popover .recipe-run-step-check input").nth(n)
export async function openRecipe(page: Page): Promise<void> {
  await pressOn(page, rowOf(page, routine(5)).locator(".recipe-task-badge"))
  await recipeBox(page, 0).waitFor({ timeout: 3_000 })
}
/** Checks the third step in an open recipe window, or opens it first. */
export async function checkByHand(page: Page): Promise<void> {
  if (!(await recipeBox(page, 0).isVisible())) {
    await openRecipe(page)
    await sleep(HAND)
  }
  await pressOn(page, recipeBox(page, 2))
}

export const ACTIONS = ["move", "duplicate", "delete", "recipe"] as const
export type Action = (typeof ACTIONS)[number]
export async function byHand(page: Page, action: Action, notePath = routine(1)): Promise<void> {
  if (action === "move") await moveByHand(page, notePath)
  else if (action === "duplicate") await duplicateByHand(page, notePath)
  else if (action === "delete") await deleteByHand(page, notePath)
  else await checkByHand(page)
}

/** Closes what a round left open, so that the next one starts from the list. */
export async function tidy(page: Page): Promise<void> {
  await page.mouse.up()
  for (let i = 0; i < 3; i++) await page.keyboard.press("Escape")
  await page.mouse.move(5, 5)
}

// --- output ------------------------------------------------------------------

export type Row = Record<string, unknown>

export class Report {
  readonly rows: Row[] = []
  private losses = 0
  private calm = 0
  constructor(
    readonly test: string,
    private readonly info: TestInfo,
  ) {
    this.line("E1_START", { test, load: LOAD, notes: FILLER_NOTES, today: TODAY, clock: new Date().toString() })
  }
  line(tag: string, value: unknown): void {
    console.log(`${tag} ${typeof value === "string" ? value : JSON.stringify(value)}`)
  }
  add(row: Row): void {
    const full = { test: this.test, load: LOAD, ...row }
    this.rows.push(full)
    this.line("E1", full)
  }
  /** The order of events: of the first 6 rounds with a loss, and of 2 without. */
  trace(label: string, events: Ev[], loss: boolean): void {
    if (loss ? this.losses++ >= 6 : this.calm++ >= 2) return
    const start = events[0]?.t ?? 0
    const text = events.map((e) =>
      [
        `+${(e.t - start).toFixed(1)}`,
        e.v ?? "-",
        e.ev,
        e.day ?? "",
        e.n === undefined ? "" : `n=${e.n}`,
        e.on === undefined ? "" : `loading=${e.on}`,
        e.by ? `[${e.by}]` : "",
      ]
        .filter(Boolean)
        .join(" "),
    )
    this.line("E1_TRACE", `${this.test} ${LOAD} ${label}\n    ${text.slice(0, 200).join("\n    ")}`)
  }
  error(label: string, error: unknown): void {
    this.line("E1_ERR", { test: this.test, load: LOAD, label, error: String(error).slice(0, 400) })
  }
  /** How often each verdict came, by the named fields. */
  tally(by: string[], pick: (row: Row) => boolean = (row) => row.after === undefined): void {
    const groups = new Map<string, Record<string, number>>()
    for (const row of this.rows.filter(pick)) {
      const key = by.map((k) => `${k}=${String(row[k])}`).join(" ")
      const group = groups.get(key) ?? {}
      const verdict = String(row.verdict)
      group[verdict] = (group[verdict] ?? 0) + 1
      group.all = (group.all ?? 0) + 1
      groups.set(key, group)
    }
    for (const [key, group] of groups) {
      const counts = Object.entries(group).map(([k, n]) => `${k}=${n}`)
      this.line("E1_SUM", `${this.test} ${LOAD} | ${key} | ${counts.join(" ")}`)
    }
  }
  numbers(by: string[], fields: string[]): void {
    const groups = new Map<string, Row[]>()
    for (const row of this.rows) {
      const key = by.map((k) => `${k}=${String(row[k])}`).join(" ")
      groups.set(key, [...(groups.get(key) ?? []), row])
    }
    for (const [key, rows] of groups) {
      for (const field of fields) {
        const values = rows
          .map((row) => row[field])
          .filter((x): x is number => typeof x === "number")
          .sort((a, b) => a - b)
        if (values.length === 0) continue
        const half = Math.floor(values.length / 2)
        const median = values.length % 2 ? values[half] : (values[half - 1] + values[half]) / 2
        const text = `median=${median.toFixed(1)} max=${values[values.length - 1].toFixed(1)} min=${values[0].toFixed(1)}`
        this.line("E1_SUM", `${this.test} ${LOAD} | ${key} | ${field} ${text} n=${values.length}`)
      }
    }
  }
  /** Errors Obsidian logged are values here too; left in `errors` they would fail the test. */
  async close(errors: string[]): Promise<void> {
    for (const error of errors.splice(0)) this.line("E1_CONSOLE", { test: this.test, error: error.slice(0, 300) })
    this.line("E1_END", { test: this.test, load: LOAD, rows: this.rows.length })
    await this.info.attach(`e1-${this.test}-${LOAD}`, {
      body: this.rows.map((row) => JSON.stringify(row)).join("\n"),
      contentType: "text/plain",
    })
  }
}

// --- after a day turned empty --------------------------------------------------

/** Does going to the next day and back bring the records back? */
async function reread(page: Page, vaultDir: string, day: string, report: Report, label: string): Promise<void> {
  await pressOn(page, nextArrow(page))
  await settle(page)
  await pressOn(page, prevArrow(page))
  await settle(page)
  report.add({ after: "reread", label, day, ...(await judge(page, vaultDir, day)) })
}

/** The sets of backups of every month, newest first, as the restore window lists them. */
function backupSets(vaultDir: string): string[] {
  const root = path.join(vaultDir, "TaskChute", "Logs", "backups")
  if (!fs.existsSync(root)) return []
  const sets = new Set<string>()
  for (const month of fs.readdirSync(root)) {
    for (const name of fs.readdirSync(path.join(root, month))) {
      sets.add(`${month}/${name.replace(/(\.state)?\.json$/, "")}`)
    }
  }
  return Array.from(sets).sort((a, b) => b.split("/")[1].localeCompare(a.split("/")[1]))
}
function goneInBackup(vaultDir: string, set: string, day: string): string[] | null {
  const file = path.join(vaultDir, "TaskChute", "Logs", "backups", `${set}.state.json`)
  if (!fs.existsSync(file)) return null
  return gone(day, (JSON.parse(fs.readFileSync(file, "utf8")) as Month).days[day])
}

/** One more change by hand on the emptied day; then what the file has lost, and what the backups hold. */
async function saveOnce(page: Page, vaultDir: string, day: string, report: Report, label: string): Promise<void> {
  const month = day.slice(0, 7)
  const before = readMonth(vaultDir, month)
  const from = await mark(page)
  const how = day === TODAY ? "day comment" : "duplicate"
  if (day === TODAY) {
    const comments = page.locator(".taskchute-day-comments-window")
    if (!(await comments.isVisible())) await pressOn(page, page.locator(".taskchute-day-comments-button"))
    const input = comments.locator(".taskchute-day-comments-window__input textarea")
    await input.fill("One more comment")
    await input.press("Enter")
    await sleep(HAND)
    await comments.locator(".taskchute-day-comments-window__close").click()
  } else {
    await duplicateByHand(page, routine(5))
  }
  await settle(page)
  const events = await eventsFrom(page, from)
  const now = readMonth(vaultDir, month)
  report.add({
    after: "save",
    how,
    label,
    day,
    fileGoneBefore: gone(day, before.days[day]),
    ...(await judge(page, vaultDir, day)),
    otherDays: Object.keys(before.days).length - 1,
    otherDaysHurt: Object.keys(before.days).filter(
      (key) => key !== day && gone(key, before.days[key]).length < gone(key, now.days[key]).length,
    ),
    notices: events.filter((e) => e.ev === "NOTICE").map((e) => e.by),
    backups: backupSets(vaultDir)
      .filter((set) => set.startsWith(month))
      .map((set) => ({ set, gone: goneInBackup(vaultDir, set, day) })),
  })
}

/** Log → Restore data → the newest backup that still holds the day → restore. */
async function restore(page: Page, vaultDir: string, day: string, report: Report, label: string): Promise<void> {
  const sets = backupSets(vaultDir)
  const index = sets.findIndex(
    (set) => set.startsWith(day.slice(0, 7)) && goneInBackup(vaultDir, set, day)?.length === 0,
  )
  if (index < 0) {
    report.add({ after: "restore", label, day, verdict: "no backup holds the day", sets: sets.length })
    return
  }
  await page.locator(".taskchute-view-root .drawer-toggle").click()
  await page.locator('.navigation-nav-item[data-section="log"]').click()
  await page.locator(".taskchute-log-modal .restore-button").click()
  await page.locator(".backup-entry").nth(index).click()
  await page.locator(".backup-restore-button").click()
  await page.locator(".backup-confirm-button").click()
  await page.locator(".notice", { hasText: "restored" }).waitFor({ timeout: 10_000 })
  await tidy(page)
  await openTaskChute(page)
  await showDay(page, day)
  report.add({ after: "restore", label, day, index, sets: sets.length, ...(await judge(page, vaultDir, day)) })
}

/** On which of the round's days the change by hand is now in memory or on file. */
export async function landed(page: Page, vaultDir: string, action: string, days: string[]): Promise<string[]> {
  const on = (state: Day | null | undefined): boolean => {
    if (!state) return false
    if (action === "move") return taskId(1) in (state.slotOverrides ?? {})
    if (action === "duplicate") {
      return state.duplicatedInstances.some((x) => x.originalPath === routine(1) && !x.instanceId.includes("_seed"))
    }
    if (action === "delete") return state.deletedInstances.some((x) => x.path === routine(1))
    return state.recipeProgress?.[recipeKey]?.checkedStepIds.includes("step-3") ?? false
  }
  const out: string[] = []
  for (const day of days) {
    const held = (await look(page, day)).held
    if (on(held) || on(fileDay(vaultDir, day))) out.push(day)
  }
  return out
}

/**
 * Ends a round: waits until all is quiet, prints the verdict on `day`, and
 * looks further when the day came out empty. `other`: days that should not
 * have changed; the names of those whose file lost records are printed.
 */
export async function finish(
  page: Page,
  vaultDir: string,
  report: Report,
  round: { label: string; day: string; from: number; other?: string[]; fields?: Row; screen?: number },
): Promise<Verdict> {
  await settle(page)
  const { label, day, screen = 0 } = round
  const events = await eventsFrom(page, round.from)
  const verdict = await judge(page, vaultDir, day, screen)
  const made = events.filter((e) => e.ev === "EMPTY-MADE")
  report.add({
    ...round.fields,
    label,
    day,
    ...verdict,
    emptyMade: made.map((e) => `${e.v ?? ""} ${e.day ?? ""} loading=${String(e.on)} ${e.by ?? ""}`).slice(0, 4),
    outside: events.filter((e) => e.ev === "outside-change").map((e) => (e.on ? "while loading" : "idle")),
    otherGone: (round.other ?? []).filter((key) => gone(key, fileDay(vaultDir, key)).length > 0),
    notices: events.filter((e) => e.ev === "NOTICE").map((e) => e.by),
  })
  const hurt = verdict.verdict !== "ok"
  report.trace(label, events, hurt)
  if (verdict.verdict === "EMPTY" && screen === 0) await followUp(page, vaultDir, day, report, label)
  return verdict
}

const followed = new WeakMap<Report, number>()
/** After each empty day, in turn: a reread, or one save and (the first two times) a restore. */
export async function followUp(page: Page, vaultDir: string, day: string, report: Report, label: string): Promise<void> {
  const nth = (followed.get(report) ?? 0) + 1
  followed.set(report, nth)
  try {
    await tidy(page)
    if (nth % 2 === 1) await reread(page, vaultDir, day, report, label)
    else {
      await saveOnce(page, vaultDir, day, report, label)
      if (nth <= 4) await restore(page, vaultDir, day, report, label)
    }
  } catch (error) {
    report.error(`follow-up ${label}`, error)
    await tidy(page)
    await openTaskChute(page)
  }
}
