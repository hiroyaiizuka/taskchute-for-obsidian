import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../../fixtures"
import { misaligned, mixedDayRow, openMixedDay, readRows, setListWidth, useFinger } from "../../helpers/taskRows"

// Throwaway: how much room the parts of a row leave each other, and in which fonts.
for (const mode of ["finger", "mouse"] as const) {
  test(`room between the parts, with a ${mode}`, async ({ obsidian }) => {
    test.setTimeout(90_000)
    const { page } = obsidian
    if (mode === "finger") await useFinger(page, { width: 1100, height: 900 })
    await openMixedDay(page)
    const row = mixedDayRow(page, "running")
    await expect(row.locator(".task-goal-badge")).toBeVisible({ timeout: 5_000 })
    const cdp = await page.context().newCDPSession(page)
    await cdp.send("DOM.enable")
    await cdp.send("CSS.enable")
    const parts = []
    for (const selector of [".task-name", ".reminder-icon", ".recipe-task-badge", ".task-actions-badge", ".task-goal-badge", ".task-time-range", ".tc-estimate", ".task-timer-display"]) {
      const shown = await row.locator(selector).first().evaluate((el) => {
        el.setAttribute("data-probe", "1")
        return { text: el.textContent, width: el.getBoundingClientRect().width, size: getComputedStyle(el).fontSize }
      }, undefined, { timeout: 5_000 })
      const { root } = await cdp.send("DOM.getDocument", { depth: 0 })
      const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: `${selector}[data-probe]` })
      const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId })
      parts.push({ selector, ...shown, font: fonts.map((f) => f.familyName).join("+") })
    }
    const readings = []
    for (const width of [660, 650, 645, 641, 640.5, 640, 521, 520, 480, 460, 450, 445, 441, 440.5, 430, 415, 401]) {
      await setListWidth(page, cdp, width)
      await page.waitForTimeout(300)
      const rows = await page.evaluate(readRows, null)
      // Per row, in px: what is left between the end of one part and the start of the next; below 0 they overlap.
      const room = await page.evaluate(() =>
        Array.from(document.querySelectorAll<HTMLElement>(".taskchute-view-root .task-item"), (item) => {
          const rect = (selector: string) => {
            const r = item.querySelector(selector)?.getBoundingClientRect()
            return r && r.width > 0 ? r : null
          }
          const between = (a: DOMRect | null, b: DOMRect | null) => (a && b && a.bottom > b.top + 0.6 && b.bottom > a.top + 0.6 ? Math.round((b.left - a.right) * 10) / 10 : null)
          const actual = rect(".tc-estimate-actual") ?? rect(".task-timer-display") ?? rect(".task-duration")
          return {
            row: item.dataset.taskPath?.slice(-8, -3),
            name: Math.round((rect(".task-name")?.width ?? 0) * 10) / 10,
            clockToEstimate: between(rect(".task-time-range"), rect(".tc-estimate")),
            estimateToMeasured: between(rect(".tc-estimate"), actual),
            estimateToComment: between(rect(".tc-estimate"), rect(".comment-button")),
            measuredToComment: between(actual, rect(".comment-button")),
          }
        }),
      )
      readings.push({
        width,
        misaligned: misaligned(rows, width),
        wrong: rows.flatMap((r) => r.wrong.map((w) => `${r.file.slice(-8, -3)}: ${w}`)),
        cutBadges: rows.filter((r) => r.cutBadges > 0).map((r) => `${r.file.slice(-8, -3)}: ${r.cutBadges}`),
        room,
      })
      if ([640.5, 640, 441, 440.5].includes(width)) await page.screenshot({ path: path.join(process.env.PROBE_DIR!, `${mode}-${width}.png`) })
    }
    fs.writeFileSync(path.join(process.env.PROBE_DIR!, `${mode}.json`), JSON.stringify({ parts, readings }, null, 1))
  })
}
