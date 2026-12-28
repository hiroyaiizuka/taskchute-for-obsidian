import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { appendFileSync, writeFileSync } from "node:fs"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks } from "../../helpers/aiTask"
import { botView, makeBot } from "../../helpers/bots"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"

const before = process.env.EDITION === "before"
const prefix = "evidence/" + process.env.EDITION + "-"
const log = (step: string, values: object) =>
  appendFileSync(prefix + "observations.jsonl", JSON.stringify({ step, ...values }) + "\n")
const menu = (page: Page, name: string) => page.locator(".menu .menu-item", { hasText: name })
const selectBot = (page: Page, name: string) =>
  botView(page).locator("[data-bot] .bot-view__open", { hasText: name }).click()

async function addSecondBot(page: Page) {
  await page.evaluate(async id => {
    const { store } = (window.app.plugins.plugins[id] as {
      bots: { store: { create(name: string, projects: string): Promise<void>
        writeNote(path: string, text: string): Promise<void> } }
    }).bots
    await store.create("Newsletter", "all")
    for (const [name, code] of [["Course site", "Course"], ["Newsletter", "Letter"]]) {
      const path = "TaskChute/AI/Bots/" + name
      await store.writeNote(path + "/AGENTS.md", code + " instruction")
      await store.writeNote(path + "/MEMORY.md", code + " memory")
    }
  }, PLUGIN_ID)
  await selectBot(page, "Course site")
}

async function choose(chat: Locator, label: string) {
  await chat.getByRole("button", { name: "New chat or terminal" }).click()
  await menu(chat.page(), label).click()
}

const x = (...args: string[]) => execFileSync("xdotool", args, { encoding: "utf8" }).trim()

async function firstPlus(page: Page, chat: Locator) {
  const win = x("search", "--onlyvisible", "--class", "obsidian").split("\n").at(-1)!
  expect(win).toMatch(/^\d+$/)
  x("windowmove", win, "0", "0", "windowsize", win, "1440", "900", "windowfocus", win)
  x("mousemove", "380", "370")
  await page.waitForTimeout(700)
  const origin = await page.evaluate(() => [window.screenX, window.screenY + window.outerHeight - window.innerHeight])
  const click = async (button: Locator) => {
    await expect(button).toBeVisible()
    const r = (await button.boundingBox())!
    const [sx, sy] = x("getmouselocation", "--shell").split("\n").slice(0, 2).map(line => Number(line.split("=")[1]))
    const dx = origin[0] + r.x + r.width / 2 - sx
    const dy = origin[1] + r.y + r.height / 2 - sy
    for (let i = 1; i <= 16; i++) {
      x("mousemove", String(Math.round(sx + dx * i / 16)), String(Math.round(sy + dy * i / 16)))
      await page.waitForTimeout(25)
    }
    await page.waitForTimeout(280)
    x("mousedown", "1")
    await page.waitForTimeout(150)
    x("mouseup", "1")
  }
  await page.screenshot({ path: prefix + "start.png" })
  const video = before ? null : spawn("ffmpeg", ["-loglevel", "error", "-f", "x11grab", "-draw_mouse", "1",
    "-framerate", "20", "-video_size", "1440x900", "-i", process.env.DISPLAY + "+0,0",
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "12", "-pix_fmt", "yuv420p", "tmp/plus.mp4"],
    { stdio: ["pipe", "ignore", "inherit"] })
  const closed = video && once(video, "close")
  try {
    await page.waitForTimeout(1400)
    await click(chat.locator('[data-focus="new"]'))
    if (before) {
      await expect(chat.locator(".ai-chat__tab")).toHaveCount(2)
      await expect(page.locator(".menu:visible")).toHaveCount(0)
    } else {
      await expect(menu(page, "New terminal")).toBeVisible()
      await expect(menu(page, "Claude")).toBeVisible()
      await page.waitForTimeout(600)
    }
    await page.screenshot({ path: prefix + "plus.png" })
    if (!before) await click(menu(page, "Claude"))
    await expect(chat.locator(".ai-chat__tab")).toHaveText(["Prepare the course", "New chat"])
    await page.waitForTimeout(1450)
    await page.screenshot({ path: prefix + "result.png" })
  } finally {
    if (video && closed) {
      video.stdin.end("q")
      expect((await closed)[0]).toBe(0)
    }
  }
}

test("compare the Bot plus and count empty chats, starts and sends", async ({ obsidian: { page }, home }) => {
  const agent = writeFakeAgent(home!, { turns: [[reply("The outline is ready.")]] })
  await enableAiTasks(page, agent.cli)
  await makeBot(page)
  await page.evaluate(() => (window.app.workspace as unknown as { leftSplit: { collapse(): void } }).leftSplit.collapse())
  const view = botView(page)
  const chat = view.locator(".ai-chat")
  const tabs = chat.locator(".ai-chat__tab")
  const input = chat.locator(".ai-chat__input")
  await chat.getByRole("button", { name: "Talk to the bot" }).click()
  await input.fill("Prepare the course")
  await input.press("Enter")
  await expect(chat.locator(".ai-chat__reply")).toHaveText("The outline is ready.")
  await expect(tabs).toHaveText(["Prepare the course"])
  const clock = chat.getByRole("button", { name: "Past chats" })
  const left = view.locator("[data-bot].is-shown + .bot-view__past")
  const combined = chat.getByRole("button", { name: "New chat or terminal" })
  log("controls", { clock: await clock.count(), left: await left.count(), combined: await combined.count() })
  await expect(clock).toHaveCount(before ? 1 : 0)
  await expect(left).toHaveCount(before ? 0 : 1)
  await expect(combined).toHaveCount(before ? 0 : 1)
  const starts = agent.starts().length
  const sends = agent.messages().length
  const count = async (step: string) => {
    const values = { tabs: await tabs.count(), starts: agent.starts().length - starts, sends: agent.messages().length - sends }
    log(step, values)
    return values
  }
  await firstPlus(page, chat)
  if (before) {
    await expect.poll(() => agent.starts().length).toBe(starts + 1)
    expect(await count("single plus")).toEqual({ tabs: 2, starts: 1, sends: 0 })
    return
  }
  await page.setViewportSize({ width: 1920, height: 900 })
  for (let i = 1; i <= 5; i++) {
    if (i > 1) await choose(chat, "Claude")
    await expect(tabs).toHaveCount(i + 1)
    expect(await count("choice " + i)).toEqual({ tabs: i + 1, starts: 0, sends: 0 })
  }
  expect(new Set(await tabs.evaluateAll(nodes => nodes.map(el => el.getAttribute("data-chat")))).size).toBe(6)
  const open = (index: number) => tabs.nth(index).getByRole("tab").click()
  await open(2)
  await input.fill("Review the outline")
  await expect.poll(() => agent.starts().length).toBe(starts + 1)
  await expect.poll(() => agent.received().filter(m => m.method === "session/new").length).toBe(2)
  expect(await count("typed")).toEqual({ tabs: 6, starts: 1, sends: 0 })
  await open(4)
  await expect(input).toHaveValue("")
  await open(2)
  await expect(input).toHaveValue("Review the outline")
  await input.press("Enter")
  await expect(chat.locator(".ai-chat__reply")).toHaveText("The outline is ready.")
  await expect(tabs.nth(2)).toHaveText("Review the outline")
  expect(await count("sent")).toEqual({ tabs: 6, starts: 1, sends: 1 })
  await open(4)
  await input.fill("Private draft")
  await open(2)
  await expect(input).toHaveValue("")
  await expect(chat.locator('[data-kind="user"]')).toHaveText("Review the outline")
  await open(4)
  await expect(input).toHaveValue("Private draft")
  await expect(chat.locator('[data-kind="user"]')).toHaveCount(0)
  expect(agent.messages()).toHaveLength(sends + 1)
  await count("separate drafts")
})

async function enableBoth(page: Page, home: string, startsWith?: string) {
  const claude = writeFakeAgent(home)
  const agy = writeFakeAgent(home, { host: "antigravity", models: ["gemini-4-carbon"], startsWith })
  await enableAiTasks(page, claude.cli)
  await page.evaluate(([id, cli]) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    Object.assign(plugin.settings, { aiTaskEnabledHosts: ["claude", "antigravity"], aiTaskAntigravityPath: cli })
  }, [PLUGIN_ID, agy.cli])
  return { claude, agy }
}

test("Antigravity receives only this Bot's instructions and memory", async ({ obsidian: { page }, home }) => {
  const { claude, agy } = await enableBoth(page, home!)
  await makeBot(page)
  await addSecondBot(page)
  const chat = botView(page).locator(".ai-chat")
  for (const [name, own, other] of [["Course site", "Course", "Letter"], ["Newsletter", "Letter", "Course"]]) {
    await selectBot(page, name)
    const n = agy.starts().length
    await choose(chat, "Antigravity")
    const input = chat.locator(".ai-chat__input")
    await expect(input).toHaveValue("")
    expect(agy.starts()).toHaveLength(n)
    await input.fill("Plan for " + name)
    await input.press("Enter")
    await expect(chat.locator(".ai-chat__reply")).toHaveText("Done.")
    const prompts = agy.received().filter(m => m.method === "session/prompt")
    expect(prompts).toHaveLength(n + 1)
    const prompt = JSON.stringify(prompts[n].params)
    const result = { instructions: prompt.includes(own + " instruction"), memory: prompt.includes(own + " memory"),
      foreign: prompt.includes(other + " instruction") || prompt.includes(other + " memory"), text: prompt.includes("Plan for " + name) }
    log(name, result)
    expect(result).toEqual({ instructions: true, memory: true, foreign: false, text: true })
  }
  expect(claude.starts()).toHaveLength(0)
})

test("switch only one Bot draft beside two live siblings and a local blank", async ({ obsidian: { page }, home }) => {
  const { agy, claude } = await enableBoth(page, home!)
  await makeBot(page)
  await page.setViewportSize({ width: 1920, height: 900 })
  const chat = botView(page).locator(".ai-chat")
  const tabs = chat.locator(".ai-chat__tab")
  const ids = () => tabs.evaluateAll(nodes => nodes.map(node => node.getAttribute("data-chat")))
  const input = chat.locator(".ai-chat__input")
  const live = () => page.evaluate(id => {
    const plugin = window.app.plugins.plugins[id] as {
      aiTaskManager: { getRuns(): { id: string; host: string; status: string }[] }
    }
    return plugin.aiTaskManager.getRuns().filter(r => r.status === "running").map(r => r.id).sort()
  }, PLUGIN_ID)
  for (const [index, text] of ["", "Neighbor draft", "Switch this draft"].entries()) {
    await choose(chat, index === 2 ? "Claude" : "Antigravity")
    await input.fill(text || "Erase me")
    await expect.poll(live).toHaveLength(index + 1)
    await expect.poll(async () => (await ids())[index]).not.toMatch(/^new:/)
    if (!text) await input.fill("")
  }
  await choose(chat, "Claude")
  await expect(tabs).toHaveCount(4)
  const [empty, neighbor, source, blank] = await ids()
  const open = (index: number) => tabs.nth(index).getByRole("tab").click()
  await open(2)
  await expect(input).toHaveValue("Switch this draft")
  const trigger = chat.locator(".ai-chat-model-picker__trigger")
  await trigger.click()
  const picker = page.getByRole("dialog", { name: "Choose AI model" })
  await picker.getByRole("button", { name: "Antigravity" }).click()
  await picker.getByRole("button", { name: "Apply" }).click()
  await expect(trigger).toContainText("Antigravity")
  await expect(input).toHaveValue("Switch this draft")
  await expect(tabs).toHaveCount(4)
  const target = (await ids())[2]
  expect(target).not.toBe(source)
  expect(new Set(await ids()).size).toBe(4)
  expect(await ids()).toEqual([empty, neighbor, target, blank])
  await expect.poll(live).toEqual([empty, neighbor, target].sort())
  for (const [index, text] of ["", "Neighbor draft", "Switch this draft", ""].entries()) {
    await open(index)
    await expect(input).toHaveValue(text)
  }
  expect(await live()).toEqual([empty, neighbor, target].sort())
  expect([...agy.messages(), ...claude.messages()]).toEqual([])
  log("AI change", { tabs: await tabs.count(), live: (await live()).length, sends: 0, siblingsRetained: true })
})

async function observeExit(page: Page) {
  await page.evaluate(async () => {
    const ws = window.app.workspace as unknown as {
      saveLayout(): Promise<void>
      getLeavesOfType(type: string): { view: { chat?: { onClose(): Promise<void> } } }[]
    }
    await ws.saveLayout()
    const events: string[] = []
    const record = (name: string) => {
      events.push(name)
      localStorage.setItem("tc819-proof-events", JSON.stringify(events))
    }
    const chat = ws.getLeavesOfType("taskchute-bot")[0]?.view.chat
    if (!chat) throw new Error("Missing Bot chat before reload")
    const close = chat.onClose.bind(chat)
    chat.onClose = () => {
      record("chat.onClose")
      return close()
    }
    record("observing")
    for (const event of ["beforeunload", "pagehide", "unload"]) {
      window.addEventListener(event, () => record(event))
    }
  })
  await page.waitForTimeout(1000)
}

async function ready(page: Page, cli: string, path: string) {
  await page.waitForFunction(() => window.app?.workspace?.layoutReady === true)
  await page.setViewportSize({ width: 1920, height: 900 })
  await enableAiTasks(page, cli)
  log(path, { events: await page.evaluate(() => JSON.parse(localStorage.getItem("tc819-proof-events") ?? "null")) })
  await expect(botView(page).locator(".ai-chat__tab.is-active")).toBeVisible()
}

const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

for (const path of ["send", "slow initialization", "disable destination"]) {
  test("switch interrupted Claude draft to Antigravity: " + path, async ({ obsidian: { page }, home }) => {
    const gate = path === "slow initialization" ? home + "/release" : undefined
    const { claude, agy } = await enableBoth(page, home!, gate)
    await makeBot(page)
    await addSecondBot(page)
    await page.setViewportSize({ width: 1920, height: 900 })
    const chat = botView(page).locator(".ai-chat")
    const tabs = chat.locator(".ai-chat__tab")
    const active = chat.locator(".ai-chat__tab.is-active")
    const input = chat.locator(".ai-chat__input")
    const images = chat.locator(".ai-chat__attachment.is-image img")
    const trigger = chat.locator(".ai-chat-model-picker__trigger")
    const counts = () => ({ old: claude.messages().length, selected: agy.messages().length })
    let text = "Review the exercise"
    await choose(chat, "Claude")
    await input.fill(text)
    await expect.poll(() => claude.received().filter(m => m.method === "session/new")).toHaveLength(1)
    await expect(active).not.toHaveAttribute("data-chat", /^new:/)
    const source = (await active.getAttribute("data-chat"))!
    await choose(chat, "Claude")
    const sibling = (await active.getAttribute("data-chat"))!
    await tabs.first().getByRole("tab").click()
    await expect(input).toHaveValue(text)
    await observeExit(page)
    await page.reload()
    await ready(page, claude.cli, path)
    const status = () => page.evaluate(([id, run]) => {
      const plugin = window.app.plugins.plugins[id] as { aiTaskManager: { getRun(key: string): { status: string } | undefined } }
      return plugin.aiTaskManager.getRun(run)?.status
    }, [PLUGIN_ID, source])
    await expect.poll(status).toBe("interrupted")
    await expect(active).toHaveAttribute("data-chat", source)
    const restored = await input.inputValue()
    log(path + " after reload", { status: await status(), sameTab: true, restored: restored === text,
      empty: restored === "", ...counts() })
    // A fresh renderer may have no draft. Measure that separately before typing again.
    if (!restored) await input.fill(text)
    await expect(input).toHaveValue(text)
    await chat.locator(".ai-chat__file-input").setInputFiles({
      name: "plan.png", mimeType: "image/png", buffer: Buffer.from(pixel, "base64"),
    })
    await expect(images).toHaveAttribute("alt", "plan.png")
    await trigger.click()
    const picker = page.getByRole("dialog", { name: "Choose AI model" })
    await picker.getByRole("button", { name: "Antigravity" }).click()
    await picker.getByRole("button", { name: "Apply" }).click()
    await expect(trigger).toContainText("Antigravity")
    await expect(tabs).toHaveCount(2)
    await expect(tabs.last()).toHaveAttribute("data-chat", sibling)
    await expect(input).toHaveValue(text)
    await expect(images).toHaveAttribute("alt", "plan.png")
    if (gate) {
      await input.press("End")
      await input.pressSequentially(" more")
      text += " more"
      await expect.poll(() => agy.starts().length).toBe(1)
    }
    if (path === "disable destination") {
      await page.evaluate(id => {
        const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
        plugin.settings.aiTaskEnabledHosts = ["claude"]
      }, PLUGIN_ID)
    }
    log(path + " before Enter", { ...counts(), starts: agy.starts().length, attachment: await images.count() })
    expect(counts()).toEqual({ old: 0, selected: 0 })
    await input.press("Enter")
    if (gate) {
      await page.waitForTimeout(350)
      log(path + " held", counts())
      expect(counts()).toEqual({ old: 0, selected: 0 })
      writeFileSync(gate, "ready")
    }
    if (path === "disable destination") {
      await page.waitForTimeout(1000)
      await expect(input).toHaveValue(text)
      await expect(images).toHaveAttribute("alt", "plan.png")
      expect(counts()).toEqual({ old: 0, selected: 0 })
      expect(agy.starts()).toHaveLength(0)
      log(path + " retained", { ...counts(), draft: true, attachment: true })
    } else {
      await expect(chat.locator(".ai-chat__reply")).toHaveText("Done.")
      const prompt = agy.received().find(m => m.method === "session/prompt")?.params.prompt as
        { type: string; text?: string; data?: string }[]
      const payload = agy.messages()[0]
      const result = { ...counts(), body: prompt.filter(b => b.type === "text" && b.text === text).length,
        image: prompt.filter(b => b.type === "image" && b.data === pixel).length,
        instructions: payload.includes("Course instruction"), memory: payload.includes("Course memory"),
        foreign: payload.includes("Letter instruction") || payload.includes("Letter memory") }
      log(path + " after Enter", result)
      expect(result).toEqual({ old: 0, selected: 1, body: 1, image: 1, instructions: true, memory: true, foreign: false })
      expect(agy.starts()).toHaveLength(1)
    }
    expect(claude.starts()).toHaveLength(1)
    await tabs.last().getByRole("tab").click()
    await expect(active).toHaveAttribute("data-chat", sibling)
    await expect(input).toHaveValue("")
    await expect(images).toHaveCount(0)
    await expect(chat.locator('[data-kind="user"]')).toHaveCount(0)
    log(path + " sibling", { empty: true, ...counts() })
  })
}

for (const path of ["switch sibling", "close sibling", "start sibling", "Bot and project then restart"]) {
  test("empty choice across reload: " + path, async ({ obsidian, home }) => {
    test.setTimeout(90_000)
    const agent = writeFakeAgent(home!)
    let { page } = obsidian
    await enableAiTasks(page, agent.cli)
    await makeBot(page)
    await addSecondBot(page)
    await page.setViewportSize({ width: 1920, height: 900 })
    const chat = () => botView(page).locator(".ai-chat")
    const active = () => chat().locator(".ai-chat__tab.is-active")
    const trigger = () => chat().locator(".ai-chat-model-picker__trigger")
    const input = () => chat().locator(".ai-chat__input")
    const open = (id: string) => chat().locator('.ai-chat__tab[data-chat="' + id + '"]').getByRole("tab").click()
    const requests = () => ({ starts: agent.starts().length, sends: agent.messages().length,
      model: agent.chosen("model"), effort: agent.chosen("effort") })
    const idle = { starts: 0, sends: 0, model: [], effort: [] }
    await choose(chat(), "Claude")
    const chosen = (await active().getAttribute("data-chat"))!
    const initial = (await trigger().getAttribute("aria-label"))!
    await trigger().click()
    const picker = page.getByRole("dialog", { name: "Choose AI model" })
    await picker.locator('[data-effort="low"]').click()
    await picker.locator('[data-model-id="sonnet"]').click()
    await expect(trigger()).toHaveAttribute("aria-label", /Sonnet.*Low/i)
    const label = (await trigger().getAttribute("aria-label"))!
    log(path + " clicked", { initial, label, ...requests() })
    expect(requests()).toEqual(idle)
    const restart = path.endsWith("restart")
    if (restart) await selectBot(page, "Newsletter")
    await choose(chat(), "Claude")
    await expect(trigger()).toHaveAttribute("aria-label", initial)
    expect(requests()).toEqual(idle)
    const sibling = (await active().getAttribute("data-chat"))!
    if (restart) {
      await selectBot(page, "Course site")
      await expect(trigger()).toHaveAttribute("aria-label", label)
      await botView(page).locator("[data-project] .bot-view__open", { hasText: "Course site" }).click()
      await expect(botView(page).locator(".project-screen__title")).toHaveCount(1)
      await selectBot(page, "Course site")
    } else if (path === "close sibling") {
      await active().hover()
      await active().getByRole("button", { name: "Close" }).click()
      await expect(chat().locator(".ai-chat__tab")).toHaveCount(1)
    } else {
      if (path === "start sibling") {
        await input().fill("Sibling exercise")
        await expect.poll(() => agent.received().filter(m => m.method === "session/new")).toHaveLength(1)
        await expect(active()).not.toHaveAttribute("data-chat", /^new:/)
      }
      await open(chosen)
    }
    await expect(active()).toHaveAttribute("data-chat", chosen)
    await expect(trigger()).toHaveAttribute("aria-label", label)
    await observeExit(page)
    const prior = requests()
    expect(prior.starts).toBe(path === "start sibling" ? 1 : 0)
    expect(prior.sends).toBe(0)
    if (restart) {
      await obsidian.reopen()
      page = obsidian.page
    } else {
      await page.reload()
    }
    await ready(page, agent.cli, path)
    log(path + " restored", { sameTab: await active().getAttribute("data-chat") === chosen,
      display: await trigger().getAttribute("aria-label"), ...requests() })
    await expect(active()).toHaveAttribute("data-chat", chosen)
    await expect(trigger()).toHaveAttribute("aria-label", label)
    await expect(input()).toHaveValue("")
    expect(requests()).toEqual(prior)
    if (path === "switch sibling") {
      await open(sibling)
      await expect(trigger()).toHaveAttribute("aria-label", initial)
      await open(chosen)
      await expect(trigger()).toHaveAttribute("aria-label", label)
    }
    await input().fill("Prepare one exercise")
    await expect.poll(() => agent.chosen("effort").length).toBeGreaterThan(prior.effort.length)
    const configured = { starts: prior.starts + 1, sends: 0, model: [...prior.model, "sonnet"], effort: [...prior.effort, "low"] }
    log(path + " first input", requests())
    expect(requests()).toEqual(configured)
    await input().press("Enter")
    await expect(chat().locator(".ai-chat__reply")).toHaveText("Done.")
    expect(requests()).toEqual({ ...configured, sends: 1 })
    expect(agent.messages()[0]).toContain("Prepare one exercise")
    expect(agent.messages()[0]).not.toContain("Sibling exercise")
    log(path + " sent", requests())
  })
}
