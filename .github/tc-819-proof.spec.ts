import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { appendFileSync, writeFileSync } from "node:fs"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks } from "../../helpers/aiTask"
import { botView, makeBot } from "../../helpers/bots"
import { writeFakeAgent, type FakeAgent } from "../../helpers/fakeAgent"

test.use({ isolatedHome: true })
const before = process.env.EDITION === "before"
const pre = process.env.EDITION === "pre"
const after = process.env.EDITION === "after"
const prefix = process.env.PROOF + "/" + process.env.EDITION + "-"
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
  if (before) return chat.locator(".ai-chat__tabs").getByRole("button", { name: "New chat", exact: true }).click()
  await chat.getByRole("button", { name: "New chat or terminal" }).click()
  await menu(chat.page(), label).click()
}

const x = (...args: string[]) => execFileSync("xdotool", args, { encoding: "utf8" }).trim()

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


const images = {
  A: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  B: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
}
type Side = keyof typeof images
const input = (chat: Locator) => chat.locator(".ai-chat__input")
const active = (chat: Locator) => chat.locator(".ai-chat__tab.is-active")
const tabId = (chat: Locator) => active(chat).getAttribute("data-chat", { timeout: 4000 })
const attachments = (chat: Locator) => chat.locator(".ai-chat__composer .ai-chat__attachments img")
const draft = async (chat: Locator) => ({
  text: await input(chat).inputValue(),
  files: await attachments(chat).evaluateAll(nodes => nodes.map(el => el.getAttribute("alt"))),
})
const empty = { text: "", files: [] }
async function attach(chat: Locator, who: Side) {
  await chat.locator(".ai-chat__file-input").setInputFiles({
    name: who + ".png", mimeType: "image/png", buffer: Buffer.from(images[who], "base64"),
  })
  await expect(attachments(chat)).toHaveAttribute("alt", who + ".png")
}

function received(agent: FakeAgent) {
  const of = (method: string) => agent.received().filter(m => m.method === method)
  const prompts = of("session/prompt")
  const blocks = prompts.flatMap(m => m.params.prompt as { type: string; text?: string; data?: string }[])
  const text = blocks.map(b => b.text ?? "").join("\n")
  const count = (value: string) => text.split(value).length - 1
  return {
    starts: agent.starts().length, fresh: of("session/new").length, resumed: of("session/load").length,
    sends: prompts.length, instruction: count("Course instruction"), memory: count("Course memory"),
    digest: count("<state>\n"), foreign: count("Letter instruction") + count("Letter memory"),
    old: count("Unsent outline"), current: count("Current outline"), A: count("A only"), B: count("B only"),
    images: blocks.filter(b => b.type === "image").map(b => b.data === images.A ? "A" : b.data === images.B ? "B" : "unknown"),
  }
}
const receivedBoth = ({ claude, agy }: Awaited<ReturnType<typeof enableBoth>>) =>
  ({ claude: received(claude), antigravity: received(agy) })

async function setup(page: Page, home: string) {
  const agents = await enableBoth(page, home)
  await makeBot(page)
  await addSecondBot(page)
  return agents
}

// Reject the next start at the same boundary used by the ownership unit tests.
async function failOnce(page: Page) {
  await page.evaluate(id => {
    const plugin = window.app.plugins.plugins[id] as { aiTaskManager: { startAgentSession(): Promise<unknown> } }
    const manager = plugin.aiTaskManager
    const start = manager.startAgentSession
    manager.startAgentSession = async () => {
      manager.startAgentSession = start
      performance.mark("tc819-rejected")
      throw new Error("Sample agent unavailable")
    }
  }, PLUGIN_ID)
}
async function rejected(page: Page, errors: string[]) {
  await page.waitForFunction(() => performance.getEntriesByName("tc819-rejected").length === 1, undefined, { timeout: 5000 })
  await page.waitForTimeout(300)
  const expected = errors.filter(line => line.startsWith("[error] [ChatView] Could not start the chat Error: Sample agent unavailable"))
  log("injected failure", { expected: expected.length, unexpected: errors.length - expected.length })
  expect(errors).toHaveLength(1)
  expect(expected).toHaveLength(1)
  errors.shift()
}

async function save(page: Page) {
  await page.evaluate(() => (window.app.workspace as unknown as { saveLayout(): Promise<void> }).saveLayout())
  await page.waitForTimeout(1000)
}
async function ready(page: Page, cli: string, width = 1440) {
  await page.waitForFunction(() => window.app?.workspace?.layoutReady === true)
  await enableAiTasks(page, cli)
  await page.setViewportSize({ width, height: 900 })
  await expect(botView(page).first()).toBeVisible()
}

const paths = before ? ["fresh", "reload"] : pre ? ["reload"] : ["fresh", "reload", "restart", "delayed", "retry"]
for (const path of paths) test("same AI first send after " + path, async ({ obsidian, home }) => {
  test.setTimeout(90000)
  let { page } = obsidian
  const agents = await setup(page, home!)
  const { claude, agy } = agents
  const chat = () => botView(page).locator(".ai-chat")
  log(path + " entry", { single: await chat().locator(".ai-chat__tabs").getByRole("button", { name: "New chat", exact: true }).count(),
    combined: await chat().getByRole("button", { name: "New chat or terminal" }).count() })
  const summary = (step: string) => log(path + " " + step, receivedBoth(agents))
  await choose(chat(), "Claude")
  await expect(input(chat())).toBeVisible()
  summary("opened")
  if (!before) expect(claude.starts()).toHaveLength(0)
  let original: string | null = null
  if (path !== "fresh") {
    await input(chat()).fill("Unsent outline")
    await expect.poll(() => received(claude).fresh).toBe(1)
    await expect(active(chat())).not.toHaveAttribute("data-chat", /^new:/)
    original = await tabId(chat())
    await save(page)
    summary("before reload")
    expect(claude.messages()).toHaveLength(0)
    if (path === "restart") {
      await obsidian.reopen()
      page = obsidian.page
    } else await page.reload()
    await ready(page, claude.cli)
    await expect(active(chat())).toBeVisible()
    const status = () => page.evaluate(([id, run]) => {
      const plugin = window.app.plugins.plugins[id] as { aiTaskManager: { getRun(id: string): { status: string } | undefined } }
      return plugin.aiTaskManager.getRun(run)?.status ?? "absent"
    }, [PLUGIN_ID, original!])
    await expect.poll(status).toBe("interrupted")
    const restored = await input(chat()).inputValue({ timeout: 3000 }).catch(() => null)
    log(path + " restored", { status: await status(), same: await tabId(chat()) === original,
      wasEmpty: restored === "", oldText: restored === "Unsent outline", ...receivedBoth(agents) })
    expect(await tabId(chat())).toBe(original)
    expect(received(claude)).toMatchObject({ starts: 1, sends: 0 })
  }
  const gate = home + "/initialize-ready"
  if (path === "delayed") writeFakeAgent(home!, { startsWith: gate })
  const win = x("search", "--onlyvisible", "--class", "obsidian").split("\n").at(-1)!
  expect(win).toMatch(/^\d+$/)
  x("windowmove", win, "0", "0", "windowsize", win, "1440", "900", "windowfocus", win)
  x("mousemove", "385", "370")
  await page.waitForTimeout(500)
  const record = path === "reload"
  if (record) await page.screenshot({ path: prefix + "restored.png" })
  const video = record && after ? spawn("ffmpeg", ["-loglevel", "error", "-f", "x11grab", "-draw_mouse", "1",
    "-framerate", "20", "-video_size", "1440x900", "-i", process.env.DISPLAY + "+0,0",
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "12", "-pix_fmt", "yuv420p", process.env.PROOF + "/../tmp/first.mp4"],
    { stdio: ["pipe", "ignore", "inherit"] }) : null
  const closed = video && once(video, "close")
  try {
    if (record) await page.waitForTimeout(900)
    const box = input(chat())
    await box.fill("")
    if (record) await box.pressSequentially("Current outline", { delay: 55 })
    else await box.fill("Current outline")
    await attach(chat(), "A")
    if (record) {
      await page.waitForTimeout(850)
      await page.screenshot({ path: prefix + "ready.png" })
    }
    summary("before Enter")
    expect(claude.messages()).toHaveLength(0)
    if (original) expect(claude.starts()).toHaveLength(1)
    if (path === "retry") await failOnce(page)
    await box.press("Enter")
    if (path === "retry") {
      await rejected(page, obsidian.errors)
      summary("start rejected")
      expect(await draft(chat())).toEqual({ text: "Current outline", files: ["A.png"] })
      expect(claude.messages()).toHaveLength(0)
      await box.press("Enter")
    }
    if (path === "delayed") {
      await expect.poll(() => claude.starts().length).toBe(2)
      await box.press("Enter")
      await page.waitForTimeout(400)
      summary("held after second Enter")
      expect(claude.messages()).toHaveLength(0)
      writeFileSync(gate, "ready")
    }
    await expect.poll(() => claude.messages().length).toBe(1)
    await expect(chat().locator(".ai-chat__reply")).toHaveText("Done.")
    await page.waitForTimeout(record ? 1650 : 400)
    if (record) await page.screenshot({ path: prefix + "sent.png" })
    const result = received(claude)
    const tabs = await chat().locator(".ai-chat__tab").count()
    log(path + " received", { ...receivedBoth(agents), tabs, replaced: original !== await tabId(chat()) })
    expect(agy.starts()).toHaveLength(0)
    expect(result).toMatchObject({ sends: 1, current: 1, old: 0, images: ["A"], foreign: 0 })
    const context = path === "fresh" || after ? 1 : 0
    expect(result).toMatchObject({ instruction: context, memory: context, digest: context })
    if (after) {
      expect(tabs).toBe(1)
      if (original) expect(await tabId(chat())).not.toBe(original)
      const expected = original ? 2 : 1
      expect(result).toMatchObject({ starts: expected, fresh: expected, resumed: 0 })
    }
  } finally {
    if (video && closed) {
      video.stdin.end("q")
      expect((await closed)[0]).toBe(0)
    }
  }
})

const panes = (page: Page) => page.locator(".bot-view:visible")
const course = (page: Page) => panes(page).locator("[data-bot].is-shown", { hasText: "Course site" })
const paneChat = (page: Page, i: number) => panes(page).nth(i).locator(".ai-chat")
async function openCenter(page: Page) {
  await page.locator(".workspace-tab-header", { hasText: "TaskChute" }).first().click()
  await page.locator('.taskchute-view-root [data-screen="bots"]').click()
  await expect(panes(page).first()).toBeVisible()
}

async function forceSplit(page: Page) {
  await page.setViewportSize({ width: 3200, height: 900 })
  await page.evaluate(async () => {
    type Leaf = { getViewState(): { state: unknown }; setViewState(value: object): Promise<void> }
    const ws = window.app.workspace as unknown as {
      getLeavesOfType(t: string): Leaf[]
      getLeaf(mode: string, direction: string): Leaf
      revealLeaf(leaf: Leaf): Promise<void>
    }
    const { state } = ws.getLeavesOfType("taskchute-bot")[0].getViewState()
    const leaf = ws.getLeaf("split", "vertical")
    await leaf.setViewState({ type: "taskchute-bot", state, active: true })
    await ws.revealLeaf(leaf)
  })
  await expect(course(page)).toHaveCount(2)
}

type Agents = Awaited<ReturnType<typeof enableBoth>>
async function measureTabs(page: Page, key: string) {
  await page.waitForTimeout(400)
  const widths = await panes(page).locator(".ai-chat__tab-row").evaluateAll(rows => rows.map(el => el.clientWidth))
  log(key + " tab widths", { widths })
  expect(widths).toHaveLength(2)
  expect(Math.min(...widths)).toBeGreaterThanOrEqual(340)
}
async function checkDraft(page: Page, agents: Agents, errors: string[], who: Side, image: boolean, host: string, mode: string) {
  const other: Side = who === "A" ? "B" : "A"
  const source = paneChat(page, who === "A" ? 0 : 1)
  const dest = paneChat(page, who === "A" ? 1 : 0)
  const key = [mode, who, image ? "image" : "text", host].join("-")
  await measureTabs(page, key)
  const expected = image ? { text: "", files: [who + ".png"] } : { text: who + " only", files: [] }
  await choose(source, "Claude")
  const id = await tabId(source)
  if (image) await attach(source, who)
  else {
    await failOnce(page)
    await input(source).fill(who + " only")
    await rejected(page, errors)
  }
  expect(await draft(source)).toEqual(expected)
  await choose(source, "Claude")
  await choose(dest, host)
  const next = await tabId(dest)
  const visible = await draft(dest)
  log(key + " new tab", { id, next, visible, ...receivedBoth(agents) })
  await page.screenshot({ path: prefix + key + "-new.png" })
  await input(dest).press("Enter")
  await page.waitForTimeout(1200)
  const entered = receivedBoth(agents)
  log(key + " untouched Enter", entered)
  if (pre) {
    await page.screenshot({ path: prefix + key + "-enter.png" })
    expect(next).toBe(id)
    expect(visible).toEqual(expected)
    expect(entered.claude).toMatchObject({ sends: 1, [who]: image ? 0 : 1, images: image ? [who] : [] })
    return
  }
  expect(next).not.toBe(id)
  expect(visible).toEqual(empty)
  for (const record of Object.values(entered)) expect(record).toMatchObject({ starts: 0, sends: 0 })
  if (image) await attach(dest, other)
  else await input(dest).fill(other + " only")
  await input(dest).press("Enter")
  await expect(dest.locator(".ai-chat__reply")).toHaveText("Done.")
  await source.locator('.ai-chat__tab[data-chat="' + id + '"]').getByRole("tab").click()
  await page.waitForTimeout(400)
  const retained = await draft(source)
  const result = receivedBoth(agents)
  log(key + " own send", { retained, ...result })
  await page.screenshot({ path: prefix + key + "-return.png" })
  expect(retained).toEqual(expected)
  expect(result[host === "Claude" ? "claude" : "antigravity"]).toMatchObject({
    starts: 1, sends: 1, instruction: 1, memory: 1, foreign: 0, digest: 1,
    [who]: 0, [other]: image ? 0 : 1, images: image ? [other] : [],
  })
  expect(result[host === "Claude" ? "antigravity" : "claude"]).toMatchObject({ starts: 0, sends: 0 })
}

async function ordinary(page: Page) {
  const observe = async (step: string) => {
    await page.waitForTimeout(650)
    const leaves = await page.evaluate(() => (window.app.workspace as unknown as {
      getLeavesOfType(t: string): unknown[]
    }).getLeavesOfType("taskchute-bot").length)
    log("ordinary " + step, { leaves, visible: await panes(page).count(), course: await course(page).count() })
    return await course(page).count() === 2
  }
  await page.setViewportSize({ width: 3200, height: 900 })
  await openCenter(page)
  if (await observe("second open")) return true
  await page.locator(".workspace-tab-header", { hasText: "Command center" }).first().click({ button: "right" })
  const split = page.locator(".menu .menu-item", { hasText: /Split right|Split vertically|Duplicate tab|Split down/ }).first()
  await page.waitForTimeout(300)
  if (await split.isVisible()) {
    log("ordinary menu", { action: (await split.innerText()).match(/Split right|Split vertically|Duplicate tab|Split down/)?.[0] })
    await split.click()
  } else {
    log("ordinary menu", { action: "no split action visible" })
    await page.keyboard.press("Escape")
  }
  return observe("tab menu")
}

test("ordinary second open, tab menu and layout restore", async ({ obsidian: { page, errors }, home }) => {
  const agents = await setup(page, home!)
  const split = await ordinary(page)
  await page.screenshot({ path: prefix + "ordinary.png" })
  await save(page)
  await page.reload()
  await ready(page, agents.claude.cli, 3200)
  await page.waitForTimeout(750)
  const count = await course(page).count()
  log("ordinary layout restore", { split, visible: await panes(page).count(), course: count, ...receivedBoth(agents) })
  await page.screenshot({ path: prefix + "ordinary-reload.png" })
  if (!before && count === 2) await checkDraft(page, agents, errors, "A", true, "Claude", "ordinary")
})

if (!before) {
  const cases: [Side, boolean, string][] = [["A", true, "Claude"], ["A", false, "Claude"]]
  if (after) cases.push(["B", true, "Claude"], ["B", false, "Claude"], ["A", true, "Antigravity"])
  for (const [who, image, host] of cases) {
    test("forced split " + who + (image ? " image" : " failed text") + " to " + host, async ({ obsidian: { page, errors }, home }) => {
      const agents = await setup(page, home!)
      await forceSplit(page)
      await checkDraft(page, agents, errors, who, image, host, "forced")
    })
  }
}

async function saved(page: Page) {
  const store = await page.evaluate(() => (window.app as unknown as {
    loadLocalStorage(k: string): Record<string, { ids: string[] }>
  }).loadLocalStorage("taskchute-plus.bot-chat-tabs.v1"))
  return Object.values(store ?? {}).flatMap(tabs => tabs.ids)
}

if (after) for (const mode of ["forced", "ordinary"]) {
  test(mode + " split: can the image tab still be reached after both panes close?", async ({ obsidian: { page }, home }) => {
    const agents = await setup(page, home!)
    if (mode === "forced") await forceSplit(page)
    else if (!await ordinary(page)) {
      log("ordinary overwrite not reached", { reason: "no second visible Course site" })
      test.skip(true, "No second Course site from tab menu")
    }
    const close = async (index: number) => {
      if (mode === "ordinary") {
        const tab = page.locator(".workspace-tab-header", { hasText: "Command center" }).nth(index)
        await tab.hover()
        await tab.locator(".workspace-tab-header-inner-close-button").click({ timeout: 4000 })
      } else {
        await panes(page).nth(index).evaluate(el => {
          type Leaf = { view: { containerEl: HTMLElement }; detach(): void }
          const ws = window.app.workspace as unknown as { getLeavesOfType(t: string): Leaf[] }
          ws.getLeavesOfType("taskchute-bot").find(l => l.view.containerEl.contains(el))!.detach()
        })
      }
      await expect(panes(page)).toHaveCount(index)
      await page.waitForTimeout(400)
    }
    await measureTabs(page, mode + " close")
    const b = paneChat(page, 1)
    await choose(b, "Claude")
    await attach(b, "B")
    const id = await tabId(b)
    await page.screenshot({ path: prefix + mode + "-before-close.png" })
    await close(1)
    const withB = await saved(page)
    const a = paneChat(page, 0)
    await choose(a, "Antigravity")
    const aId = await tabId(a)
    await close(0)
    const withA = await saved(page)
    await openCenter(page)
    await expect(course(page)).toHaveCount(1)
    await expect(active(a)).toBeVisible()
    const restored = await tabId(a)
    const bReachable = await a.locator('.ai-chat__tab[data-chat="' + id + '"]').count()
    log(mode + " saved lists", { id, withB, aId, withA, restored, bReachable })
    await page.screenshot({ path: prefix + mode + "-reopened.png" })
    await choose(a, "Claude")
    const next = await tabId(a)
    const visible = await draft(a)
    await input(a).press("Enter")
    await page.waitForTimeout(1000)
    log(mode + " new after restore", { next, visible, ...receivedBoth(agents) })
    expect(withB).toContain(id)
    expect(restored).toBe(aId)
    expect(next).not.toBe(id)
    expect(visible).toEqual(empty)
    for (const record of Object.values(receivedBoth(agents))) expect(record).toMatchObject({ starts: 0, sends: 0 })
    expect(bReachable, "B's image tab should remain reachable").toBe(1)
  })
}
