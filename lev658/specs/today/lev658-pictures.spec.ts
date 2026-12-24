import fs from "node:fs"
import path from "node:path"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import {
  PLUGIN_ID,
  TASK_FOLDER,
  enableAiTasks,
  openTaskChute,
  rowState,
  taskRow,
  todayKey,
  writeFakeClaude,
} from "../../helpers/aiTask"

// LEV-658: the same rows at the same list widths, before and after, with a
// finger (a tablet) and with a mouse (the list in one half of a split window).
const OUT = process.env.LEV658_OUT ?? ""
const WIDTHS = [440, 600, 759, 760, 800, 837, 838, 839, 840, 846, 847, 899, 900, 901, 1100]
const PICTURES = new Set([440, 600, 760, 800, 837, 838, 840, 899, 1100])
const HEIGHT = 900

const PROJECT = "架空の講座サイトを作り直す、とても長い名前の大きなプロジェクト"
const LONG = "来月の講座で使う資料を読み直して足りない所をまとめて書き出す長い名前のタスク"
const at = (name: string) => `${TASK_FOLDER}/${name}.md`
const ROWS = {
  runningFour: at(`${LONG} 0`),
  runningFull: at(`${LONG} 1`),
  runningPlain: at(`${LONG} 2`),
  ai: at(`${LONG} 3`),
  idle: at(`${LONG} 4`),
  shortNames: at("机を拭く"),
  noProject: at(`${LONG} 5`),
}
type RowName = keyof typeof ROWS

async function createNotes(page: Page, notes: Array<[string, string[]]>): Promise<void> {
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
  }, notes)
  await page.waitForFunction(
    (paths) => {
      const app = window.app as unknown as { metadataCache: { getCache(p: string): { frontmatter?: unknown } | null } }
      return paths.every((p) => !!app.metadataCache.getCache(p)?.frontmatter)
    },
    notes.map(([file]) => file),
  )
}

async function seed(page: Page): Promise<void> {
  await page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    Object.assign(plugin.settings, { goalFeatureEnabled: true, goalsFolder: "Goals", projectsFolder: "Projects", recipeFeatureEnabled: true })
  }, PLUGIN_ID)
  const task = ["tags:", "  - task", `target_date: "${await todayKey(page)}"`]
  const project = `project: "[[${PROJECT}]]"`
  const badges = ['goal: "[[架空の目標]]"', 'reminder_time: "23:59"', "task_actions:", "  - type: open_url", "    url: https://example.com/"]
  await createNotes(page, [
    ["Goals/架空の目標.md", ["---", "status: in-progress", "---", ""]],
    [`Projects/${PROJECT}.md`, ["---", "status: todo", "---", ""]],
    ["Projects/講座.md", ["---", "status: todo", "---", ""]],
    ["TaskChute/Recipes/架空のレシピ.md", ["---", "taskchute_recipe: true", "---", "", "- [ ] 資料を開く", ""]],
    [ROWS.runningFour, ["---", ...task, project, "estimatedMinutes: 90", 'recipe: "[[TaskChute/Recipes/架空のレシピ.md]]"', ...badges, "---", ""]],
    [ROWS.runningFull, ["---", ...task, project, "estimatedMinutes: 90", ...badges, "---", ""]],
    [ROWS.runningPlain, ["---", ...task, project, "estimatedMinutes: 90", "---", ""]],
    [ROWS.ai, ["---", ...task, project, "ai_task: true", "ai_task_host: claude", ...badges.slice(0, 1), "---", "", "## Prompt", "", "Read it.", ""]],
    [ROWS.idle, ["---", ...task, project, "estimatedMinutes: 90", "---", ""]],
    [ROWS.shortNames, ["---", ...task, 'project: "[[講座]]"', "estimatedMinutes: 90", "---", ""]],
    [ROWS.noProject, ["---", ...task, "estimatedMinutes: 90", "---", ""]],
  ])
}

const listOf = (page: Page): Locator => page.locator(".taskchute-view-root .task-list")

/** The width `@container` compares, which counts a scrollbar in, and the width a row gets. */
const widthsOf = (list: Locator) =>
  list.evaluate((el) => {
    const probe = el.appendChild(document.createElement("div"))
    probe.setAttribute("style", "position: absolute; width: 100cqw; height: 0")
    const container = Math.round(probe.getBoundingClientRect().width)
    probe.remove()
    return { container, row: el.clientWidth }
  })

async function measure(row: Locator) {
  return row.evaluate((el) => {
    const rect = (sel: string) => el.querySelector(sel)?.getBoundingClientRect()
    const link = rect(".taskchute-external-link")
    const box = rect(".taskchute-project-display")
    const time = rect(".task-time-range")
    const placeholder = el.querySelector(".taskchute-project-placeholder")
    const linkShown = !!link && link.width > 0
    return {
      badges: el.querySelectorAll(".reminder-icon, .recipe-task-badge, .task-actions-badge, .task-goal-badge").length,
      name: Math.round(rect(".task-name")?.width ?? 0),
      project: Math.round(box?.width ?? 0),
      projectName: Math.round(rect(".taskchute-project-name")?.width ?? 0),
      link: !linkShown
        ? "hidden"
        : link.right <= box!.right + 0.5 && document
              .elementFromPoint(link.left + link.width / 2, link.top + link.height / 2)
              ?.closest(".taskchute-external-link")
          ? "whole"
          : "covered",
      setProject: placeholder ? `${Math.round(placeholder.getBoundingClientRect().width)}px, opacity ${getComputedStyle(placeholder).opacity}` : "",
      timeAt: Math.round(time?.left ?? 0),
      buttonsInside: (rect(".settings-task-button")?.right ?? 0) <= el.getBoundingClientRect().right + 0.5,
    }
  })
}

async function record(page: Page, mode: "touch" | "mouse", shareOfWindow: number): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  const resize = (width: number) =>
    cdp.send("Emulation.setDeviceMetricsOverride", { width, height: HEIGHT, deviceScaleFactor: 1, mobile: false })
  const table: string[] = []
  const results: Record<string, unknown> = {}
  for (const width of WIDTHS) {
    let viewport = await page.evaluate(() => window.innerWidth)
    await expect(async () => {
      const now = (await widthsOf(listOf(page))).container
      viewport += (width - now) * shareOfWindow
      if (now !== width) await resize(viewport)
      expect(now).toBe(width)
    }).toPass({ timeout: 20_000 })
    await page.mouse.move(2, HEIGHT - 2)
    await page.waitForTimeout(400)
    const rowWidth = (await widthsOf(listOf(page))).row
    for (const name of Object.keys(ROWS) as RowName[]) {
      const row = await measure(taskRow(page, ROWS[name]))
      results[`${width} ${name}`] = { rowWidth, ...row }
      table.push(`| ${width} | ${rowWidth} | ${name} | ${row.badges} | ${row.name} | ${row.project} | ${row.projectName} | ${row.link} | ${row.setProject} | ${row.buttonsInside} |`)
    }
    if (PICTURES.has(width)) {
      await page.screenshot({ path: path.join(OUT, `${mode}-${width}.png`) })
      const box = (await listOf(page).boundingBox())!
      await page.screenshot({
        path: path.join(OUT, `${mode}-${width}-rows.png`),
        clip: { x: box.x, y: box.y, width: box.width, height: Math.min(box.height, 480) },
      })
    }
  }
  const layout = await page.evaluate(() => document.body.className.split(" ").filter((c) => /^is-(mobile|phone|tablet)$/.test(c)))
  const text = [
    `# ${mode} ${layout.join(" ")} (viewport ${await page.evaluate(() => window.innerWidth)}px at the last width)`,
    "",
    "| container px | row px | row | badges | name px | project px | its name px | link | set project | buttons inside |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...table,
    "",
  ].join("\n")
  console.log(text)
  fs.writeFileSync(path.join(OUT, `${mode}.md`), text)
  fs.writeFileSync(path.join(OUT, `${mode}.json`), JSON.stringify(results, null, 1))
}

async function start(page: Page, name: RowName): Promise<void> {
  const row = taskRow(page, ROWS[name])
  await row.locator(".play-stop-button").click()
  await expect.poll(() => rowState(row), { timeout: 20_000 }).toBe("running")
}

test.use({ language: "ja" })

test("the rows with a finger", async ({ obsidian }) => {
  test.setTimeout(5 * 60_000)
  const { page } = obsidian
  fs.mkdirSync(OUT, { recursive: true })
  const cdp = await page.context().newCDPSession(page)
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1100, height: HEIGHT, deviceScaleFactor: 1, mobile: false })
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 })
  await page.evaluate(() => (window.app as unknown as { emulateMobile(on: boolean): void }).emulateMobile(true))
  await page.waitForFunction(
    (id) =>
      document.body?.classList.contains("is-mobile") &&
      window.app?.workspace?.layoutReady &&
      !!(window.app.plugins?.plugins?.[id] as { settings?: unknown } | undefined)?.settings,
    PLUGIN_ID,
  )
  await seed(page)
  await openTaskChute(page)
  await expect(taskRow(page, ROWS.noProject)).toBeVisible()
  await start(page, "runningFour")
  await start(page, "runningFull")
  await start(page, "runningPlain")
  await record(page, "touch", 1)

  // The tap on the link at 840px, frame by frame, for the PR.
  if (process.env.PIECE !== "after") return
  let viewport = await page.evaluate(() => window.innerWidth)
  await expect(async () => {
    const now = await listOf(page).evaluate((el) => el.clientWidth)
    viewport += 840 - now
    if (now !== 840) {
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: viewport, height: HEIGHT, deviceScaleFactor: 1, mobile: false })
    }
    expect(now).toBe(840)
  }).toPass({ timeout: 20_000 })
  const frames = path.join(OUT, "frames")
  fs.mkdirSync(frames, { recursive: true })
  let frame = 0
  const shoot = async (times: number) => {
    for (let i = 0; i < times; i++) {
      await page.screenshot({ path: path.join(frames, `${String(frame++).padStart(3, "0")}.png`) })
      await page.waitForTimeout(80)
    }
  }
  const box = (await taskRow(page, ROWS.idle).locator(".taskchute-external-link").boundingBox())!
  const finger = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  await page.evaluate(({ x, y }) => {
    const dot = document.body.appendChild(document.createElement("div"))
    dot.id = "lev658-finger"
    Object.assign(dot.style, {
      position: "fixed", left: `${x - 16}px`, top: `${y - 16}px`, width: "32px", height: "32px", borderRadius: "50%",
      background: "rgba(255, 90, 90, 0.45)", zIndex: "9999", pointerEvents: "none",
    })
  }, finger)
  await shoot(8)
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [finger] })
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
  await page.evaluate(() => document.getElementById("lev658-finger")?.remove())
  await shoot(14)
  await expect
    .poll(() =>
      page.evaluate(
        () => (window.app.workspace as unknown as { getActiveFile(): { path: string } | null }).getActiveFile()?.path,
      ),
    )
    .toBe(`Projects/${PROJECT}.md`)
})

test("the rows with a mouse, beside another tab", async ({ obsidian }, testInfo) => {
  test.setTimeout(5 * 60_000)
  const { page } = obsidian
  fs.mkdirSync(OUT, { recursive: true })
  await enableAiTasks(page, writeFakeClaude(testInfo.outputPath("bin"), "runs-until-killed"))
  await seed(page)
  await openTaskChute(page)
  await expect(taskRow(page, ROWS.noProject)).toBeVisible()
  await start(page, "ai")
  await start(page, "runningFour")
  await start(page, "runningFull")
  await start(page, "runningPlain")
  await page.evaluate(() => {
    const workspace = window.app.workspace as unknown as {
      leftSplit?: { collapse?: () => void }
      getLeaf(kind: "split"): unknown
      getLeavesOfType(type: string): unknown[]
      setActiveLeaf(leaf: unknown, options: { focus: boolean }): void
    }
    workspace.leftSplit?.collapse?.()
    workspace.setActiveLeaf(workspace.getLeavesOfType("taskchute-view")[0], { focus: true })
    workspace.getLeaf("split")
  })
  await record(page, "mouse", 2)
})
