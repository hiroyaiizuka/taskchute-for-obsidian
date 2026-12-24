import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { enableAiTasks, writeFakeClaude } from "../../helpers/aiTask"
import { misaligned, openMixedDay, readRows, setEstimates, setListWidth, useFinger } from "../../helpers/taskRows"

// LEV-694: the same day at the same list widths, before and after, in a real
// Obsidian. It writes pictures and tables; it judges nothing.
const OUT = process.env.LEV694_OUT ?? ""

/** The black "started" and "finished" notices lie over the rows; they leave on their own. */
const noNotices = (page: Page) => expect(page.locator(".notice"), "notices over the list").toHaveCount(0, { timeout: 60_000 })

async function record(page: Page, name: string, widths: number[]): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true })
  const cdp = await page.context().newCDPSession(page)
  const table: string[] = []
  const raw: Record<string, unknown> = {}
  await noNotices(page)
  for (const width of widths) {
    await setListWidth(page, cdp, width, 1100)
    await page.mouse.move(2, 2)
    await page.waitForTimeout(500)
    const rows = await page.evaluate(readRows, null)
    raw[width] = rows
    const names = rows.map((r) => r.nameWidth)
    const cut = rows.filter((r) => r.cutBadges > 0).map((r) => `${path.basename(r.file, ".md").slice(-6)}: ${r.cutBadges}`)
    const wrong = rows.flatMap((r) => r.wrong.map((w) => `${path.basename(r.file, ".md").slice(-6)}: ${w}`))
    table.push(
      `| ${width} | ${misaligned(rows, width).join("<br>") || "0"} | ${wrong.join("<br>") || "なし"} | ${cut.join("<br>") || "なし"} | ${[...new Set(rows.map((r) => r.height))].join(", ")} | ${names.join(" / ")} |`,
    )
    await noNotices(page)
    const box = (await page.locator(".taskchute-view-root .task-list").boundingBox())!
    await page.screenshot({
      path: path.join(OUT, `${name}-${width}.png`),
      clip: { x: box.x, y: box.y, width: box.width, height: Math.min(box.height, 860) },
    })
    // None came while the picture was taken.
    expect(await page.locator(".notice").count(), `notices at ${width}px`).toBe(0)
  }
  const text = [
    `# ${name}`,
    "",
    "| 一覧の幅 | そろわない列（左端の範囲 px） | 重なり | 切れた印の数 | 行の高さ | タスク名の幅（上の行から） |",
    "| --- | --- | --- | --- | --- | --- |",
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
    await record(page, "mouse-light", [1100, 960, 930, 901, 900, 840, 760, 640, 575, 480, 441, 430])
    await scheme(page, true)
    await record(page, "mouse-dark", [1100, 840, 575])
    await scheme(page, false)
    await setEstimates(page, false)
    await record(page, "mouse-no-estimates", [1100, 901, 840, 575])
  })

  test("a finger", async ({ obsidian }) => {
    test.setTimeout(5 * 60_000)
    const { page } = obsidian
    await useFinger(page, { width: 1100, height: 1100 })
    await openMixedDay(page)
    await scheme(page, false)
    await record(page, "finger-light", [1100, 960, 930, 901, 900, 840, 760, 640, 575, 549, 521, 480, 430, 390])
    await setEstimates(page, false)
    await record(page, "finger-no-estimates", [901, 480])
  })
})

test("English with a mouse", async ({ obsidian }, testInfo) => {
  test.setTimeout(5 * 60_000)
  const { page } = obsidian
  await enableAiTasks(page, writeFakeClaude(testInfo.outputPath("bin"), "runs-until-killed"))
  await openMixedDay(page)
  await scheme(page, false)
  await record(page, "english-mouse", [1100, 840, 575])
})
