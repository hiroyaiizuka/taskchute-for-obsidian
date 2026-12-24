import fs from "node:fs"
import path from "node:path"
import type { CDPSession, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, openTaskChute } from "../../helpers/aiTask"
import { openMixedDay, setListWidth } from "../../helpers/taskRows"

// LEV-694: how long a day of 100 tasks takes to draw, before and after, in one
// Obsidian on one machine, in turn. It writes tables; it judges nothing.
const OUT = process.env.LEV694_OUT ?? ""
const BUILDS = process.env.LEV694_BUILDS ?? ""
const ROUNDS = 12
const WIDTHS = [1100, 575]
/** Draws per round and width; the first two only warm up. */
const DRAWS = 5

/** Parts of the new look taken out one at a time, to see which one costs the time. */
const SHARED = "@supports (grid-template-columns: subgrid) {"
const ROW_TRACKS = `[time] auto [estimate] auto [measured] auto`
const INNER = "grid-template-columns: var(--tc-main-columns, subgrid);"
const PARTS: Record<string, Array<[string, string]>> = {
  "after, no shared columns": [[SHARED, "@supports (display: no-such-thing) {"]],
  "after, clock and times of fixed widths": [[ROW_TRACKS, "[time] 115px [estimate] 72px [measured] 72px"]],
  "after, columns inside the row not shared": [
    [
      INNER,
      "grid-template-columns: var(--tc-main-columns, [name] minmax(0, 1fr) [badges] auto [project] auto [time] auto [estimate] auto [measured] auto [comment]);",
    ],
  ],
}

type Version = { name: string; js: string; css: string; newRows: boolean }

function versions(): Version[] {
  const read = (build: string, file: string) => fs.readFileSync(path.join(BUILDS, build, file), "utf8")
  const js = read("after", "main.js")
  const css = read("after", "styles.css")
  const parts = Object.entries(PARTS).map(([name, changes]) => {
    let text = css
    for (const [from, to] of changes) {
      expect(text.split(from).length - 1, `${name}: ${from}`).toBe(1)
      text = text.replace(from, () => to)
    }
    return { name, js, css: text, newRows: true }
  })
  return [
    { name: "before", js: read("before", "main.js"), css: read("before", "styles.css"), newRows: false },
    { name: "after", js, css, newRows: true },
    ...parts,
  ]
}

const rowCount = (page: Page) => page.locator(".taskchute-view-root .task-item").count()

/** Puts a version into the vault and loads the plugin again, as an update does. */
async function install(page: Page, vaultDir: string, version: Version, id: number): Promise<void> {
  const folder = path.join(vaultDir, ".obsidian", "plugins", PLUGIN_ID)
  fs.writeFileSync(path.join(folder, "main.js"), version.js)
  fs.writeFileSync(path.join(folder, "styles.css"), `${version.css}\n:root { --lev694-version: ${id}; }\n`)
  await page.evaluate(async (plugin) => {
    const plugins = window.app.plugins as unknown as {
      disablePlugin(id: string): Promise<void>
      enablePlugin(id: string): Promise<void>
    }
    await plugins.disablePlugin(plugin)
    await plugins.enablePlugin(plugin)
  }, PLUGIN_ID)
  await page.waitForFunction((plugin) => Boolean(window.app.plugins.plugins[plugin]), PLUGIN_ID)
  await openTaskChute(page)
  await expect.poll(() => rowCount(page), { timeout: 60_000 }).toBeGreaterThanOrEqual(100)
  // The version on screen is the one just written.
  const loaded = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--lev694-version").trim())
  expect(loaded).toBe(String(id))
  await expect(page.locator(".taskchute-view-root .task-list__rows")).toHaveCount(version.newRows ? 1 : 0)
}

type Reading = { total: number; script: number; style: number; layout: number; layouts: number; later: number }

async function counters(cdp: CDPSession): Promise<Record<string, number>> {
  const { metrics } = await cdp.send("Performance.getMetrics")
  return Object.fromEntries(metrics.map((m) => [m.name, m.value]))
}

/** One draw. `later`: style and layout in the two frames after it, when the list has already been measured once. */
async function draw(page: Page, cdp: CDPSession): Promise<Reading> {
  const start = await counters(cdp)
  const total = await page.evaluate(() => {
    type View = { renderTaskList?(): void }
    const leaves = (window.app.workspace as unknown as { getLeavesOfType(t: string): Array<{ view: View }> }).getLeavesOfType("taskchute-view")
    const view = leaves.map((leaf) => leaf.view).find((v) => typeof v.renderTaskList === "function")!
    const from = performance.now()
    view.renderTaskList!()
    document.querySelector(".taskchute-view-root .task-list")!.lastElementChild!.getBoundingClientRect()
    return performance.now() - from
  })
  const drawn = await counters(cdp)
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  const settled = await counters(cdp)
  const spent = (from: Record<string, number>, to: Record<string, number>, name: string) => (to[name] - from[name]) * 1000
  const style = spent(start, drawn, "RecalcStyleDuration")
  const layout = spent(start, drawn, "LayoutDuration")
  return {
    total,
    script: total - style - layout,
    style,
    layout,
    layouts: drawn.LayoutCount - start.LayoutCount,
    later: spent(drawn, settled, "RecalcStyleDuration") + spent(drawn, settled, "LayoutDuration"),
  }
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b)
  const half = sorted.length >> 1
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2
}
const spread = (values: number[]) => `${median(values).toFixed(1)} (${Math.min(...values).toFixed(1)}-${Math.max(...values).toFixed(1)})`

test("100 tasks drawn by each version in turn", async ({ obsidian }) => {
  test.setTimeout(30 * 60_000)
  const { page, vaultDir } = obsidian
  fs.mkdirSync(OUT, { recursive: true })
  const all = versions()
  await openMixedDay(page)
  await page.evaluate(async (id) => {
    // Kept for the next load of the plugin.
    await (window.app.plugins.plugins[id] as { saveSettings(): Promise<void> }).saveSettings()
    const vault = window.app.vault as unknown as {
      getMarkdownFiles(): Array<{ path: string; basename: string }>
      read(f: unknown): Promise<string>
      create(p: string, d: string): Promise<unknown>
    }
    const tasks = vault.getMarkdownFiles().filter((f) => f.path.startsWith("TaskChute/Tasks/"))
    for (let i = 0; i < 90; i++) {
      const from = tasks[i % tasks.length]
      await vault.create(`TaskChute/Tasks/${from.basename} (${i}).md`, await vault.read(from))
    }
  }, PLUGIN_ID)
  await page.waitForFunction(() => {
    const app = window.app as unknown as {
      vault: { getMarkdownFiles(): Array<{ path: string }> }
      metadataCache: { getCache(p: string): { frontmatter?: unknown } | null }
    }
    const tasks = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith("TaskChute/Tasks/"))
    return tasks.length >= 100 && tasks.every((f) => !!app.metadataCache.getCache(f.path)?.frontmatter)
  })

  const cdp = await page.context().newCDPSession(page)
  await cdp.send("Performance.enable")
  const readings: Record<string, Reading[]> = {}
  let rows = 0
  for (let round = 0; round < ROUNDS; round++) {
    // Every other round the other way round, so that no version always follows the same one.
    const order = round % 2 ? [...all].reverse() : all
    for (const version of order) {
      await install(page, vaultDir, version, all.indexOf(version))
      rows = await rowCount(page)
      for (const width of WIDTHS) {
        await setListWidth(page, cdp, width, 1100)
        await page.mouse.move(2, 2)
        await page.waitForTimeout(300)
        const draws: Reading[] = []
        for (let i = 0; i < DRAWS; i++) draws.push(await draw(page, cdp))
        const kept = draws.slice(2)
        const one = Object.fromEntries(
          Object.keys(kept[0]).map((key) => [key, median(kept.map((r) => r[key as keyof Reading]))]),
        ) as Reading
        ;(readings[`${width} ${version.name}`] ??= []).push(one)
      }
    }
    // What there is so far, in case a later round fails.
    fs.writeFileSync(path.join(OUT, "draw-time.json"), JSON.stringify({ rows, readings }, null, 1))
  }

  const lines = [`# ${rows} rows, ${ROUNDS} rounds in turn on one machine; ms, median (lowest-highest)`]
  for (const width of WIDTHS) {
    lines.push(
      "",
      `## a ${width}px list`,
      "",
      "| version | total | drawing (script) | style | layout | layout passes | next two frames | more than before, round by round |",
      "| --- | --- | --- | --- | --- | --- | --- | --- |",
    )
    const before = readings[`${width} before`]
    for (const { name } of all) {
      const got = readings[`${width} ${name}`]
      const of = (key: keyof Reading) => spread(got.map((r) => r[key]))
      lines.push(
        `| ${name} | ${of("total")} | ${of("script")} | ${of("style")} | ${of("layout")} | ${median(got.map((r) => r.layouts))} | ${of("later")} | ${spread(got.map((r, i) => r.total - before[i].total))} |`,
      )
    }
  }
  console.log(lines.join("\n"))
  fs.writeFileSync(path.join(OUT, "draw-time.md"), `${lines.join("\n")}\n`)
})
