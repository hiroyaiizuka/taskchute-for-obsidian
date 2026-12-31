import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks } from "../../helpers/aiTask"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { box, button, click, delivered, kept, observe, row, say } from "../../helpers/botPicture"

test.use({ isolatedHome: true, actionTimeout: 12_000 })
test.setTimeout(120_000)
const forms = { short: "Check this", long: "Please review this point. ".repeat(10).trim(), word: "LongWord".repeat(30) }
const later = "Leave this waiting"
const chosen = "Answer this one"

for (const pane of ["default", "minimum"]) for (const [form, text] of Object.entries(forms)) {
  const op = pane + "-" + form
  test(op, async ({ obsidian, home }) => {
    const page = obsidian.page
    await page.setViewportSize({ width: 1440, height: 900 })
    const agent = writeFakeAgent(home!, { turns: [["until-stopped"], [reply("Answer.")]] })
    await enableAiTasks(page, agent.cli)
    await page.evaluate(id => window.app.commands.executeCommandById(id), PLUGIN_ID + ":open-session-history")
    await click(page.locator(".mod-right-split .ai-chat__new:visible"))
    await click(page.locator(".menu-item:visible", { hasText: "Claude" }).first())
    const chat = page.locator(".mod-right-split .ai-chat:visible")
    await say(chat, text)
    const session = await delivered(agent, text)
    await say(chat, later)
    await say(chat, chosen)
    await expect(row(chat, chosen)).toBeVisible()
    await click(chat.locator('.ai-chat__send[aria-label="Stop"]:visible'))
    await expect(button(row(chat, text), "Resend")).toBeVisible()
    if (pane === "minimum") {
      const page = chat.page()
      const split = page.locator(".workspace-split.mod-right-split:visible")
      const start = (await split.boundingBox())!
      const y = start.y + start.height / 2
      const handle = await page.evaluate(({ x, y }) => {
        for (let d = 0; d <= 8; d++) for (const edge of [x + d, x - d]) {
          const el = document.elementFromPoint(edge, y)
          if (el && (/resize/.test(getComputedStyle(el).cursor) || el.className.toString().includes("resize-handle"))) return edge
        }
        return null
      }, { x: start.x, y })
      expect(handle).not.toBeNull()
      await page.mouse.move(handle!, y)
      await page.mouse.down()
      const widths = [start.width]
      for (let x = handle! + 20; x < start.x + start.width; x += 20) {
        await page.mouse.move(x, y, { steps: 4 })
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
        widths.push((await split.boundingBox())?.width ?? 0)
        if (widths.length > 3 && widths.at(-1) === widths.at(-2) && widths.at(-2) === widths.at(-3)) break
      }
      await page.mouse.up()
      fs.appendFileSync(path.join(process.env.DEVICE_EVIDENCE!, "drag.jsonl"), JSON.stringify({ op, widths }) + "\n")
      await observe(op, "dragged", chat, agent, { [text]: 1, [chosen]: 0, [later]: 0 })
      expect(widths.at(-1)).toBeLessThan(widths[0])
      expect(widths.at(-1)).toBe(widths.at(-2))
    }
    if (process.env.DEVICE_BUILD === "baseline") {
      await expect(row(chat, text).locator(".ai-chat__queued-label")).toHaveText("Delivery unconfirmed")
      await observe(op, "end", chat, agent, { [text]: 1, [chosen]: 0, [later]: 0 })
      return
    }
    await kept(chat, text, "Delivery unconfirmed")
    await kept(chat, later)
    const warning = row(chat, text)
    await warning.scrollIntoViewIfNeeded()
    const before = { [text]: 1, [chosen]: 0, [later]: 0 }
    await observe(op, "warning", chat, agent, before)
    const metrics = await warning.evaluate(el => {
      const rect = (element: Element) => {
        const { x, y, right, bottom, width, height } = element.getBoundingClientRect()
        return { x, y, right, bottom, width, height, overflow: element.scrollWidth - element.clientWidth }
      }
      const parent = el.closest(".ai-chat__chat")!
      return { panel: rect(parent), row: rect(el), parts: Array.from(el.children, rect), box: rect(parent.querySelector("textarea.ai-chat__input")!) }
    })
    const send = button(row(chat, chosen), "Send now")
    await expect(send).toBeVisible()
    const position = await send.boundingBox()
    fs.appendFileSync(path.join(process.env.DEVICE_EVIDENCE!, "sizes.jsonl"), JSON.stringify({ op, ...metrics, position }) + "\n")
    const { panel, parts, box: input } = metrics
    expect(input.bottom).toBeLessThanOrEqual(panel.bottom + 1)
    expect(input.height).toBeGreaterThan(0)
    expect(parts.length).toBeGreaterThanOrEqual(5)
    for (const part of parts) {
      expect(part.width).toBeGreaterThan(0)
      expect(part.x).toBeGreaterThanOrEqual(panel.x - 1)
      expect(part.right).toBeLessThanOrEqual(panel.right + 1)
      expect(part.y).toBeGreaterThanOrEqual(panel.y - 1)
      expect(part.bottom).toBeLessThanOrEqual(input.y + 1)
      expect(part.overflow).toBeLessThanOrEqual(1)
    }
    expect(position!.x + position!.width).toBeLessThanOrEqual(panel.right + 1)
    await click(button(warning, "Resend"))
    const modal = chat.page().locator(".modal:visible")
    await expect(modal).toContainText("duplicate")
    await observe(op, "confirmation", chat, agent, before)
    await click(button(modal, "Cancel"))
    await click(button(warning, "Remove"))
    await expect(warning).toHaveCount(0)
    await click(send)
    expect(await delivered(agent, chosen)).toBe(session)
    await kept(chat, later)
    await observe(op, "end", chat, agent, { ...before, [chosen]: 1 })
    expect(agent.messages().filter(s => s.includes(text))).toHaveLength(1)
    expect(agent.messages().filter(s => s.includes(later))).toHaveLength(0)
    expect(agent.messages().filter(s => s.includes(chosen))).toHaveLength(1)
    await expect(box(chat)).toHaveValue("")
  })
}
