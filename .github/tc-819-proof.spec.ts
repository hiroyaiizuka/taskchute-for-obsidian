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

test("Antigravity receives only this Bot's instructions and memory", async ({ obsidian: { page }, home }) => {
  const claude = writeFakeAgent(home!)
  const agy = writeFakeAgent(home!, { host: "antigravity", models: ["gemini-4-carbon"] })
  await enableAiTasks(page, claude.cli)
  await page.evaluate(([id, cli]) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    Object.assign(plugin.settings, { aiTaskEnabledHosts: ["claude", "antigravity"], aiTaskAntigravityPath: cli })
  }, [PLUGIN_ID, agy.cli])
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

test("Bot terminals stay with their owners and close independently of the sidebar", async ({ obsidian: { page }, home }) => {
  writeFileSync(home + "/.bash_profile", "PS1='Sample $ '\n")
  const agent = writeFakeAgent(home!)
  await enableAiTasks(page, agent.cli)
  await makeBot(page)
  await addSecondBot(page)
  await page.setViewportSize({ width: 1920, height: 900 })
  const middle = botView(page).locator(".ai-chat")
  const terminal = middle.locator(".ai-chat__tab", { hasText: "Terminal" })
  const right = page.locator(".mod-right-split .ai-chat")
  const all = right.locator(".ai-chat__open-tab")
  const start = async (chat: Locator, number: number) => {
    await choose(chat, "New terminal")
    const shell = chat.locator(".ai-chat__terminal:not(.is-hidden)")
    await expect(shell.locator(".xterm-rows")).toContainText("Sample $", { timeout: 20000 })
    await shell.locator(".xterm-screen").click()
    await page.keyboard.type("echo sample_$((100+" + number + "))\n")
    await expect(shell.locator(".xterm-rows")).toContainText("sample_" + (100 + number))
    const id = chat === middle ? await terminal.getAttribute("data-chat")
      : await right.locator(".ai-chat__open-tab.is-active").getAttribute("data-tab")
    expect(id).toBeTruthy()
    return id
  }
  await expect(terminal).toHaveCount(0)
  const first = await start(middle, 1)
  await selectBot(page, "Newsletter")
  await expect(terminal).toHaveCount(0)
  const second = await start(middle, 2)
  await page.evaluate(async () => {
    const ws = window.app.workspace as unknown as { getRightLeaf(split: boolean): { setViewState(state: object): Promise<void> }; revealLeaf(leaf: object): Promise<void> }
    const leaf = ws.getRightLeaf(false)
    await leaf.setViewState({ type: "taskchute-ai-chat", active: true })
    await ws.revealLeaf(leaf)
  })
  await expect(all).toHaveCount(2)
  const side = await start(right, 3)
  expect(new Set([first, second, side]).size).toBe(3)
  const ids = () => all.evaluateAll(nodes => nodes.map(node => node.getAttribute("data-tab")).sort())
  await expect.poll(ids).toEqual([first, second, side].sort())
  await expect(terminal).toHaveCount(1)
  expect(await terminal.getAttribute("data-chat")).toBe(second)
  await selectBot(page, "Course site")
  await expect(terminal).toHaveCount(1)
  expect(await terminal.getAttribute("data-chat")).toBe(first)
  await terminal.getByRole("tab").click()
  await expect(middle.locator(".xterm-rows")).toContainText("sample_101")
  await terminal.hover()
  await terminal.locator(".ai-chat__tab-close").click()
  await expect(terminal).toHaveCount(0)
  await expect.poll(ids).toEqual([second, side].sort())
  await expect(right.locator(".ai-chat__terminal:not(.is-hidden) .xterm-rows")).toContainText("sample_103")
  await selectBot(page, "Newsletter")
  await terminal.getByRole("tab").click()
  await expect(middle.locator(".xterm-rows")).toContainText("sample_102")
  expect(agent.starts()).toHaveLength(0)
  log("shells", { distinct: new Set([first, second, side]).size, surviving: (await ids()).length, ai: agent.starts().length })
})

test("one project screen stays in the middle when Talk opens on the right", async ({ obsidian: { page }, home }) => {
  await enableAiTasks(page, writeFakeAgent(home!).cli)
  await makeBot(page)
  await page.setViewportSize({ width: 1920, height: 900 })
  const view = botView(page)
  await view.locator("[data-project] .bot-view__open", { hasText: "Course site" }).click()
  const title = view.locator(".project-screen__title")
  await expect(title).toHaveText(["📁 Course site"])
  await view.locator(".project-screen__talk").click()
  const right = page.locator(".mod-right-split .ai-chat")
  await expect(right.locator(".ai-chat__input")).toBeVisible()
  await expect(right.locator(".ai-chat__open-tab")).toHaveCount(1)
  await expect(title).toHaveCount(1)
  await expect(view.locator(".ai-chat")).toHaveCount(0)
  log("project", { titles: await title.count(), rightTabs: await right.locator(".ai-chat__open-tab").count() })
})
