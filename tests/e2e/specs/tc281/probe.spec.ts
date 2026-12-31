import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks } from "../../helpers/aiTask"
import { botView } from "../../helpers/bots"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { box, button, click, delivered, middle, observe, restart, right, row, say, start, stopRun } from "../../helpers/tc281"

const kind = process.env.TC281_PROBE!
const isBot = kind.includes("-bot-")
const withImage = kind.endsWith("-pic")
const first = "TC281 original question"
const text = "TC281 picture question"
const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
const key = "taskchute-plus.ai-run-session-state.v1"

async function snapshot(page: Page, op: string, step: string): Promise<void> {
  const state = await page.evaluate(k => {
    const app = window.app as unknown as { loadLocalStorage(k: string): unknown }
    return { current: app.loadLocalStorage(k), last: JSON.parse(sessionStorage.getItem("last-run-state") ?? "null") as unknown }
  }, key)
  fs.appendFileSync(path.join(process.env.TC281_EVIDENCE!, "states.jsonl"), JSON.stringify({ op, step, ...state }) + "\n")
}

test.use({ isolatedHome: true })
test.setTimeout(120_000)
for (let i = 1; i <= 20; i++) {
  const op = kind + "-" + i
  test(op, async ({ obsidian, home }) => {
    const page = obsidian.page
    const options = { turns: [[reply("Ready.")], [{ crash: "TC281 forced agent exit" }], [reply("Continued.")]] }
    const agent = isBot ? await start(page, home!, options) : writeFakeAgent(home!, options)
    if (!isBot) {
      await page.setViewportSize({ width: 1440, height: 900 })
      await enableAiTasks(page, agent.cli)
      await page.evaluate(id => window.app.commands.executeCommandById(id), PLUGIN_ID + ":open-session-history")
      await click(page.locator(".mod-right-split .ai-chat__new:visible"))
      await click(page.locator(".menu-item:visible", { hasText: "Claude" }).first())
    }
    const intro = isBot ? middle(page) : page.locator(".mod-right-split .ai-chat:visible")
    await say(intro, first)
    const session = await delivered(agent, first)
    await expect(intro.locator(".ai-chat__reply")).toHaveText("Ready.")
    await expect(intro.locator(".ai-chat__working")).toHaveCount(0)
    if (isBot) {
      await stopRun(page, session)
      await click(botView(page).locator(".bot-view__row[data-project] .bot-view__open:visible", { hasText: "Course site" }))
      await expect(middle(page)).toHaveCount(0)
    } else {
      await page.evaluate(({id, session}) => {
        const { aiTaskManager } = window.app.plugins.plugins[id] as { aiTaskManager: { getRuns(): { sessionId?: string; id: string }[]; stopRun(id: string): void } }
        aiTaskManager.stopRun(aiTaskManager.getRuns().find(run => run.sessionId === session)!.id)
      }, {id: PLUGIN_ID, session})
    }
    const chat = await right(page, session)
    if (withImage) {
      await click(button(chat.locator(".ai-chat__toolbar:visible"), "Add"))
      const [picker] = await Promise.all([page.waitForEvent("filechooser"), click(page.locator(".menu-item:visible", { hasText: "Add image" }))])
      await picker.setFiles({ name: "sketch.png", mimeType: "image/png", buffer: Buffer.from(pixel, "base64") })
      await expect(chat.locator(".ai-chat__attachments")).toBeVisible()
    }
    await say(chat, text)
    expect(await delivered(agent, text)).toBe(session)
    await expect(chat.locator(".ai-chat__card.is-interrupted:visible")).toBeVisible()
    await snapshot(page, op, "crash")
    await page.evaluate(k => {
      window.addEventListener("unload", () => {
        const app = window.app as unknown as { loadLocalStorage(k: string): unknown }
        sessionStorage.setItem("last-run-state", JSON.stringify(app.loadLocalStorage(k)))
      })
    }, key)
    const counts = { [first]: 1, [text]: 1 }
    await observe(op, "crashed", chat, agent, counts)
    await snapshot(page, op, "before")
    const next = await restart(obsidian, agent, "reload")
    await snapshot(next, op, "after")
    const back = await right(next)
    await observe(op, "restored", back, agent, counts)
    // An ordinary chat opens the saved copy itself, with no Continue card.
    if (!isBot) {
      await expect(row(back, text).locator(".ai-chat__queued-label:visible")).toHaveText("Delivery unconfirmed")
      await expect(row(back, text).locator(".ai-chat__queued-text:visible")).toContainText(text)
      return
    }
    await click(button(back.locator(".ai-chat__card.is-interrupted:visible"), "Continue"))
    await expect(back.locator(".ai-chat__reply:visible").last()).toHaveText("Continued.", { timeout: 20_000 })
    await observe(op, "continued", back, agent, counts)
    await snapshot(next, op, "continued")
    await expect(box(back)).toHaveValue("")
    await expect(row(back, text).locator(".ai-chat__queued-label:visible")).toHaveText("Delivery unconfirmed", { timeout: 1500 })
  })
}
