import { expect, type Locator } from "@playwright/test"
import type { FakeAgent } from "./fakeAgent"

async function buttonPosition(box: Locator) {
  return box.evaluate((el) => {
    const frame = el.getBoundingClientRect()
    const border = getComputedStyle(el)
    const button = el.querySelector(".ai-chat__send")!.getBoundingClientRect()
    return {
      right: frame.right - parseFloat(border.borderRightWidth) - button.right,
      bottom: frame.bottom - parseFloat(border.borderBottomWidth) - button.bottom,
      width: button.width,
      height: button.height,
    }
  })
}

export async function expectClearComposer(chat: Locator): Promise<void> {
  const composer = chat.locator(".ai-chat__composer")
  await expect(composer).toBeVisible()
  await expect.poll(() => composer.evaluate((box) => {
    const bar = box.ownerDocument.querySelector(".status-bar")
    if (!bar || getComputedStyle(bar).visibility === "hidden") return false
    const status = bar.getBoundingClientRect()
    return Array.from(box.querySelectorAll("button")).some(button => {
      const b = button.getBoundingClientRect()
      return b.width > 0 && b.height > 0 && b.right > status.left && b.left < status.right &&
        b.bottom > status.top && b.top < status.bottom
    })
  })).toBe(false)
}

export async function checkComposer(chat: Locator, agent: FakeAgent): Promise<void> {
  const box = chat.locator(".ai-chat__composer")
  const input = box.locator("textarea")
  const button = box.locator(".ai-chat__send")
  const cancels = () => agent.received().filter(({ method }) => method === "session/cancel").length
  for (const font of [12, 20]) {
    for (const narrow of [false, true]) {
      await chat.evaluate((el, { font, narrow }) => {
        el.style.setProperty("--font-text-size", `${font}px`)
        el.style.maxWidth = narrow ? "300px" : ""
        ;(window.app.workspace as unknown as { trigger(name: string): void }).trigger("css-change")
      }, { font, narrow })
      await expect(input).toHaveCSS("font-size", `${font}px`)
      const width = async () => (await box.boundingBox())!.width
      if (narrow) await expect.poll(width).toBeLessThan(300)
      else await expect.poll(width).toBeGreaterThan(300)
      await expectClearComposer(chat)
      await expect.poll(() => input.evaluate(el => {
        const style = getComputedStyle(el)
        return Math.abs(el.clientHeight - parseFloat(style.lineHeight) - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom))
      })).toBeLessThanOrEqual(1)
      const line = (await input.boundingBox())!.height
      await input.fill(narrow ? "Please review the draft. ".repeat(5) : "Review the draft.")
      if (narrow) {
        await expect.poll(async () => (await input.boundingBox())!.height).toBeGreaterThan(line)
      }

      const before = cancels()
      const replies = chat.locator(".ai-chat__reply")
      const next = await replies.count()
      await expect(button).toHaveAccessibleName("Send")
      const send = await buttonPosition(box)
      await button.click()
      await expect(replies.nth(next)).toHaveText("Reviewing.", { timeout: 20_000 })
      await expect(button).toHaveAccessibleName("Stop")
      const stop = await buttonPosition(box)
      await button.click()
      await expect.poll(cancels).toBe(before + 1)
      await expect(button).toHaveAccessibleName("Send")
      const again = await buttonPosition(box)

      for (const [state, position] of Object.entries({ send, stop, again })) {
        const { right, bottom } = position
        const label = `${state}, ${font}px, narrow=${narrow}, right=${right}, bottom=${bottom}`
        expect.soft(Math.min(right, bottom), label).toBeGreaterThan(0)
        expect.soft(Math.abs(right - bottom), label).toBeLessThan(0.5)
        if (state !== "send") expect.soft(position, label).toEqual(send)
      }
    }
  }
}
