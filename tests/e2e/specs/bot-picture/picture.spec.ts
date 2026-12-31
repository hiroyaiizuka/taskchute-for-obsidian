import { expect, test } from "../../fixtures"
import type { Page } from "@playwright/test"
import { PLUGIN_ID } from "../../helpers/aiTask"
import { botView } from "../../helpers/bots"
import { reply } from "../../helpers/fakeAgent"
import { box, button, click, delivered, kept, middle, observe, restart, right, row, say, start, stopRun } from "../../helpers/botPicture"

test.use({ isolatedHome: true })
test.setTimeout(120_000)
const first = "Initial question"
const image = "Please check this picture"
const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

async function restartAI(page: Page): Promise<void> {
  // Settings can have a separate window. Keep the license local to this fixture.
  const windowOpened = page.context().waitForEvent("page", { timeout: 5_000 }).catch(() => null)
  await page.evaluate(id => {
    const { licenseManager } = window.app.plugins.plugins[id] as { licenseManager: { syncFromServer: () => Promise<unknown> } }
    licenseManager.syncFromServer = () => Promise.resolve({ status: "active" })
    window.app.setting.open()
    window.app.setting.openTabById(id)
    const tab = window.app.setting.activeTab as { update?: () => void } | null
    tab?.update?.()
  }, PLUGIN_ID)
  const settings = (await windowOpened) ?? page
  const enabled = settings.locator(".setting-item", { hasText: "Enable AI tasks" }).locator(".checkbox-container")
  const pro = settings.locator(".setting-item", { hasText: "Pro settings" }).first()
  await expect(enabled.or(pro).first()).toBeVisible()
  if (!(await enabled.isVisible())) await click(pro)
  const manager = () => page.evaluate(id => !!(window.app.plugins.plugins[id] as { aiTaskManager?: unknown }).aiTaskManager, PLUGIN_ID)
  await expect(enabled).toHaveClass(/is-enabled/)
  await click(enabled)
  await expect.poll(manager).toBe(false)
  await expect(enabled).not.toHaveClass(/is-enabled/)
  await click(enabled)
  await expect.poll(manager, { timeout: 20_000 }).toBe(true)
  await expect(enabled).toHaveClass(/is-enabled/)
  await page.evaluate(() => window.app.setting.close())
  await expect.poll(async () => settings.isClosed() || !await enabled.isVisible().catch(() => false)).toBe(true)
}

const cases = ["reload", "window", "kill"] as const
for (const exit of process.env.DEVICE_BUILD === "product" ? [...cases, "partial"] as const : cases) {
  test("picture in a Bot chat on the right after crash and " + exit, async ({ obsidian, home }) => {
    const op = "e-" + exit
    const page = obsidian.page
    const partial = exit === "partial"
    const answer = partial ? "Part of the answer" : "Continued."
    const agent = await start(page, home!, {
      turns: [[reply("Ready.")], [{ crash: "forced agent exit" }], partial ? [reply(answer), "until-stopped"] : [reply(answer)]],
    })
    await say(middle(page), first)
    const session = await delivered(agent, first)
    await expect(middle(page).locator(".ai-chat__reply")).toHaveText("Ready.")
    await expect(middle(page).locator(".ai-chat__working")).toHaveCount(0)
    await stopRun(page, session)
    await click(botView(page).locator(".bot-view__row[data-project] .bot-view__open:visible", { hasText: "Course site" }))
    await expect(middle(page)).toHaveCount(0)
    const chat = await right(page, session)
    await click(button(chat.locator(".ai-chat__toolbar:visible"), "Add"))
    const [picker] = await Promise.all([
      page.waitForEvent("filechooser"),
      click(page.locator(".menu-item:visible", { hasText: "Add image" })),
    ])
    await picker.setFiles({ name: "sketch.png", mimeType: "image/png", buffer: Buffer.from(pixel, "base64") })
    await expect(chat.locator(".ai-chat__attachments")).toBeVisible()
    await say(chat, image)
    expect(await delivered(agent, image)).toBe(session)
    const prompts = agent.received().filter(entry => entry.method === "session/prompt")
    expect(prompts[1].params.prompt).toContainEqual(expect.objectContaining({ type: "image", data: pixel }))
    const counts = { [first]: 1, [image]: 1 }
    await expect(chat.locator(".ai-chat__card.is-interrupted:visible")).toBeVisible()
    await observe(op, "crashed", chat, agent, counts)
    const back = await right(await restart(obsidian, agent, exit === "partial" ? "window" : exit))
    const resume = button(back.locator(".ai-chat__card.is-interrupted:visible"), "Continue")
    await expect(resume).toBeVisible()
    await observe(op, "restored", back, agent, counts)
    await click(resume)
    await expect(back.locator(".ai-chat__reply:visible").last()).toHaveText(answer, { timeout: 20_000 })
    if (partial) await expect(back.locator('.ai-chat__send[aria-label="Stop"]:visible')).toBeVisible()
    await observe(op, "continued", back, agent, counts)
    if (process.env.DEVICE_BUILD === "baseline") {
      await expect(row(back, image)).toHaveCount(0)
      await expect(box(back)).toHaveValue(exit === "reload" ? "" : image)
      await observe(op, "end", back, agent, counts)
      return
    }
    await expect(box(back)).toHaveValue("")
    await kept(back, image, "Delivery unconfirmed")
    await expect(row(back, image)).toContainText("Images were not saved. Attach them again before sending.")
    await expect(button(row(back, image), "Resend")).toHaveCount(0)
    await restartAI(back.page())
    const restored = await right(back.page())
    await kept(restored, image, "Delivery unconfirmed")
    await expect(box(restored)).toHaveValue("")
    if (partial) {
      await expect(restored.locator(".ai-chat__reply:visible", { hasText: answer })).toHaveText([answer])
      await observe(op, "ai-restarted", restored, agent, counts)
      const again = await right(await restart(obsidian, agent, "window"))
      await expect(again.locator(".ai-chat__reply:visible", { hasText: answer })).toHaveText([answer])
      await kept(again, image, "Delivery unconfirmed")
      await expect(box(again)).toHaveValue("")
      await observe(op, "end", again, agent, counts)
      return
    }
    await observe(op, "ai-restarted", restored, agent, counts)
    const list = restored.locator(".ai-chat__list:visible")
    if (!(await list.isVisible())) await click(restored.locator(".ai-chat__back:visible"))
    const run = list.locator(".ai-chat__row[data-run]:visible")
    await expect(run).toHaveCount(1)
    await run.hover()
    await click(button(run, "Stop and close"))
    const modal = restored.page().locator(".taskchute-confirm-modal:visible")
    await expect(modal).toContainText("Close without saving")
    await expect(modal).toContainText(image)
    await observe(op, "discard-question", restored, agent, counts)
    await click(button(modal, "Cancel"))
    await expect(modal).toHaveCount(0)
    await click(run.locator(".ai-chat__row-self:visible"))
    await kept(restored, image, "Delivery unconfirmed")
    await expect(box(restored)).toHaveValue("")
    await expect(button(row(restored, image), "Resend")).toHaveCount(0)
    await observe(op, "end", restored, agent, counts)
  })
}
