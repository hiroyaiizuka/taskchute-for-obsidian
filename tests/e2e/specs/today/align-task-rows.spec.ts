import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { enableAiTasks, rowState, showBoard, writeFakeClaude } from "../../helpers/aiTask"
import { misaligned, mixedDayRow, openMixedDay, readRows, setEstimates, setListWidth, useFinger, type RowReading } from "../../helpers/taskRows"

// LEV-694: each row used to place its clock, estimate and project by
// what that row had, so nothing lined up down the list.

/** A row of one line is its button, 4px above and below it, and the line under it. */
const ONE_LINE = 9.5
/** A narrow row is its name, the clock and one line that wraps under it: 61.3px at the most in Obsidian. */
const TWO_LINES = 62

const places = (rows: RowReading[]) => rows.map((r) => [r.starts, r.nameWidth, r.nameBoxEnd, r.widths, r.badgeGap, r.top, r.height])

/** The grip shows only while the mouse is on its row, and showing it moves nothing in any row. */
async function expectGripMovesNothing(page: Page, rest: RowReading[], where: string): Promise<void> {
  for (const name of ["shortWithGoal", "running"] as const) {
    const row = mixedDayRow(page, name)
    const grip = row.locator(".drag-handle")
    await expect.soft(grip, `the grip before pointing at the row ${where}`).toHaveCSS("opacity", "0")
    await row.hover()
    await grip.hover()
    await expect.soft(grip, `the grip under the mouse ${where}`).toHaveCSS("opacity", "1")
    expect.soft(places(await page.evaluate(readRows, null)), `pointing at a grip ${where}`).toEqual(places(rest))
  }
}

// Coordinates from the inner left edge of the list, with a mouse.
const columns = ["nameWidth", "project", "projectWidth", "time", "estimate", "measured", "comment", "routine"] as const
const estimatesOff: Record<number, (number | undefined)[]> = {
  800: [150, 238, 235, 486, undefined, 588, 662, 718],
  850: [177, 265, 235, 536, undefined, 638, 712, 768],
  900: [227, 315, 235, 586, undefined, 688, 762, 818],
  1280: [564.5, 695, 235, 966, undefined, 1068, 1142, 1198],
  1359: [599.3, 774, 235, 1045, undefined, 1147, 1221, 1277],
  1360: [631, 743, 249, 1046, undefined, 1148, 1222, 1278],
  1440: [668.2, 823, 249, 1126, undefined, 1228, 1302, 1358],
  1559: [723.4, 942, 249, 1245, undefined, 1347, 1421, 1477],
  1560: [647.4, 872.4, 313.6, 1194, undefined, 1298, 1398, 1480],
  1680: [697.2, 876, 337.7, 1314, undefined, 1418, 1518, 1600],
}
const estimatesOn: Record<number, number[]> = {
  800: [150, 238, 182, 428, 530, 588, 662, 718],
  900: [197, 285, 235, 528, 630, 688, 762, 818],
  1280: [564.5, 665, 235, 908, 1010, 1068, 1142, 1198],
  1440: [668.2, 811, 249, 1068, 1170, 1228, 1302, 1358],
  1560: [647.4, 816.4, 313.6, 1138, 1240, 1298, 1398, 1480],
  1680: [697.2, 876, 337.7, 1258, 1360, 1418, 1518, 1600],
}

function expectColumns(rows: RowReading[], expected: (number | undefined)[], where: string): void {
  const starts = Object.assign({}, ...rows.map((r) => r.starts)) as Record<string, number>
  expect.soft(starts.name, `name ${where}`).toBe(80)
  const sizes: Record<string, number> = { ...starts, nameWidth: rows[0].nameBoxEnd - starts.name, projectWidth: rows[0].widths.project }
  columns.forEach((key, i) => {
    const target = expected[i]
    if (target === undefined) expect.soft(sizes[key], `${key} ${where}`).toBeUndefined()
    else expect.soft(Math.abs(sizes[key] - target), `${key} ${where}: expected ${target}, got ${sizes[key]}`).toBeLessThanOrEqual(1)
  })
}

type Expected = {
  estimates?: boolean
  mouse: boolean
  twoLines?: number[]
  /** One line, with no room for four badges: the clock stays readable, and names and badges are cut off. */
  tight?: number[]
}

/** Returns the width of the widest name at each list width. */
async function expectAligned(page: Page, widths: number[], { mouse, estimates = true, twoLines = [], tight = [] }: Expected): Promise<Record<number, number>> {
  const cdp = await page.context().newCDPSession(page)
  const names: Record<number, number> = {}
  for (const width of widths) {
    await setListWidth(page, cdp, width)
    await page.mouse.move(2, 2)
    await page.waitForTimeout(400)
    const where = `in a ${width}px list`
    const rows = await page.evaluate(readRows, null)
    expect(rows).toHaveLength(10)
    const expected = (estimates ? estimatesOn : estimatesOff)[width]
    if (mouse && expected) expectColumns(rows, expected, where)
    if (width >= 800) {
      const sizes = { time: 94, estimate: 50, measured: 58, comment: width >= 1560 ? 64 : 48 }
      for (const [key, size] of Object.entries(sizes)) {
        const wrong = rows.filter((r) => key in r.widths && Math.abs(r.widths[key] - size) > 1).map((r) => r.file)
        expect.soft(wrong, `${key} should be ${size}px wide ${where}`).toEqual([])
      }
    }
    expect.soft(misaligned(rows), `columns and badge gaps ${where}`).toEqual([])
    const gaps = rows.flatMap((r) => r.badgeGap === null ? [] : [r.badgeGap])
    expect.soft(gaps.length, `rows with badges ${where}`).toBeGreaterThanOrEqual(3)
    expect.soft(gaps.filter((gap) => Math.abs(gap - 8) > 1), `gaps after names ${where}`).toEqual([])
    expect.soft(rows.flatMap((r) => r.wrong.map((w) => `${r.file}: ${w}`)), `overlaps, robot button gaps and early truncation ${where}`).toEqual([])
    // Even where names are cut, a row without badges says what it is.
    const gone = rows.filter((r) => r.badgeGap === null && r.nameWidth < 20).map((r) => `${r.file}: ${r.nameWidth}`)
    expect.soft(gone, `names gone ${where}`).toEqual([])
    const isTall = (r: RowReading) => (twoLines.includes(width) ? r.height > TWO_LINES : r.aroundButton > ONE_LINE)
    expect.soft(rows.filter(isTall).map((r) => `${r.file}: ${r.height}`), `tall rows ${where}`).toEqual([])
    if (!tight.includes(width)) {
      const cut = rows.filter((r) => r.cutBadges > 0).map((r) => `${r.file}: ${r.cutBadges}`)
      expect.soft(cut, `cut badges ${where}`).toEqual([])
      const short = rows.filter((r) => r.nameCut && !r.file.includes("長い名前")).map((r) => `${r.file}: ${r.nameWidth}`)
      expect.soft(short, `short names cut ${where}`).toEqual([])
    }
    if (mouse) await expectGripMovesNothing(page, rows, where)
    // The seconds, minutes and hours that pass move nothing.
    const times = ["00:09:59", "00:10:00", "00:59:59", "01:00:00", "10:00:00"]
    // Finish with two hour digits so the next, narrower layout starts at its normal timer width.
    if (width >= 800) times.unshift("100:00:00")
    for (const elapsed of times) {
      const later = await page.evaluate(readRows, elapsed)
      expect.soft(places(later), `at ${elapsed} ${where}`).toEqual(places(rows))
    }
    names[width] = Math.max(...rows.map((r) => r.nameWidth))
  }
  return names
}

async function expectIdleClock(page: Page, mouse: boolean): Promise<void> {
  const idle = mixedDayRow(page, "idle")
  const start = idle.locator(".task-time-start")
  await expect(start).toHaveText("--:--")
  await page.mouse.move(2, 2)
  const clock = idle.locator(".task-time-range")
  await expect(clock).toHaveCSS("opacity", "0")
  if (mouse) {
    await idle.hover()
    await expect(clock).toHaveCSS("opacity", "1")
    await start.click()
    const input = page.locator(".taskchute-time-popup-input")
    await expect(input).toHaveValue("")
    await input.fill("08:15")
    await input.press("Escape")
    await expect(input).toHaveCount(0)
    expect(await rowState(idle)).toBe("idle")
    await expect(start).toHaveText("--:--")
    await page.mouse.move(2, 2)
    await expect(clock).toHaveCSS("opacity", "0")
  }
}

/** Only the narrow layout always gives the estimate space back to the name. */
async function expectAlignedWithoutEstimates(page: Page, mouse: boolean, withEstimates: Record<number, number>): Promise<void> {
  await expectIdleClock(page, mouse)
  await setEstimates(page, false)
  await expectIdleClock(page, mouse)
  const widths = [799.5, 760, 575]
  const names = await expectAligned(page, [...Object.keys(estimatesOff).map(Number), 1100, 840, 800.5, ...widths], { mouse, estimates: false })
  for (const width of widths) {
    // An estimate is 64px wide, with a gap of 8px before it.
    expect.soft(names[width] - withEstimates[width], `room the names gained in a ${width}px list`).toBeGreaterThan(70)
  }
  await setEstimates(page, true)
  await expectIdleClock(page, mouse)
}

/** The running row's link would start a browser, whose window can cover the mouse and take the hover off a grip. */
async function openMixedDayWithoutBrowser(page: Page): Promise<void> {
  const link = "https://example.com/"
  const held = await page.evaluateHandle((url) => {
    const original = Reflect.get(window, "open")
    const opened: string[] = []
    window.open = (...args) => {
      if (String(args[0]) !== url) return original.apply(window, args)
      opened.push(url)
      return null
    }
    return { opened, restore: () => void (window.open = original) }
  }, link)
  try {
    await openMixedDay(page)
    await expect.poll(() => held.evaluate(({ opened }) => opened), "links the running row opened").toEqual([link])
  } finally {
    await held.evaluate(({ restore }) => restore())
    await held.dispose()
  }
}

test.describe("Read a day of mixed rows down its columns", () => {
  test.describe("in Japanese", () => {
    test.use({ language: "ja" })

    test("with a mouse every row starts its columns at the same place, however wide the list", async ({ obsidian }, testInfo) => {
      test.setTimeout(4 * 60_000)
      const { page } = obsidian
      await enableAiTasks(page, writeFakeClaude(testInfo.outputPath("bin"), "runs-until-killed"))
      // The rows of the AI and of the user are read together.
      await showBoard(page, "mixed")
      await openMixedDayWithoutBrowser(page)
      await expect(mixedDayRow(page, "aiIdle").locator(".ai-task-edit-button")).toBeVisible()
      // The grip is read as soon as the mouse is on it, not while it fades in.
      await page.addStyleTag({ content: ".drag-handle { transition: none !important; }" })
      const names = await expectAligned(page, [1680, 1560, 1440, 1280, 1100, 960, 930, 900, 840, 800.5, 800, 799.5, 760, 640.5, 640, 521, 520, 480, 441, 440.5, 440, 430, 575], {
        mouse: true,
        twoLines: [520, 480, 441, 440.5, 440, 430],
        tight: [521],
      })

      // At 575px a finished row has no room for its measured time, so the estimate's label says it.
      const done = mixedDayRow(page, "done")
      await expect(done.locator(".tc-estimate-actual")).toBeHidden()
      const both = /^見積もり 01:30 → 所要時間 \d\d:\d\d$/
      await expect(done.locator(".tc-estimate")).toHaveAttribute("title", both)
      await expect(done.locator(".tc-estimate")).toHaveAttribute("aria-label", both)

      await expectAlignedWithoutEstimates(page, true, names)
    })
  })

  test("with a finger every row starts its columns at the same place, however wide the list", async ({ obsidian }) => {
    test.setTimeout(4 * 60_000)
    const { page } = obsidian
    await useFinger(page, { width: 1100, height: 900 })
    await openMixedDay(page)
    const scrollbar = await page.locator(".taskchute-view-root .task-list").evaluate((el: HTMLElement) => el.offsetWidth - el.clientWidth - 2 * el.clientLeft)
    expect(scrollbar, "the list's scrollbar is as wide as Android's").toBe(5)
    const names = await expectAligned(page, [1680, 1560, 1440, 1280, 1100, 960, 930, 900, 840, 800.5, 800, 799.5, 760, 640.5, 640, 575, 549, 521, 520, 480, 441, 440.5, 440, 430], {
      mouse: false,
      twoLines: [520, 480, 441, 440.5, 440, 430],
      tight: [549, 521],
    })
    await expectAlignedWithoutEstimates(page, false, names)
  })
})
