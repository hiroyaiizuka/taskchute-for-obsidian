import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { appendFileSync, readFileSync, writeFileSync } from "node:fs"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks, writeNodeCli } from "../../helpers/aiTask"
import { botView, makeBot } from "../../helpers/bots"
import { writeFakeAgent, type FakeAgent } from "../../helpers/fakeAgent"

test.use({ isolatedHome: true })
const before = process.env.EDITION === "before"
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
  await chat.getByRole("button", { name: "New chat or terminal" }).click()
  await menu(chat.page(), label).click()
}

const x = (...args: string[]) => execFileSync("xdotool", args, { encoding: "utf8" }).trim()

async function enableBoth(page: Page, home: string) {
  const claude = writeFakeAgent(home)
  const agy = writeFakeAgent(home, { host: "antigravity", models: ["gemini-4-carbon"] })
  await activate(page, claude.cli, agy.cli)
  return { claude, agy }
}

async function activate(page: Page, claude: string, antigravity: string) {
  await enableAiTasks(page, claude)
  await page.evaluate(([id, cli]) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    Object.assign(plugin.settings, { aiTaskEnabledHosts: ["claude", "antigravity"], aiTaskAntigravityPath: cli })
  }, [PLUGIN_ID, antigravity])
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
    model: agent.chosen("model"), effort: agent.chosen("effort"),
    applied: of("proof-applied").map(m => m.params), refused: of("proof-refused").length,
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

async function save(page: Page) {
  await page.evaluate(() => (window.app.workspace as unknown as { saveLayout(): Promise<void> }).saveLayout())
  await page.waitForTimeout(1000)
}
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

const picker = (page: Page) => page.getByRole("dialog", { name: "Choose AI model" })
const trigger = (chat: Locator) => chat.locator(".ai-chat-model-picker__trigger")
const label = (chat: Locator) => trigger(chat).evaluateAll(nodes => nodes[0]?.getAttribute("aria-label") ?? null)
const openTab = (chat: Locator, id: string) => chat.locator('.ai-chat__tab[data-chat="' + id + '"]').getByRole("tab").click()
const model = /Sonnet.*Low/i
async function pick(chat: Locator) {
  await trigger(chat).click()
  const dialog = picker(chat.page())
  await dialog.locator('[data-effort="low"]').click()
  await dialog.locator('[data-model-id="sonnet"]').click()
  await expect(trigger(chat)).toHaveAttribute("aria-label", model)
}

async function saved(page: Page) {
  return page.evaluate(() => {
    const all = (window.app as unknown as {
      loadLocalStorage(k: string): Record<string, {
        ids: string[]; active: string; blanks?: Record<string, { selection?: object }>
      }>
    }).loadLocalStorage("taskchute-plus.bot-chat-tabs.v1")
    return Object.values(all ?? {}).find(t => t.ids.some(Boolean)) ?? { ids: [], active: "" }
  })
}

async function state(page: Page, run: string) {
  return page.evaluate(([id, run]) => {
    const plugin = window.app.plugins.plugins[id] as { aiTaskManager: { getRun(id: string): {
      status: string; events: { kind: string }[]; usedAt?: number; sessionId?: string
    } | undefined } }
    const record = plugin.aiTaskManager.getRun(run)
    return { status: record?.status, events: record?.events.map(e => e.kind), used: !!record?.usedAt, session: !!record?.sessionId }
  }, [PLUGIN_ID, run])
}

// Observe settings in the temporary ACP process at the moment the prompt arrives.
function instrument(home: string, mode: string) {
  const path = home + "/.local/bin/claude-agent-acp.js"
  const source = readFileSync(path, "utf8")
  const point = 'if (message.method === "session/cancel")'
  expect(source.split(point)).toHaveLength(2)
  const script = source.replace(point, `
      if (message.method === "session/prompt") {
        record({ method: "proof-applied", params: { model: config[0].currentValue, effort: config[1].currentValue } })
      }
      if (message.method === "session/set_config_option" && message.params.configId === "model") {
        if (fs.existsSync(CONFIG + ".reject") && !fs.existsSync(CONFIG + ".rejected")) {
          fs.writeFileSync(CONFIG + ".rejected", "once")
          record({ method: "proof-refused", params: {} })
          send({ id: message.id, error: { code: -32602, message: "Sample model refused" } })
          continue
        }
      }
      ${point}`)
    .replace('if (method === "session/set_config_option") {', 'if (method === "session/set_config_option") { while (fs.existsSync(CONFIG + ".wait") && !fs.existsSync(CONFIG + ".ready")) await new Promise(r => setTimeout(r, 20))')
  if (mode === "reject") writeFileSync(home + "/.fake-claude/config.json.reject", "once")
  if (mode === "delay") writeFileSync(home + "/.fake-claude/config.json.wait", "wait")
  writeFileSync(path, script)
}

async function reload(page: Page, agents: Agents, key: string, run: string) {
  const chat = paneChat(page, 0)
  await save(page)
  const old = receivedBoth(agents)
  log(key + " before reload", { run, label: await label(chat), state: await state(page, run), saved: await saved(page), ...old })
  expect(old.claude.sends + old.antigravity.sends).toBe(0)
  await page.reload()
  await page.waitForFunction(() => window.app?.workspace?.layoutReady === true)
  await activate(page, agents.claude.cli, agents.agy.cli)
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(course(page)).toHaveCount(1)
  await page.waitForTimeout(800)
  const restored = await active(chat).evaluateAll(nodes => nodes.map(el => el.getAttribute("data-chat")))
  const available = await input(chat).isVisible() && await input(chat).isEditable()
  const notice = await chat.locator(".ai-chat__card:visible").allInnerTexts()
  const info = await state(page, run)
  log(key + " restored", { restored, available, notice, state: info, saved: await saved(page),
    draft: available ? await draft(chat) : null, label: await label(chat), ...receivedBoth(agents) })
  await page.screenshot({ path: prefix + key + "-restored.png" })
  expect(receivedBoth(agents)).toEqual(old)
  expect(restored).toEqual([run])
  expect(info.status).toBe("interrupted")
  return { available, notice, old }
}

const message = { text: "Current outline", files: ["A.png"] }
const delivered = { sends: 1, current: 1, instruction: 1, memory: 1, digest: 1, foreign: 0, images: ["A"], old: 0 }

const choices = before ? ["explicit", "default"] : ["explicit", "default", "delay", "reject", "missing-choice"]
for (const path of choices) test("first send after real reload: " + path, async ({ obsidian: { page }, home }) => {
  const agents = await setup(page, home!)
  const { claude } = agents
  const chat = paneChat(page, 0)
  await page.setViewportSize({ width: 1920, height: 900 })
  await choose(chat, "Claude")
  const initial = await label(chat)
  const explicit = path !== "default"
  if (explicit) await pick(chat)
  log(path + " blank", { initial, selected: await label(chat), ...receivedBoth(agents) })
  expect(claude.starts()).toHaveLength(0)
  await input(chat).fill("Unsent outline")
  await expect.poll(() => received(claude).fresh).toBe(1)
  if (explicit) await expect.poll(() => claude.chosen("effort")).toEqual(["low"])
  await expect(active(chat)).toHaveAttribute("data-chat", /^ai-run-/)
  const run = (await tabId(chat))!
  if (path === "missing-choice") {
    // Only this scenario simulates a pre-upgrade entry without launch settings.
    await page.evaluate(run => {
      const app = window.app as unknown as {
        loadLocalStorage(k: string): Record<string, { ids: string[]; blanks: Record<string, unknown> }>
        saveLocalStorage(k: string, v: unknown): void
      }
      const key = "taskchute-plus.bot-chat-tabs.v1"
      const all = app.loadLocalStorage(key)
      const item = Object.values(all).find(t => t.ids.includes(run))!
      item.blanks = Object.fromEntries(Object.entries(item.blanks).filter(([id]) => id !== run))
      app.saveLocalStorage(key, all)
    }, run)
  }
  const { notice } = await reload(page, agents, path, run)
  const display = await label(chat)
  if (after && path !== "missing-choice") {
    if (explicit) expect.soft(display).toMatch(model)
    else expect.soft(display).toBe(initial)
  }
  instrument(home!, path)
  await input(chat).fill("Current outline")
  await attach(chat, "A")
  expect(received(claude)).toMatchObject({ starts: 1, sends: 0 })
  await input(chat).press("Enter")
  if (path === "delay") {
    await expect.poll(() => claude.chosen("model").length).toBe(2)
    await page.waitForTimeout(550)
    log("held setting", receivedBoth(agents))
    expect(claude.messages()).toHaveLength(0)
    writeFileSync(home + "/.fake-claude/config.json.ready", "ready")
  }
  if (path === "reject" || path === "missing-choice") {
    if (path === "reject") await expect.poll(() => received(claude).refused).toBe(1)
    await page.waitForTimeout(650)
    const card = chat.locator(".ai-chat__card", { hasText: "Choose the model and effort again" })
    log(path + " blocked", { notice, warning: await card.isVisible(), draft: await draft(chat), ...receivedBoth(agents) })
    await page.screenshot({ path: prefix + path + "-blocked.png" })
    expect(await draft(chat)).toEqual(message)
    await expect(card).toBeVisible()
    await input(chat).press("Enter")
    await page.waitForTimeout(450)
    expect(received(claude)).toMatchObject({ starts: path === "reject" ? 2 : 1, sends: 0 })
    await pick(chat)
    await page.waitForTimeout(350)
    log(path + " reselected", { display: await label(chat), ...receivedBoth(agents) })
    expect(claude.messages()).toHaveLength(0)
    await input(chat).press("Enter")
  }
  await expect(chat.locator(".ai-chat__reply")).toHaveText("Done.")
  await page.waitForTimeout(500)
  const result = receivedBoth(agents)
  log(path + " received", { label: await label(chat), changedId: run !== await tabId(chat), ...result })
  await page.screenshot({ path: prefix + path + "-sent.png" })
  expect(result.antigravity.starts).toBe(0)
  expect(result.claude).toMatchObject({ ...delivered, starts: 2, fresh: 2, resumed: 0 })
  expect(result.claude.applied).toEqual([after && explicit ? { model: "sonnet", effort: "low" } : { model: "opus", effort: "high" }])
  if (after && explicit) {
    expect(result.claude.model.at(-1)).toBe("sonnet")
    expect(result.claude.effort.at(-1)).toBe("low")
  }
})

async function withoutAdapter(page: Page, home: string) {
  const cli = writeNodeCli(home + "/.local/bin", "claude", 'console.log("2.9.0")')
  const agy = writeFakeAgent(home, { host: "antigravity", models: ["gemini-4-carbon"] })
  await activate(page, cli, agy.cli)
  await makeBot(page)
  await addSecondBot(page)
  const chat = paneChat(page, 0)
  await choose(chat, "Claude")
  await input(chat).fill("Unsent outline")
  const card = chat.locator(".ai-chat__card.is-setup")
  await expect(card).toContainText("ACP adapter was not found", { timeout: 25000 })
  const claude = writeFakeAgent(home)
  await card.getByRole("button", { name: "Check again" }).click()
  return { claude, agy }
}

for (const path of ["login", "no-init", "adapter", "two-init", "initial-refusal"]) {
  test("uncertain delivery after real reload: " + path, async ({ obsidian: { page }, home }) => {
    test.setTimeout(90000)
    const chat = paneChat(page, 0)
    const agents = path === "adapter" ? await withoutAdapter(page, home!) : await setup(page, home!)
    const { claude } = agents
    if (path !== "adapter") {
      await choose(chat, "Claude")
      const file = home + "/.local/bin/claude-agent-acp.js"
      if (path === "login" || path === "no-init") {
        writeFakeAgent(home!, { signedIn: false })
        writeFileSync(file, readFileSync(file, "utf8").replace(/authMethods: \[.*\],/, "authMethods: [],"))
      } else if (path === "two-init") {
        writeFileSync(file, readFileSync(file, "utf8").replace("isOpen = true", "isOpen = true; setTimeout(() => process.exit(0), 650)"))
      } else {
        await pick(chat)
        instrument(home!, "reject")
      }
      await input(chat).fill("Unsent outline")
      if (path === "login" || path === "no-init") {
        const card = chat.locator(".ai-chat__card.is-sign-in")
        await expect(card).toBeVisible()
        writeFakeAgent(home!)
        if (path === "login") await card.getByRole("button", { name: "Check again" }).click()
      } else if (path === "two-init") {
        const go = chat.locator(".ai-chat__card.is-interrupted button.mod-cta")
        await expect(go).toBeVisible()
        writeFakeAgent(home!)
        await go.click()
      } else await expect.poll(() => received(claude).refused).toBe(1)
    }
    await expect.poll(() => received(claude).fresh).toBe(path === "no-init" ? 0 : path === "two-init" ? 2 : 1)
    await expect(active(chat)).toHaveAttribute("data-chat", /^ai-run-/)
    const run = (await tabId(chat))!
    const { available, notice, old } = await reload(page, agents, path, run)
    expect.soft(notice.join(" ").includes("Delivery unconfirmed")).toBe(after)
    const retained = { text: "A only", files: ["A.png"] }
    if (available) {
      await input(chat).fill(retained.text)
      await attach(chat, "A")
      await input(chat).press("Enter")
      await page.waitForTimeout(550)
      log(path + " blocked", { draft: await draft(chat), ...receivedBoth(agents) })
      expect(await draft(chat)).toEqual(retained)
      expect(receivedBoth(agents)).toEqual(old)
    }
    await page.screenshot({ path: prefix + path + "-original.png" })
    const record = path === "login"
    const win = x("search", "--onlyvisible", "--class", "obsidian").split("\n").at(-1)!
    expect(win).toMatch(/^\d+$/)
    x("windowmove", win, "0", "0", "windowsize", win, "1440", "900", "windowfocus", win)
    x("mousemove", "385", "370")
    await page.waitForTimeout(500)
    const video = record && after ? spawn("ffmpeg", ["-loglevel", "error", "-f", "x11grab", "-draw_mouse", "1",
      "-framerate", "20", "-video_size", "1440x900", "-i", process.env.DISPLAY + "+0,0",
      "-c:v", "libx264", "-preset", "ultrafast", "-crf", "12", "-pix_fmt", "yuv420p", process.env.PROOF + "/../tmp/first.mp4"],
      { stdio: ["pipe", "ignore", "inherit"] }) : null
    const closed = video && once(video, "close")
    try {
      if (record) await page.waitForTimeout(900)
      const viaPicker = path === "two-init" && available
      if (viaPicker) {
        await trigger(chat).click()
        await picker(page).getByRole("button", { name: "Antigravity" }).click()
        await picker(page).getByRole("button", { name: "Apply" }).click()
        await page.waitForTimeout(500)
        log(path + " AI selection", { changed: await tabId(chat) !== run, ...receivedBoth(agents) })
        if (before && await tabId(chat) === run) return
      } else {
        await chat.getByRole("button", { name: "New chat or terminal" }).click()
        if (record) await page.waitForTimeout(700)
        await menu(page, "Antigravity").click()
      }
      await page.waitForTimeout(400)
      const newId = await tabId(chat)
      log(path + " independent", { newId, draft: await draft(chat), ...receivedBoth(agents) })
      expect(newId).not.toBe(run)
      expect(await draft(chat)).toEqual(empty)
      expect(receivedBoth(agents)).toEqual(old)
      await input(chat).pressSequentially("B only", { delay: 85 })
      await attach(chat, "B")
      await page.waitForTimeout(500)
      expect(agents.agy.messages()).toHaveLength(0)
      await input(chat).press("Enter")
      await expect(chat.locator(".ai-chat__reply")).toHaveText("Done.")
      await page.waitForTimeout(record ? 1300 : 450)
      log(path + " independent send", receivedBoth(agents))
      await page.screenshot({ path: prefix + path + "-new.png" })
      expect(received(claude)).toEqual(old.claude)
      expect(received(agents.agy)).toMatchObject({
        starts: 1, sends: 1, fresh: 1, instruction: 1, memory: 1, foreign: 0, digest: 1, A: 0, old: 0, B: 1, images: ["B"],
      })
      await openTab(chat, run)
      await page.waitForTimeout(record ? 1000 : 400)
      const original = await input(chat).isVisible() ? await draft(chat) : null
      log(path + " original", { original, same: await tabId(chat) === run, ...receivedBoth(agents) })
      await page.screenshot({ path: prefix + path + "-return.png" })
      if (available) expect(original).toEqual(retained)
      expect(await tabId(chat)).toBe(run)
    } finally {
      if (video && closed) {
        video.stdin.end("q")
        expect((await closed)[0]).toBe(0)
      }
    }
  })
}

async function closePane(page: Page, index: number, mode = "ordinary") {
  const count = await panes(page).count()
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
  await expect(panes(page)).toHaveCount(count - 1)
  await page.waitForTimeout(400)
}

for (const mode of ["ordinary", "forced"]) {
  const sides: Side[] = mode === "ordinary" ? ["B", "A"] : ["B"]
  for (const side of sides) test(mode + " split: keep image from " + side, async ({ obsidian: { page }, home }) => {
    const agents = await setup(page, home!)
    if (mode === "forced") await forceSplit(page)
    else expect(await ordinary(page)).toBe(true)
    const key = mode + "-" + side
    await measureTabs(page, key)
    const i = side === "B" ? 1 : 0
    const source = paneChat(page, i)
    await choose(source, "Claude")
    const id = (await tabId(source))!
    if (side === "A") await pick(source)
    await attach(source, side)
    await page.screenshot({ path: prefix + key + "-before-close.png" })
    await closePane(page, i, mode)
    const first = await saved(page)
    const chat = paneChat(page, 0)
    await choose(chat, "Antigravity")
    const next = (await tabId(chat))!
    expect(await draft(chat)).toEqual(empty)
    await closePane(page, 0, mode)
    const second = await saved(page)
    await openCenter(page)
    await expect(course(page)).toHaveCount(1)
    await expect(active(chat)).toBeVisible()
    const ids = await chat.locator(".ai-chat__tab").evaluateAll(nodes => nodes.map(n => n.getAttribute("data-chat")))
    log(key + " saved lists", { id, next, first, second, ids, selected: await tabId(chat), ...receivedBoth(agents) })
    await page.screenshot({ path: prefix + key + "-reopened.png" })
    expect(first.ids).toEqual([id])
    expect(await tabId(chat)).toBe(next)
    expect(await draft(chat)).toEqual(empty)
    if (after) {
      expect(ids).toEqual([id, next])
      expect(second.ids).toEqual(ids)
      await openTab(chat, id)
      await expect(attachments(chat)).toHaveAttribute("alt", side + ".png")
      log(key + " back", { id: await tabId(chat), draft: await draft(chat), label: await label(chat) })
      await page.screenshot({ path: prefix + key + "-back.png" })
      if (side === "A") await expect(trigger(chat)).toHaveAttribute("aria-label", model)
      await openTab(chat, next)
      expect(await draft(chat)).toEqual(empty)
    } else expect(ids).toEqual([next])
    await choose(chat, "Claude")
    expect(await tabId(chat)).not.toBe(id)
    expect(await draft(chat)).toEqual(empty)
    await input(chat).press("Enter")
    await page.waitForTimeout(750)
    log(key + " fresh Enter", { saved: await saved(page), ...receivedBoth(agents) })
    for (const r of Object.values(receivedBoth(agents))) expect(r).toMatchObject({ starts: 0, sends: 0 })
  })
}

if (after) test("ordinary shared ID: explicit tab close survives stale selection and exit", async ({ obsidian: { page }, home }) => {
  const agents = await setup(page, home!)
  await page.setViewportSize({ width: 3200, height: 900 })
  const a = paneChat(page, 0)
  await choose(a, "Claude")
  const keep = (await tabId(a))!
  await choose(a, "Claude")
  const shared = (await tabId(a))!
  expect(await ordinary(page)).toBe(true)
  const b = paneChat(page, 1)
  expect(await tabId(b)).toBe(shared)
  await openTab(a, keep)
  await pick(b)
  log("shared before close", { keep, shared, a: await tabId(a), b: await tabId(b), saved: await saved(page) })
  await active(b).hover()
  await active(b).getByRole("button", { name: "Close" }).click()
  await expect(active(b)).toHaveAttribute("data-chat", keep)
  await openTab(a, shared)
  await pick(a)
  log("shared stale selection", { saved: await saved(page), a: await tabId(a), b: await tabId(b) })
  await closePane(page, 1)
  await closePane(page, 0)
  await openCenter(page)
  await expect(active(a)).toBeVisible()
  const final = await saved(page)
  log("shared restored", { final, selected: await tabId(a), ...receivedBoth(agents) })
  await page.screenshot({ path: prefix + "shared-restored.png" })
  expect(final.ids).toEqual([keep])
  expect(final.active).toBe(keep)
  expect(final.blanks?.[shared]).toBeUndefined()
  expect(await tabId(a)).toBe(keep)
  await expect(a.locator(".ai-chat__tab")).toHaveCount(1)
  for (const r of Object.values(receivedBoth(agents))) expect(r).toMatchObject({ starts: 0, sends: 0 })
})
