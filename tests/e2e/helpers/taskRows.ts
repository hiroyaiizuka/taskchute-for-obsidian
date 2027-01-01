import { expect, type CDPSession, type Locator, type Page } from "@playwright/test"
import { PLUGIN_ID, TASK_FOLDER, openTaskChute, rowState, taskRow, todayKey } from "./aiTask"

// Today's list at a chosen width, with a finger or a mouse, and where the parts
// of its rows are. All names are made up.

/** Creates notes from their paths and lines, and waits until Obsidian has read them. */
export async function createNotes(page: Page, notes: Record<string, string[]>): Promise<void> {
  await page.evaluate(async (entries) => {
    const vault = window.app.vault as unknown as {
      getAbstractFileByPath(p: string): unknown
      createFolder(p: string): Promise<unknown>
      create(p: string, d: string): Promise<unknown>
    }
    for (const [file, lines] of entries) {
      const folder = file.slice(0, file.lastIndexOf("/"))
      if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder).catch(() => undefined)
      await vault.create(file, lines.join("\n"))
    }
  }, Object.entries(notes))
  await page.waitForFunction((paths) => {
    const app = window.app as unknown as { metadataCache: { getCache(p: string): { frontmatter?: unknown } | null } }
    return paths.every((p) => !!app.metadataCache.getCache(p)?.frontmatter)
  }, Object.keys(notes))
}

/** Turns a finger and Obsidian's mobile layout on. */
export async function useFinger(page: Page, size: { width: number; height: number }): Promise<CDPSession> {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send("Emulation.setDeviceMetricsOverride", { ...size, deviceScaleFactor: 1, mobile: false })
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 })
  await page.evaluate(() => (window.app as unknown as { emulateMobile(on: boolean): void }).emulateMobile(true))
  // Turning the emulation on reloads the window, and `app` is there before its parts are.
  await page.waitForFunction(
    (id) =>
      document.body?.classList.contains("is-mobile") &&
      window.app?.workspace?.layoutReady &&
      !!(window.app.plugins?.plugins?.[id] as { settings?: unknown } | undefined)?.settings,
    PLUGIN_ID,
  )
  // The emulation keeps the scrollbar of the computer it runs on: 12px, or 15px on macOS.
  // With these classes Obsidian's own styles draw Android's, which is 5px.
  await page.evaluate(() => document.body.classList.add("is-android", "styled-scrollbars"))
  return cdp
}

/**
 * Resizes the window until the list, not the window, is `width` wide, as its
 * container queries count it. A margin takes the fraction of a pixel that a
 * split or zoomed pane can have and a window cannot.
 */
export async function setListWidth(page: Page, cdp: CDPSession, width: number, height = 900): Promise<void> {
  const list = page.locator(".taskchute-view-root .task-list")
  let viewport = await page.evaluate(() => window.innerWidth)
  await expect(async () => {
    const now = await list.evaluate((el: HTMLElement, wanted) => {
      el.style.marginRight = ""
      const probe = el.appendChild(document.createElement("div"))
      probe.setAttribute("style", "position: absolute; width: 100cqw; height: 0")
      const measure = () => probe.getBoundingClientRect().width
      const spare = measure() - wanted
      if (spare > 0 && spare < 1) el.style.marginRight = `${spare}px`
      const container = measure()
      probe.remove()
      return container
    }, width)
    const off = Math.abs(now - width) > 0.05
    viewport += Math.ceil(width - now)
    if (off) {
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: viewport, height, deviceScaleFactor: 1, mobile: false })
    }
    expect(now).toBeCloseTo(width, 1)
  }).toPass({ timeout: 20_000 })
}

const PROJECT = "架空の講座サイトを作り直す、とても長い名前の大きなプロジェクト"
const LONG = "来月の講座で使う資料を読み直して足りない所をまとめて書き出してから担当者に確認をお願いする長い名前のタスク"
const at = (name: string) => `${TASK_FOLDER}/${name}.md`
const inProject = `project: "[[${PROJECT}]]"`
const estimate = "estimatedMinutes: 90"
const goal = 'goal: "[[架空の目標]]"'
const bell = 'reminder_time: "23:59"'
const recipe = 'recipe: "[[TaskChute/Recipes/架空のレシピ.md]]"'
const action = ["task_actions:", "  - type: open_url", "    url: https://example.com/"]
const ai = ["ai_task: true", "ai_task_host: claude"]

type RowPlan = { file: string; state: "idle" | "running" | "done"; extra: string[] }
/** One day with every kind of row. */
const MIXED_DAY = {
  idle: { file: at(`${LONG} 1`), state: "idle", extra: [estimate, 'scheduled_time: "13:00"'] },
  shortWithGoal: { file: at("机を拭く"), state: "idle", extra: [estimate, goal] },
  shortProject: { file: at("床を拭く"), state: "idle", extra: ['project: "[[講座]]"', "estimatedMinutes: 10"] },
  noEstimate: { file: at(`${LONG} 2`), state: "idle", extra: [inProject] },
  aiIdle: { file: at(`${LONG} 3`), state: "idle", extra: [inProject, ...ai] },
  running: { file: at(`${LONG} 4`), state: "running", extra: [inProject, estimate, goal, bell, recipe, ...action] },
  runningPlain: { file: at("電話"), state: "running", extra: [] },
  done: { file: at(`${LONG} 5`), state: "done", extra: [inProject, estimate, goal, bell] },
  doneShort: { file: at("メールの返信"), state: "done", extra: ["estimatedMinutes: 10"] },
  doneNoEstimate: { file: at(`${LONG} 6`), state: "done", extra: [] },
} satisfies Record<string, RowPlan>

export const mixedDayRow = (page: Page, name: keyof typeof MIXED_DAY): Locator => taskRow(page, MIXED_DAY[name].file)

/** Creates the mixed day, opens it, and starts and finishes its tasks. */
export async function openMixedDay(page: Page): Promise<void> {
  await page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    Object.assign(plugin.settings, {
      projectsFolder: "Projects",
      goalFeatureEnabled: true,
      goalsFolder: "Goals",
      recipeFeatureEnabled: true,
      estimateEnabled: true,
    })
  }, PLUGIN_ID)
  const task = ["---", "tags:", "  - task", `target_date: "${await todayKey(page)}"`]
  const rows: RowPlan[] = Object.values(MIXED_DAY)
  await createNotes(page, {
    "Goals/架空の目標.md": ["---", "status: in-progress", "---", ""],
    [`Projects/${PROJECT}.md`]: ["---", "status: todo", "---", ""],
    "Projects/講座.md": ["---", "status: todo", "---", ""],
    "TaskChute/Recipes/架空のレシピ.md": ["---", "taskchute_recipe: true", "---", "", "- [ ] 資料を開く", ""],
    ...Object.fromEntries(rows.map(({ file, extra }) => [file, [...task, ...extra, "---", "", "## Prompt", "", "Read it.", ""]])),
  })
  await openTaskChute(page)
  for (const { file, state } of rows) {
    const row = taskRow(page, file)
    await expect(row).toBeVisible()
    if (state === "idle") continue
    await row.locator(".play-stop-button").click()
    await expect.poll(() => rowState(row), { timeout: 20_000 }).toBe("running")
    if (state === "running") continue
    await row.locator(".play-stop-button").click()
    await expect.poll(() => rowState(row), { timeout: 20_000 }).toBe("done")
  }
}

/** Turns the estimates on or off in the settings, over the open list. */
export async function setEstimates(page: Page, on: boolean): Promise<void> {
  await page.evaluate(
    async ([id, value]) => {
      const { setting } = window.app
      setting.open()
      setting.openTabById(id)
      await (setting.activeTab as unknown as { setControlValue(key: string, value: unknown): Promise<void> }).setControlValue("estimateEnabled", value)
      setting.close()
    },
    [PLUGIN_ID, on] as const,
  )
  const estimates = page.locator(".taskchute-view-root .tc-estimate")
  if (on) await expect(estimates.first()).toBeVisible()
  else await expect(estimates).toHaveCount(0)
}

/**
 * Runs in the page. Per row: where each column starts, the gap after the name,
 * how many badges are cut off, how much taller the row is than
 * its button, and which parts overlap or stick out. `elapsed` is put into the timers first.
 */
export function readRows(elapsed: string | null) {
  const parts: Record<string, string> = {
    play: ".play-stop-button",
    name: ".task-name",
    project: ".taskchute-project-display",
    link: ".taskchute-external-link",
    time: ".task-time-range",
    estimate: ".tc-estimate",
    measured: ".task-duration, .task-timer-display, .tc-estimate-actual",
    comment: ".comment-button",
    routine: ".routine-button",
    settings: ".settings-task-button",
  }
  const badge = ".reminder-icon, .recipe-task-badge, .task-actions-badge, .task-goal-badge, .ai-task-controls"
  const round = (n: number) => Math.round(n * 10) / 10
  if (elapsed) document.querySelectorAll(".task-timer-display").forEach((el) => (el.textContent = elapsed))
  const list = document.querySelector(".taskchute-view-root .task-list")!
  const origin = list.getBoundingClientRect().left + list.clientLeft
  const firstTop = list.querySelector(".task-item")!.getBoundingClientRect().top
  return Array.from(list.querySelectorAll<HTMLElement>(".task-item"), (row) => {
    const box = row.getBoundingClientRect()
    const starts: Record<string, number> = {}
    const widths: Record<string, number> = {}
    const shown: Array<[string, DOMRect]> = []
    const see = (name: string, el: Element | null) => {
      const rect = el?.getBoundingClientRect()
      if (!rect || rect.width === 0) return null
      shown.push([name, rect])
      return rect
    }
    for (const [name, selector] of Object.entries(parts)) {
      const rect = see(name, row.querySelector(selector))
      if (rect) {
        starts[name] = round(rect.left - origin)
        widths[name] = round(rect.width)
      }
    }
    // What the end of the name's box cuts off is not there, to the eye or to a press.
    const nameBox = row.querySelector(".task-name-container")!
    const { overflowX, paddingRight } = getComputedStyle(nameBox)
    const boxRight = nameBox.getBoundingClientRect().right
    const contentRight = boxRight - parseFloat(paddingRight)
    const cut = overflowX === "visible" ? Infinity : boxRight
    const badges: DOMRect[] = []
    const wrong: string[] = []
    let cutBadges = 0
    for (const el of Array.from(row.querySelectorAll(badge))) {
      const { left, top, right, height } = el.getBoundingClientRect()
      if (right > cut) cutBadges++
      if (right <= left || left >= cut) continue
      if (el.classList.contains("ai-task-controls")) {
        const robot = el.querySelector(".ai-task-edit-button")!.getBoundingClientRect()
        const link = el.querySelector("svg")?.getBoundingClientRect()
        const previous = el.previousElementSibling?.getBoundingClientRect()
        if (previous && Math.abs(left - previous.right - 4) > 1) wrong.push("unexpected space before AI controls")
        if (link && Math.abs(link.left - left) > 1) wrong.push("extra space before AI link")
        if (Math.abs(robot.left - (link ? link.right + 4 : left)) > 1) wrong.push("unexpected space before robot button")
        const next = el.nextElementSibling?.getBoundingClientRect()
        if (next && Math.abs(next.left - robot.right - 4) > 1) wrong.push("unexpected space after robot button")
      }
      badges.push(new DOMRect(left, top, Math.min(right, cut) - left, height))
    }
    shown.push(...badges.map((rect): [string, DOMRect] => ["badge", rect]))
    shown.forEach(([a, p], i) => {
      if (p.left < box.left - 0.6 || p.right > box.right + 0.6 || p.top < box.top - 0.6 || p.bottom > box.bottom + 0.6) {
        wrong.push(`${a} sticks out`)
      }
      for (const [b, q] of shown.slice(i + 1)) {
        if (a === "project" && b === "link") continue
        const wide = Math.min(p.right, q.right) - Math.max(p.left, q.left)
        const high = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top)
        if (wide > 0.6 && high > 0.6) wrong.push(`${a} over ${b}`)
      }
    })
    // Unseen until the row is hovered: the frame that offers to set a project.
    const offer = row.querySelector<HTMLElement>(".taskchute-project-placeholder")
    if (offer && offer.getBoundingClientRect().width > 0) {
      const end = offer.getBoundingClientRect().right
      if (offer.scrollWidth > offer.clientWidth || end > offer.parentElement!.getBoundingClientRect().right + 0.6) {
        wrong.push("Set project does not fit")
      }
    }
    const name = row.querySelector<HTMLElement>(".task-name")!
    const nameRect = name.getBoundingClientRect()
    const text = document.createRange()
    text.selectNodeContents(name)
    const visibleEnd = Math.min(text.getBoundingClientRect().right, nameRect.right)
    const nameCut = name.scrollWidth > name.clientWidth
    const lastEdge = badges.length ? badges[badges.length - 1].right : nameRect.right
    if (nameCut && contentRight - lastEdge > 1) wrong.push(`unused space after truncated name: ${round(contentRight - lastEdge)}px`)
    return {
      file: row.dataset.taskPath ?? "",
      starts,
      top: round(box.top - firstTop),
      nameWidth: round(nameRect.width),
      nameCut,
      nameBoxEnd: round(contentRight - origin),
      widths,
      badgeGap: badges.length ? round(badges[0].left - visibleEnd) : null,
      cutBadges,
      height: round(box.height),
      aroundButton: round(box.height - row.querySelector(".play-stop-button")!.getBoundingClientRect().height),
      wrong,
    }
  })
}

export type RowReading = ReturnType<typeof readRows>[number]

/** What does not line up from row to row, as "column: from-to"; empty when every column starts at one place. */
export function misaligned(rows: RowReading[]): string[] {
  const values: Record<string, Array<number | null>> = {}
  for (const row of rows) for (const [name, x] of Object.entries(row.starts)) (values[name] ??= []).push(x)
  values.badgeGap = rows.map((r) => r.badgeGap)
  values.nameBoxEnd = rows.map((r) => r.nameBoxEnd)
  return Object.entries(values).flatMap(([name, all]) => {
    const xs = all.filter((x): x is number => x !== null)
    const from = Math.min(...xs)
    const to = Math.max(...xs)
    return xs.length > 1 && to - from > 1 ? [`${name}: ${from}-${to}`] : []
  })
}
