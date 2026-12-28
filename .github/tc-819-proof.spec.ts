import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { appendFileSync, copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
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

async function enableBoth(page: Page, home: string) {
  const claude = writeFakeAgent(home)
  const agy = writeFakeAgent(home, { host: "antigravity", models: ["gemini-4-carbon"] })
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

async function shellSetup(page: Page, home: string) {
  writeFileSync(home + "/.bash_profile", "PS1='Sample $ '\n")
  const agent = writeFakeAgent(home)
  await enableAiTasks(page, agent.cli)
  await makeBot(page)
  await addSecondBot(page)
  await page.setViewportSize({ width: 1920, height: 900 })
  const middle = botView(page).locator(".ai-chat")
  const right = page.locator(".mod-right-split .ai-chat")
  return { agent, middle, right }
}

async function showRight(page: Page) {
  await page.evaluate(async () => {
    const ws = window.app.workspace as unknown as { getLeavesOfType(type: string): { setViewState(state: object): Promise<void> }[]; getRightLeaf(split: boolean): { setViewState(state: object): Promise<void> }; revealLeaf(leaf: object): Promise<void> }
    const leaf = ws.getLeavesOfType("taskchute-ai-chat")[0] ?? ws.getRightLeaf(false)
    await leaf.setViewState({ type: "taskchute-ai-chat", active: true })
    await ws.revealLeaf(leaf)
  })
  await expect(page.locator(".mod-right-split .ai-chat")).toBeVisible()
}

const screen = (chat: Locator) => chat.locator(".ai-chat__terminal:not(.is-hidden) .xterm-rows")

async function newShell(chat: Locator) {
  await choose(chat, "New terminal")
  await expect(screen(chat)).toContainText("Sample $", { timeout: 20000 })
  await chat.locator(".ai-chat__terminal:not(.is-hidden) .xterm-screen").click()
}

test("an empty Bot tab keeps its own model and effort through another Bot and a project", async ({ obsidian: { page }, home }) => {
  const { agent, middle, right } = await shellSetup(page, home!)
  await showRight(page)
  await newShell(right)
  await page.keyboard.type("saved=$$; echo ready_$((100+17))\n")
  await expect(screen(right)).toContainText("ready_117")
  const shellId = await right.locator(".ai-chat__open-tab.is-active").getAttribute("data-tab")
  expect(shellId).toBeTruthy()
  const trigger = middle.locator(".ai-chat-model-picker__trigger")
  const active = middle.locator(".ai-chat__tab.is-active")
  const input = middle.locator(".ai-chat__input")
  const pick = async () => {
    await choose(middle, "Claude")
    await expect(trigger).toBeVisible()
    return (await active.getAttribute("data-chat"))!
  }
  const sibling = await pick()
  const initial = (await trigger.getAttribute("aria-label"))!
  const chosen = await pick()
  expect(chosen).not.toBe(sibling)
  await trigger.click()
  const picker = page.getByRole("dialog", { name: "Choose AI model" })
  await picker.locator('[data-effort="low"]').click()
  await picker.locator('[data-model-id="sonnet"]').click()
  await expect(trigger).toHaveAttribute("aria-label", /Sonnet.*Low/i)
  const label = (await trigger.getAttribute("aria-label"))!
  expect(label).not.toBe(initial)
  const probe = (step: string) => {
    const observed = { starts: agent.starts().length, sends: agent.messages().length,
      model: agent.chosen("model"), effort: agent.chosen("effort") }
    log(step, { initial, label, ...observed })
    return observed
  }
  const idle = { starts: 0, sends: 0, model: [], effort: [] }
  expect(probe("clicked")).toEqual(idle)
  const check = async (id: string, title: string) => {
    await expect(active).toHaveAttribute("data-chat", id)
    await expect(trigger).toHaveAttribute("aria-label", title)
    await expect(input).toHaveValue("")
  }
  await selectBot(page, "Newsletter")
  await pick()
  await expect(trigger).toHaveAttribute("aria-label", initial)
  await selectBot(page, "Course site")
  await check(chosen, label)
  expect(probe("back from another Bot")).toEqual(idle)
  const view = botView(page)
  await view.locator("[data-project] .bot-view__open", { hasText: "Course site" }).click()
  await expect(view.locator(".project-screen__title")).toHaveCount(1)
  await selectBot(page, "Course site")
  await check(chosen, label)
  const open = (id: string) => middle.locator('.ai-chat__tab[data-chat="' + id + '"]').getByRole("tab").click()
  await open(sibling)
  await check(sibling, initial)
  await open(chosen)
  await check(chosen, label)
  expect(probe("back from project and sibling")).toEqual(idle)
  await input.fill("Prepare one exercise")
  await expect.poll(() => agent.chosen("effort")).toEqual(["low"])
  const started = { starts: 1, sends: 0, model: ["sonnet"], effort: ["low"] }
  expect(probe("configured before send")).toEqual(started)
  await input.press("Enter")
  await expect(middle.locator(".ai-chat__reply")).toHaveText("Done.")
  expect(agent.messages()[0]).toContain("Prepare one exercise")
  await open(sibling)
  await check(sibling, initial)
  await expect(right.locator(".ai-chat__open-tab.is-active")).toHaveAttribute("data-tab", shellId!)
  await right.locator(".ai-chat__terminal:not(.is-hidden) .xterm-screen").click()
  await page.keyboard.type('test "$saved" = "$$" && echo still_$((100+18))\n')
  await expect(screen(right)).toContainText("still_118")
  expect(probe("sent once, sibling unchanged and same right shell")).toEqual({ ...started, sends: 1 })
})

test("Bot terminals stay with their owners and close independently of the sidebar", async ({ obsidian: { page }, home }) => {
  const { agent, middle, right } = await shellSetup(page, home!)
  const terminal = middle.locator(".ai-chat__tab", { hasText: "Terminal" })
  const all = right.locator(".ai-chat__open-tab")
  const start = async (chat: Locator, number: number) => {
    await newShell(chat)
    await page.keyboard.type("echo sample_$((100+" + number + "))\n")
    await expect(screen(chat)).toContainText("sample_" + (100 + number))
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
  await showRight(page)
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

test("real reload preserves each Bot terminal and the right shell", async ({ obsidian: { page }, home }) => {
  const { agent, middle, right } = await shellSetup(page, home!)
  const terminal = middle.locator(".ai-chat__tab", { hasText: "Terminal" })
  const start = async (pane: Locator, label: string) => {
    await newShell(pane)
    await page.keyboard.type("owner=" + label + "; saved=$$; echo saved_$owner\n")
    await expect(screen(pane)).toContainText("saved_" + label)
    return pane.locator(pane === middle ? ".ai-chat__tab.is-active" : ".ai-chat__open-tab.is-active")
      .getAttribute(pane === middle ? "data-chat" : "data-tab")
  }
  const course = await start(middle, "course")
  await selectBot(page, "Newsletter")
  const letter = await start(middle, "letter")
  await showRight(page)
  const side = await start(right, "side")
  expect(new Set([course, letter, side]).size).toBe(3)
  await selectBot(page, "Course site")
  await page.evaluate(() => (window.app.workspace as unknown as { saveLayout(): Promise<void> }).saveLayout())
  await page.waitForTimeout(1000)
  await page.reload()
  await page.waitForFunction(() => window.app?.workspace?.layoutReady === true)
  await enableAiTasks(page, agent.cli)
  await showRight(page)
  const ids = () => right.locator(".ai-chat__open-tab").evaluateAll(nodes => nodes.map(el => el.getAttribute("data-tab")))
  await expect.poll(async () => (await ids()).filter(id => [course, letter, side].includes(id))).toHaveLength(3)
  const check = async (pane: Locator, label: string) => {
    await expect(screen(pane)).toContainText("saved_" + label)
    await pane.locator(".ai-chat__terminal:not(.is-hidden) .xterm-screen").click()
    await page.keyboard.type('test "$saved" = "$$" && echo same_$owner\n')
    await expect(screen(pane)).toContainText("same_" + label)
    log("reload " + label, { sameShell: true, pane: pane === right ? "right" : "middle" })
  }
  for (const [name, id, label] of [["Course site", course, "course"], ["Newsletter", letter, "letter"]] as const) {
    await selectBot(page, name)
    await expect(terminal).toHaveCount(1)
    expect(await terminal.getAttribute("data-chat")).toBe(id)
    await terminal.getByRole("tab").click()
    await check(middle, label)
  }
  await right.locator('.ai-chat__open-tab[data-tab="' + side + '"]').getByRole("tab").click()
  await check(right, "side")
  expect(agent.starts()).toHaveLength(0)
})

test("one live terminal answers once through repeated moves and source closure", async ({ obsidian: { page }, home }) => {
  const { middle, right } = await shellSetup(page, home!)
  await showRight(page)
  const resize = async (width: number) => {
    await page.evaluate(px => (window.app.workspace as unknown as { rightSplit: { setSize(w: number): void } }).rightSplit.setSize(px), width)
    await expect(right).toHaveCSS("width", width + "px")
  }
  await resize(360)
  await newShell(middle)
  const tab = middle.locator(".ai-chat__tab.is-active")
  const id = await tab.getAttribute("data-chat")
  expect(id).toBeTruthy()
  const there = right.locator('.ai-chat__open-tab[data-tab="' + id + '"]')
  const here = middle.locator('.ai-chat__tab[data-chat="' + id + '"]')
  await expect(there).toHaveCount(1)
  const sameScreen = await screen(middle).elementHandle()
  copyFileSync(".github/tc-819-proof.py", home + "/query.py")
  await page.keyboard.type("python3 ~/query.py\n")
  const file = home + "/observed.jsonl"
  const state = () => {
    if (!existsSync(file)) return null
    const line = readFileSync(file, "utf8").split("\n").at(-2)
    return line ? JSON.parse(line) : null
  }
  await expect.poll(() => state()?.answers).toBe(1)
  const sample = async (pane: Locator, keys: string) => {
    await expect(screen(pane)).toBeVisible()
    expect(await screen(pane).evaluate((node, first) => node === first, sameScreen)).toBe(true)
    await expect(page.locator(".ai-chat__terminal .xterm-rows")).toHaveCount(1)
    await pane.locator(".ai-chat__terminal:not(.is-hidden) .xterm-screen").click()
    await page.keyboard.type(keys.slice(-1))
    await expect.poll(() => state()?.keys).toBe(keys)
    log("grid " + keys, state())
    expect(state().answers).toBe(1)
    return state().cols
  }
  const wide = await sample(middle, "a")
  let keys = "a"
  for (const [out, back] of [["b", "c"], ["d", "e"]]) {
    await there.getByRole("tab").click()
    await expect.poll(() => state()?.cols).toBeLessThan(wide)
    expect(await sample(right, keys += out)).toBeLessThan(wide)
    await here.getByRole("tab").click()
    await expect.poll(() => state()?.cols).toBe(wide)
    expect(await sample(middle, keys += back)).toBe(wide)
  }
  await there.getByRole("tab").click()
  await expect.poll(() => state()?.cols).toBeLessThan(wide)
  const narrow = await sample(right, "abcdef")
  await selectBot(page, "Newsletter")
  await expect(middle.locator(".ai-chat__tab")).toHaveText(["New chat"])
  await resize(520)
  await expect.poll(() => state()?.cols).toBeGreaterThan(narrow)
  expect(await sample(right, "abcdefg")).toBeGreaterThan(narrow)
  await page.keyboard.type("q")
  await expect(screen(right)).toContainText("probe finished")
  expect(state().answers).toBe(1)
  await page.keyboard.type("echo live_$((80+1))\n")
  await expect(screen(right)).toContainText("live_81")
})
