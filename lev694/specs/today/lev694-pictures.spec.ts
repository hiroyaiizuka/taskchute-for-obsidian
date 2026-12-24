import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { enableAiTasks, writeFakeClaude } from "../../helpers/aiTask"
import { misaligned, openMixedDay, readRows, setListWidth, useFinger } from "../../helpers/taskRows"

// LEV-694: the same day at the same list widths, before and after, in a real
// Obsidian. It writes pictures and tables; it judges nothing.
const OUT = process.env.LEV694_OUT ?? ""

async function record(page: Page, name: string, widths: number[]): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true })
  const cdp = await page.context().newCDPSession(page)
  const table: string[] = []
  const raw: Record<string, unknown> = {}
  for (const width of widths) {
    await setListWidth(page, cdp, width, 1100)
    await page.mouse.move(2, 2)
    await page.waitForTimeout(500)
    const rows = await page.evaluate(readRows, null)
    raw[width] = rows
    const names = rows.map((r) => r.nameWidth)
    const wrong = rows.flatMap((r) => r.wrong.map((w) => `${path.basename(r.file, ".md").slice(-6)}: ${w}`))
    table.push(
      `| ${width} | ${misaligned(rows, width).join("<br>") || "0"} | ${wrong.join("<br>") || "なし"} | ${[...new Set(rows.map((r) => r.height))].join(", ")} | ${names.join(" / ")} |`,
    )
    const box = (await page.locator(".taskchute-view-root .task-list").boundingBox())!
    await page.screenshot({
      path: path.join(OUT, `${name}-${width}.png`),
      clip: { x: box.x, y: box.y, width: box.width, height: Math.min(box.height, 860) },
    })
  }
  const text = [
    `# ${name}`,
    "",
    "| 一覧の幅 | そろわない列（左端の範囲 px） | 重なり | 行の高さ | タスク名の幅（上の行から） |",
    "| --- | --- | --- | --- | --- |",
    ...table,
    "",
  ].join("\n")
  console.log(text)
  fs.writeFileSync(path.join(OUT, `${name}.md`), text)
  fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify(raw, null, 1))
}

const scheme = (page: Page, dark: boolean) =>
  page.evaluate((on) => {
    document.body.classList.toggle("theme-dark", on)
    document.body.classList.toggle("theme-light", !on)
  }, dark)

test.describe("Japanese", () => {
  test.use({ language: "ja" })

  test("a mouse", async ({ obsidian }, testInfo) => {
    test.setTimeout(5 * 60_000)
    const { page } = obsidian
    await enableAiTasks(page, writeFakeClaude(testInfo.outputPath("bin"), "runs-until-killed"))
    await openMixedDay(page)
    await scheme(page, false)
    await record(page, "mouse-light", [1100, 900, 840, 760, 700, 640, 575, 480, 430])
    await scheme(page, true)
    await record(page, "mouse-dark", [1100, 840, 575])
  })

  test("a finger", async ({ obsidian }) => {
    test.setTimeout(5 * 60_000)
    const { page } = obsidian
    await useFinger(page, { width: 1100, height: 1100 })
    await openMixedDay(page)
    await scheme(page, false)
    await record(page, "finger-light", [1100, 900, 840, 760, 700, 640, 575, 480, 430, 390])
  })
})

test("English with a mouse, and 100 tasks drawn five times", async ({ obsidian }, testInfo) => {
  test.setTimeout(5 * 60_000)
  const { page } = obsidian
  await enableAiTasks(page, writeFakeClaude(testInfo.outputPath("bin"), "runs-until-killed"))
  await openMixedDay(page)
  await scheme(page, false)
  await record(page, "english-mouse", [1100, 840, 575])

  // 90 more copies of the rows, by duplicating through the vault, then five full redraws.
  await page.evaluate(async () => {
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
  })
  type View = { loadTasks(): Promise<void>; renderTaskList(): void }
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const leaf = (window.app.workspace as unknown as { getLeavesOfType(t: string): Array<{ view: View }> }).getLeavesOfType("taskchute-view")[0]
          await leaf.view.loadTasks()
          leaf.view.renderTaskList()
          return document.querySelectorAll(".taskchute-view-root .task-item").length
        }),
      { timeout: 60_000 },
    )
    .toBeGreaterThanOrEqual(100)
  const times = await page.evaluate(() => {
    const leaf = (window.app.workspace as unknown as { getLeavesOfType(t: string): Array<{ view: View }> }).getLeavesOfType("taskchute-view")[0]
    const list = () => document.querySelector(".taskchute-view-root .task-list")!
    const all: number[] = []
    for (let i = 0; i < 7; i++) {
      const from = performance.now()
      leaf.view.renderTaskList()
      list().lastElementChild!.getBoundingClientRect()
      all.push(performance.now() - from)
    }
    return { rows: list().querySelectorAll(".task-item").length, all: all.slice(2) }
  })
  const sorted = [...times.all].sort((a, b) => a - b)
  const text = `${times.rows} rows, five draws: median ${sorted[2].toFixed(1)}ms (${sorted[0].toFixed(1)}-${sorted[4].toFixed(1)})\n`
  console.log(text)
  fs.writeFileSync(path.join(OUT, "draw-time.txt"), text)
})
