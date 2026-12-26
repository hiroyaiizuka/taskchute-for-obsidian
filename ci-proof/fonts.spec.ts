import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../../fixtures"
import { misaligned, openMixedDay, readRows, setListWidth, useFinger } from "../../helpers/taskRows"

// Throwaway: what the finger test reads near 640.5px, and in which fonts.
test("readings near 640.5px", async ({ obsidian }) => {
  test.setTimeout(4 * 60_000)
  const { page } = obsidian
  await useFinger(page, { width: 1100, height: 900 })
  await openMixedDay(page)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send("DOM.enable")
  await cdp.send("CSS.enable")
  const { root } = await cdp.send("DOM.getDocument", { depth: 0 })
  const fonts: Record<string, string> = {}
  for (const selector of [".task-name", ".task-time-range", ".tc-estimate", ".task-timer-display", ".task-goal-badge", ".reminder-icon", ".task-actions-badge"]) {
    const { nodeIds } = await cdp.send("DOM.querySelectorAll", { nodeId: root.nodeId, selector: `.task-item ${selector}` })
    const seen = new Map<string, number>()
    for (const nodeId of nodeIds) {
      const { fonts: used } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId })
      for (const { familyName, glyphCount } of used) seen.set(familyName, (seen.get(familyName) ?? 0) + glyphCount)
    }
    fonts[selector] = [...seen].map(([name, count]) => `${name}:${count}`).join(" ")
  }
  // Each badge of the row that has four: its text, its width and its font.
  const badges = []
  const four = page.locator(".task-item", { hasText: "4" }).first()
  for (const selector of [".reminder-icon", ".recipe-task-badge", ".task-actions-badge", ".task-goal-badge"]) {
    const shown = await four.locator(selector).first().evaluate((el) => {
      el.setAttribute("data-probe", "1")
      const style = getComputedStyle(el)
      return { text: el.textContent, html: el.innerHTML.slice(0, 80), width: el.getBoundingClientRect().width, padding: style.paddingLeft, margin: style.marginLeft, size: style.fontSize }
    })
    const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: `${selector}[data-probe]` })
    const { fonts: used } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId })
    badges.push({ selector, ...shown, font: used.map((f) => f.familyName).join("+") })
  }
  const readings = []
  for (const width of [901, 900.5, 760, 720, 700, 680, 670, 660, 655, 650, 645, 641, 640.5, 640, 600, 575]) {
    await setListWidth(page, cdp, width)
    await page.waitForTimeout(400)
    for (const elapsed of [null, "00:59:59", "10:00:00"]) {
      const rows = await page.evaluate(readRows, elapsed)
      const widths = await page.evaluate(() =>
        [".task-time-range", ".tc-estimate", ".task-timer-display", ".task-duration", ".tc-estimate-actual", ".task-name-container", ".task-name-badges"].map((selector) => [
          selector,
          Math.max(...Array.from(document.querySelectorAll(`.task-item ${selector}`), (el) => Math.round(el.getBoundingClientRect().width * 10) / 10)),
        ]),
      )
      readings.push({ width, elapsed, misaligned: misaligned(rows, width), widths: Object.fromEntries(widths), rows })
    }
    if ([641, 640.5, 640].includes(width)) await page.screenshot({ path: path.join(process.env.PROBE_DIR!, `${width}.png`) })
  }
  fs.writeFileSync(path.join(process.env.PROBE_DIR!, "readings.json"), JSON.stringify({ fonts, badges, readings }, null, 1))
  expect(readings.length).toBeGreaterThan(0)
})
