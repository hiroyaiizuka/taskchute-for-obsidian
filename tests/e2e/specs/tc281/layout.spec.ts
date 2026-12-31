import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../../fixtures"
import { reply } from "../../helpers/fakeAgent"
import { box, button, click, delivered, kept, middle, observe, restart, right, row, say, start, stopRun } from "../../helpers/tc281"

test.use({ isolatedHome: true, actionTimeout: 12_000 })
test.setTimeout(120_000)
const forms = { short: "Check this", long: "Please review this point. ".repeat(10).trim(), word: "LongWord".repeat(30) }
const later = "Leave this waiting"
const chosen = "Answer this one"

for (const pane of ["center", "default", "minimum"]) for (const [form, text] of Object.entries(forms)) {
  const op = pane + "-" + form
  test(op, async ({ obsidian, home }) => {
    const agent = await start(obsidian.page, home!, { turns: [["until-stopped"], [reply("Ready.")], [reply("Answer.")]] })
    const original = middle(obsidian.page)
    await say(original, text)
    const session = await delivered(agent, text)
    await say(original, later)
    await say(original, chosen)
    await expect(row(original, chosen)).toBeVisible()
    let chat = original
    if (pane === "center") await stopRun(obsidian.page, session)
    else {
      const page = await restart(obsidian, agent, "window")
      chat = await right(page)
      if (pane === "minimum") await page.evaluate(() => {
        ;(window.app.workspace as unknown as { rightSplit: { setSize(width: number): void } }).rightSplit.setSize(1)
      })
      await click(button(chat.locator(".ai-chat__card.is-interrupted:visible"), "Continue"))
      await expect(chat.locator(".ai-chat__reply:visible").last()).toHaveText("Ready.")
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
    fs.appendFileSync(path.join(process.env.TC281_EVIDENCE!, "sizes.jsonl"), JSON.stringify({ op, ...metrics, position }) + "\n")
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
