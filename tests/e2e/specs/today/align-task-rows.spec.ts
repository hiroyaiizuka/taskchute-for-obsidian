import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { enableAiTasks, writeFakeClaude } from "../../helpers/aiTask"
import { misaligned, mixedDayRow, openMixedDay, readRows, setListWidth, useFinger } from "../../helpers/taskRows"

// LEV-694: each row used to place its clock, estimate, project and badges by
// what that row had, so nothing lined up down the list.

/** A row of one line is its button, 4px above and below it, and the line under it. */
const ONE_LINE = 9.5

/** `tight`: one line, with no room for four badges; the clock stays readable and the last badges are cut off. */
async function expectAligned(page: Page, widths: number[], { twoLines, tight }: { twoLines: number[]; tight: number[] }): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  for (const width of widths) {
    await setListWidth(page, cdp, width)
    await page.mouse.move(2, 2)
    await page.waitForTimeout(400)
    const where = `in a ${width}px list`
    const rows = await page.evaluate(readRows, null)
    expect(rows).toHaveLength(10)
    expect.soft(misaligned(rows, width), `columns ${where}`).toEqual([])
    expect.soft(rows.flatMap((r) => r.wrong.map((w) => `${r.file}: ${w}`)), `overlaps ${where}`).toEqual([])
    if (!twoLines.includes(width)) {
      const tall = rows.filter((r) => r.aroundButton > ONE_LINE).map((r) => `${r.file}: ${r.height}`)
      expect.soft(tall, `tall rows ${where}`).toEqual([])
    }
    if (!tight.includes(width)) {
      const cut = rows.filter((r) => r.cutBadges > 0).map((r) => `${r.file}: ${r.cutBadges}`)
      expect.soft(cut, `cut badges ${where}`).toEqual([])
    }
    // The seconds, minutes and hours that pass move nothing.
    const places = rows.map((r) => [r.starts, r.nameWidth, r.height])
    for (const elapsed of ["00:09:59", "00:10:00", "00:59:59", "01:00:00", "10:00:00"]) {
      const later = await page.evaluate(readRows, elapsed)
      expect.soft(later.map((r) => [r.starts, r.nameWidth, r.height]), `at ${elapsed} ${where}`).toEqual(places)
    }
  }
}

test.describe("Read a day of mixed rows down its columns", () => {
  test.describe("in Japanese", () => {
    test.use({ language: "ja" })

    test("with a mouse every row starts its columns at the same place, however wide the list", async ({ obsidian }, testInfo) => {
      test.setTimeout(4 * 60_000)
      const { page } = obsidian
      await enableAiTasks(page, writeFakeClaude(testInfo.outputPath("bin"), "runs-until-killed"))
      await openMixedDay(page)
      await expectAligned(page, [1100, 900, 840, 760, 640, 480, 441, 430, 575], { twoLines: [430], tight: [480, 441] })

      // At 575px a finished row has no room for its measured time, so the estimate's label says it.
      const done = mixedDayRow(page, "done")
      await expect(done.locator(".tc-estimate-actual")).toBeHidden()
      const both = /^見積もり 1h30m → 所要時間 \d+m$/
      await expect(done.locator(".tc-estimate")).toHaveAttribute("title", both)
      await expect(done.locator(".tc-estimate")).toHaveAttribute("aria-label", both)
    })
  })

  test("with a finger every row starts its columns at the same place, however wide the list", async ({ obsidian }) => {
    test.setTimeout(4 * 60_000)
    const { page } = obsidian
    await useFinger(page, { width: 1100, height: 900 })
    await openMixedDay(page)
    await expectAligned(page, [1100, 900, 840, 760, 640, 575, 549, 521, 480, 430], { twoLines: [480, 430], tight: [549, 521] })
  })
})
