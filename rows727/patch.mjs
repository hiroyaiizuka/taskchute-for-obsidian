// Writes down what the page looked like when the grip did not show. The checks themselves stay as they are.
import fs from "node:fs"
const file = "tests/e2e/specs/today/align-task-rows.spec.ts"
const text = fs.readFileSync(file, "utf8")
const mark = '    await row.hover()\n    await grip.hover()\n    await expect.soft(grip, `the grip under the mouse ${where}`).toHaveCSS("opacity", "1")\n'
if (text.split(mark).length !== 2) throw new Error("the lines to watch moved")
const state = `    await row.evaluate((el) => { (window as unknown as { seenRow?: Element }).seenRow = el })
    await grip.hover()
    const began = Date.now()
    await expect.soft(grip, \`the grip under the mouse \${where}\`).toHaveCSS("opacity", "1")
    const took = Date.now() - began
    if (took > 1000) {
      const look = () => grip.evaluate((el) => {
        const row = el.closest(".task-item")!
        const box = el.getBoundingClientRect()
        const under = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
        return {
          opacity: getComputedStyle(el).opacity, rowHover: row.matches(":hover"), gripHover: el.matches(":hover"),
          sameRow: (window as unknown as { seenRow?: Element }).seenRow === row, under: under ? under.tagName + "." + under.getAttribute("class") : null,
          box: [box.x, box.y, box.width, box.height].map(Math.round), focus: document.hasFocus(), canHover: matchMedia("(hover: hover)").matches,
          hovered: [...document.querySelectorAll(":hover")].map((one) => one.getAttribute("class")).slice(-3),
          body: document.body.className, rowClass: row.className,
        }
      })
      const before = await look()
      const box = (await grip.boundingBox())!
      await page.mouse.move(box.x + box.width / 2 + 1, box.y + box.height / 2 + 1)
      await page.waitForTimeout(300)
      console.log("GRIP " + JSON.stringify({ where, name, took, before, afterMove: await look() }))
    }
`
fs.writeFileSync(file, text.replace(mark, `    await row.hover()\n${state}`))
