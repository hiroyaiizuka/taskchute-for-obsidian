import fs from "node:fs"
import path from "node:path"
import type { Locator } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID } from "../../helpers/aiTask"
import { botView, createBot } from "../../helpers/bots"
import { reply, writeFakeAgent, type FakeAgent } from "../../helpers/fakeAgent"
import { bot, box, button, center, click, delivered, kept, middle, observe, restart, right, row, say, start, stopRun } from "../../helpers/tc281"

test.use({ isolatedHome: true })
test.setTimeout(180_000)

const first = "TC281 original question"
const selected = "TC281 selected question"
const held = "TC281 leave this for later"
const draft = "TC281 draft on one line"
const image = "TC281 picture question"
const answer = "Received this one."
const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
const before = { [first]: 1, [selected]: 0, [held]: 0 }
const after = { ...before, [selected]: 1 }

async function sendOne(chat: Locator, agent: FakeAgent): Promise<void> {
  await kept(chat, selected)
  await expect(box(chat)).toHaveValue("")
  await click(button(row(chat, selected), "Send now"))
  await delivered(agent, selected)
  await expect(chat.locator(".ai-chat__reply:visible").last()).toHaveText(answer, { timeout: 20_000 })
  await expect(row(chat, selected)).toHaveCount(0)
  await expect(box(chat)).toHaveValue("")
}

async function beginResume(chat: Locator, agent: FakeAgent, home: string): Promise<void> {
  await say(chat, first)
  await stopRun(chat.page(), await delivered(agent, first))
  await kept(chat, first, "Delivery unconfirmed")
  const prior = agent.starts().length
  // The new process reads the gate before it records "started". Only the
  // process after that one will receive the unblocked configuration.
  writeFakeAgent(home, { startsWith: path.join(home, "unopened-gate") })
  await say(chat, selected)
  await expect.poll(() => agent.starts().length, { timeout: 20_000 }).toBeGreaterThan(prior)
  await expect(chat.locator('.ai-chat__send[aria-label="Stop"]:visible')).toBeEnabled()
  writeFakeAgent(home, { turns: [[reply(answer)]] })
}

for (const exit of ["reload", "window", "kill"] as const) {
  test("TC281 a two waiting messages after task Stop and " + exit, async ({ obsidian, home }) => {
    const op = "a-" + exit
    const agent = await start(obsidian.page, home!, { turns: [[reply("Working."), "until-stopped"], [reply(answer)]] })
    const chat = middle(obsidian.page)
    await say(chat, first)
    const session = await delivered(agent, first)
    await expect(chat.locator(".ai-chat__reply:visible")).toHaveText("Working.")
    await say(chat, selected)
    await say(chat, held)
    await expect(row(chat, selected)).toBeVisible()
    await expect(row(chat, held)).toBeVisible()
    await observe(op, "queued", chat, agent, before)
    await stopRun(obsidian.page, session)
    await observe(op, "stopped", chat, agent, before)
    const back = await center(await restart(obsidian, agent, exit))
    await observe(op, "restored", back, agent, before)
    await kept(back, held)
    await kept(back, selected)
    await observe(op, "waiting", back, agent, before)
    await sendOne(back, agent)
    await kept(back, held)
    await observe(op, "end", back, agent, after)
  })

  test("TC281 c pending resume survives " + exit, async ({ obsidian, home }) => {
    const op = "c-" + exit
    const agent = await start(obsidian.page, home!, { turns: [["until-stopped"]] })
    const chat = middle(obsidian.page)
    await beginResume(chat, agent, home!)
    await observe(op, "preparing", chat, agent, before)
    const back = await center(await restart(obsidian, agent, exit))
    await kept(back, selected)
    await observe(op, "restored", back, agent, before)
    await sendOne(back, agent)
    await observe(op, "end", back, agent, after)
  })

  test("TC281 e picture in a Bot chat on the right after crash and " + exit, async ({ obsidian, home }) => {
    const op = "e-" + exit
    const page = obsidian.page
    const agent = await start(page, home!, { turns: [[reply("Ready.")], [{ crash: "TC281 forced agent exit" }], [reply("Continued.")]] })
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
    const back = await right(await restart(obsidian, agent, exit))
    const resume = button(back.locator(".ai-chat__card.is-interrupted:visible"), "Continue")
    await expect(resume).toBeVisible()
    await observe(op, "restored", back, agent, counts)
    await click(resume)
    await expect(back.locator(".ai-chat__reply:visible").last()).toHaveText("Continued.", { timeout: 20_000 })
    await observe(op, "continued", back, agent, counts)
    await expect(box(back)).toHaveValue("")
    await kept(back, image, "Delivery unconfirmed")
    await expect(row(back, image)).toContainText("Images were not saved. Attach them again before sending.")
    await expect(button(row(back, image), "Resend")).toHaveCount(0)
    await observe(op, "end", back, agent, counts)
  })
}

test("TC281 b stop a pending resume with the visible composer button", async ({ obsidian, home }) => {
  const agent = await start(obsidian.page, home!, { turns: [["until-stopped"]] })
  const chat = middle(obsidian.page)
  await beginResume(chat, agent, home!)
  await observe("b", "preparing", chat, agent, before)
  await click(chat.locator('.ai-chat__send[aria-label="Stop"]:visible'))
  await kept(chat, selected)
  await observe("b", "stopped", chat, agent, before)
  await sendOne(chat, agent)
  await observe("b", "end", chat, agent, after)
})

test("TC281 d Stop and close keeps the draft separate from the waiting row", async ({ obsidian, home }) => {
  const page = obsidian.page
  const agent = await start(page, home!, { turns: [[reply("Ready.")], ["until-stopped"]] })
  const chat = middle(page)
  await say(chat, first)
  await expect(chat.locator(".ai-chat__reply")).toHaveText("Ready.", { timeout: 20_000 })
  await say(chat, selected)
  await delivered(agent, selected)
  await say(chat, held)
  await expect(row(chat, held)).toBeVisible()
  await box(chat).fill(draft)
  const counts = { ...after, [draft]: 0 }
  await observe("d", "queued", chat, agent, counts)
  const tab = chat.locator(".ai-chat__tab.is-active:visible")
  await tab.hover()
  await click(button(tab, "Close"))
  await click(button(page.locator(".modal:visible"), "Stop and close"))
  await expect(tab).toHaveText("New chat")
  await click(button(chat, "Past chats"))
  await click(page.locator(".suggestion-item:visible", { hasText: first }))
  await kept(chat, held)
  await expect(row(chat, draft)).toHaveCount(0)
  await expect(box(chat)).toHaveValue(draft)
  await observe("d", "end", chat, agent, counts)
})

test("TC281 f waiting messages belong to neither another Bot nor one recreated with the same name", async ({ obsidian, home }) => {
  const page = obsidian.page
  const agent = await start(page, home!, { turns: [[reply("Working."), "until-stopped"]] })
  const chat = middle(page)
  await say(chat, first)
  const session = await delivered(agent, first)
  await say(chat, held)
  await expect(row(chat, held)).toBeVisible()
  await stopRun(page, session)
  await kept(chat, held)
  await observe("f", "original", chat, agent, before)
  const original = bot(page, "Course site")
  const id = await original.getAttribute("data-bot")
  expect(id).toBeTruthy()
  writeFakeAgent(home!, { turns: [[reply("Welcome.")]] })
  const add = async (project: string, name: string) => {
    await click(botView(page).locator(".bot-view__heading").first().locator("button:visible"))
    await createBot(page, project)
    await expect(bot(page, name)).toHaveClass(/is-shown/)
    await expect(chat.locator(".ai-chat__reply:visible").last()).toHaveText("Welcome.", { timeout: 20_000 })
    await expect(chat).not.toContainText(held)
    await expect(chat).not.toContainText(first)
    await expect(box(chat)).toHaveValue("")
  }
  await add("All projects", "Bot 1")
  await observe("f", "other", chat, agent, before)
  await click(original.locator(".bot-view__open"))
  await kept(chat, held)
  await original.hover()
  await click(original.locator(".bot-view__more"))
  await click(page.locator(".menu-item:visible", { hasText: /^Delete$/ }))
  await click(button(page.locator(".modal:visible"), "Delete"))
  await expect(original).toHaveCount(0)
  await add("Course site", "Course site")
  await expect(original).not.toHaveAttribute("data-bot", id!)
  await observe("f", "end", chat, agent, before)
})

test("TC281 g the first question after reopening an empty Bot chat", async ({ obsidian, home }) => {
  const agent = await start(obsidian.page, home!, { turns: [[reply(answer)]] })
  await obsidian.page.waitForFunction(id => {
    const { aiTaskManager } = window.app.plugins.plugins[id] as {
      aiTaskManager: { getRuns(): { sessionId?: string; origin?: { bot?: string } }[] }
    }
    return aiTaskManager.getRuns().some(run => run.origin?.bot && run.sessionId)
  }, PLUGIN_ID)
  expect(agent.messages()).toEqual([])
  await expect(box(middle(obsidian.page))).toHaveValue("")
  const chat = await center(await restart(obsidian, agent, "window"))
  await expect(box(chat)).toHaveValue("")
  await obsidian.page.screenshot({ path: path.join(process.env.TC281_EVIDENCE!, "shots", "g-reopened.png") })
  await say(chat, first)
  await delivered(agent, first)
  await expect(chat.locator(".ai-chat__reply:visible")).toHaveText(answer, { timeout: 20_000 })
  await observe("g", "end", chat, agent, before)
})

test("TC281 h startup failure leaves a retryable row through a window close", async ({ obsidian, home }) => {
  const page = obsidian.page
  const agent = await start(page, home!, { turns: [["until-stopped"]] })
  const chat = middle(page)
  await say(chat, first)
  await stopRun(page, await delivered(agent, first))
  await kept(chat, first, "Delivery unconfirmed")
  const file = path.join(home!, ".local", "bin", "claude-agent-acp.js")
  const source = fs.readFileSync(file, "utf8")
  const load = 'if (method === "session/new" || method === "session/load")'
  expect(source).toContain(load)
  fs.writeFileSync(file, source.replace(load, 'if (method === "session/load") process.exit(1)\n    ' + load))
  await say(chat, selected)
  await expect.poll(() => agent.received().filter(e => e.method === "session/load").length).toBe(1)
  await kept(chat, selected)
  await expect(button(row(chat, selected), "Send now")).toBeEnabled()
  await observe("h", "failed", chat, agent, before)
  writeFakeAgent(home!, { turns: [[reply(answer)]] })
  const back = await center(await restart(obsidian, agent, "window"))
  await kept(back, selected)
  await observe("h", "restored", back, agent, before)
  await sendOne(back, agent)
  await observe("h", "end", back, agent, after)
})

for (const source of ["middle", "right"]) {
  test("TC281 i shared queue from " + source, async ({ obsidian, home }) => {
    const op = "i-" + source
    const agent = await start(obsidian.page, home!, { turns: [["until-stopped"], [reply(answer)]] })
    const chat = middle(obsidian.page)
    await say(chat, first)
    const session = await delivered(agent, first)
    await say(chat, selected)
    await say(chat, held)
    await expect(row(chat, selected)).toBeVisible()
    await expect(row(chat, held)).toBeVisible()

    const page = await restart(obsidian, agent, "window")
    const board = await center(page)
    const sidebar = await right(page)
    const [sender, other] = source === "middle" ? [board, sidebar] : [sidebar, board]
    for (const pane of [sender, other]) {
      await kept(pane, selected)
      await kept(pane, held)
    }
    await observe(op, "both", other, agent, before)
    await click(button(row(sender, selected), "Send now"))
    await expect(row(other, selected)).toHaveCount(0)
    expect(await delivered(agent, selected)).toBe(session)
    for (const pane of [sender, other]) {
      await expect(pane.locator(".ai-chat__reply:visible").last()).toHaveText(answer, { timeout: 20_000 })
      await expect(row(pane, selected)).toHaveCount(0)
      await kept(pane, held)
      await expect(box(pane)).toHaveValue("")
    }
    await observe(op, "end", other, agent, after)
  })
}
