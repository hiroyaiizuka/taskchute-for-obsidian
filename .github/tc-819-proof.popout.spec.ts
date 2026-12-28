import { appendFileSync, copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { enableAiTasks, PLUGIN_ID } from "../../helpers/aiTask"
import { botView, makeBot } from "../../helpers/bots"
import { writeFakeAgent } from "../../helpers/fakeAgent"

const fixed = process.env.EDITION === "after"
const routes = ["terminal", "chat"]
if (fixed) routes.push("cancel-background", "elsewhere", "restore", "restore-owner")

for (const route of routes) test("Bot terminal adjacent " + route, async ({ obsidian: { page }, home }) => {
  const prefix = process.env.PROOF + "/" + process.env.EDITION + "-" + route
  const center = route === "elsewhere" || route === "restore-owner"
  const cancel = route === "cancel-background"
  const log = (step: string, data: object) =>
    appendFileSync(prefix + ".jsonl", JSON.stringify({ step, at: Date.now(), ...data }) + "\n")
  test.setTimeout(100_000)
  if (!home) throw Error("Missing isolated home")
  writeFileSync(home + "/.bash_profile", "case $- in *i*) echo $$ >> ~/starts;; esac\nPS1='Sample $ '\n")
  copyFileSync(process.env.PROOF + "/../.github/tc-819-proof.popout.py", home + "/probe.py")
  const file = home + "/probe.jsonl"
  const sample = () => {
    const last = existsSync(file) && readFileSync(file, "utf8").split("\n").at(-2)
    return last ? JSON.parse(last) : null
  }
  const agent = writeFakeAgent(home)
  await enableAiTasks(page, agent.cli)
  await makeBot(page)
  await page.setViewportSize({ width: 1920, height: 900 })
  const right = page.locator(".mod-right-split .ai-chat")
  const openRight = async () => {
    // Opening this leaf alone tests passive restoration, without a command selecting the list.
    if (route !== "restore-owner") {
      await page.keyboard.press("Control+p")
      const input = page.locator(".prompt-input:visible").first()
      if (await input.waitFor({ state: "visible", timeout: 2000 }).then(() => true, () => false)) {
        await input.fill("Open AI chats")
        const item = page.locator(".suggestion-item:visible", { hasText: /Open AI chats/i }).first()
        if (await item.waitFor({ state: "visible", timeout: 2500 }).then(() => true, () => false)) {
          await item.click()
          await expect(right).toBeVisible()
          log("command palette", {})
          return
        }
      }
      await page.keyboard.press("Escape")
    }
    log("workspace sidebar fixture", {})
    await page.evaluate(async () => {
      const ws = window.app.workspace as unknown as {
        getRightLeaf(split: boolean): { setViewState(state: object): Promise<void> }
        revealLeaf(leaf: object): Promise<void>
      }
      const leaf = ws.getRightLeaf(false)
      await leaf.setViewState({ type: "taskchute-ai-chat", active: true })
      await ws.revealLeaf(leaf)
    })
    await expect(right).toBeVisible()
  }
  const resize = async (width: number) => {
    await page.evaluate(size => {
      const ws = window.app.workspace as unknown as { rightSplit: { setSize(px: number): void } }
      ws.rightSplit.setSize(size)
    }, width)
    await expect(right).toHaveCSS("width", width + "px")
  }
  if (route !== "restore-owner") {
    await openRight()
    await resize(460)
  }
  const bot = botView(page).locator(".ai-chat")
  const owner = (p: Page) => botView(p).locator("[data-bot].is-shown").first().getAttribute("data-bot")
  const botId = await owner(page)
  expect(botId).toBeTruthy()
  const runs = () => page.evaluate(pluginId => {
    type Run = { id: string; host: string; mode: string; status: string; terminalSessionId: string; terminalBotId: string }
    const plugin = window.app.plugins.plugins[pluginId] as { aiTaskManager: { getRuns(): Run[] } }
    return plugin.aiTaskManager.getRuns().filter(r => r.host === "shell")
      .map(r => ({ id: r.id, session: r.terminalSessionId, bot: r.terminalBotId, mode: r.mode, status: r.status }))
  }, PLUGIN_ID)
  const pane = (where: Locator) => where.locator(".ai-chat__terminal:not(.is-hidden)")
  const tab = (id: string) => right.locator('.ai-chat__open-tab[data-tab="' + id + '"]')
  const current = right.locator(".ai-chat__open-tab.is-active")
  const starts = () => readFileSync(home + "/starts", "utf8").trim().split("\n")
  const shot = (step: string) => page.screenshot({ path: prefix + "-" + step + ".png" })
  const observe = async (step: string) => {
    const state = await page.evaluate(() => {
      const side = document.querySelector(".mod-right-split .ai-chat")
      const ws = window.app.workspace as unknown as { getLeavesOfType(type: string): { view: { conversation?: unknown } }[] }
      return {
        tabs: Array.from(side?.querySelectorAll(".ai-chat__open-tab") ?? [], el => el.getAttribute("data-tab")),
        selected: side?.querySelector(".ai-chat__open-tab.is-active")?.getAttribute("data-tab") ?? null,
        list: !!side?.querySelector(".ai-chat__back.is-active") && !!side.querySelector(".ai-chat__list")?.getClientRects().length,
        chat: !!ws.getLeavesOfType("taskchute-ai-chat")[0]?.view.conversation,
        focusEvents: performance.getEntriesByName("focus819").length,
        screens: document.querySelectorAll(".ai-chat__terminal").length,
      }
    })
    const data = { ...state, runs: await runs(), main: await pane(bot).isVisible(), side: await pane(right).isVisible(),
      ai: agent.starts().length }
    log(step, data)
    return data
  }
  const create = async () => {
    const known = (await runs()).map(run => run.id)
    await bot.getByRole("button", { name: "New chat or terminal" }).click()
    await page.locator(".menu .menu-item", { hasText: "New terminal" }).click()
    await expect(pane(bot).locator(".xterm-rows")).toContainText("Sample $", { timeout: 20000 })
    const created = (await runs()).filter(run => !known.includes(run.id))
    expect(created).toHaveLength(1)
    const id = created[0].id
    expect(created[0]).toEqual({ id, session: id, bot: botId, mode: "terminal", status: "running" })
    await observe("Bot plus / New terminal")
    if (!center) {
      await tab(id).getByRole("tab").click()
      await expect(tab(id)).toHaveClass(/is-active/)
      await expect(pane(right).locator(".xterm-rows")).toContainText("Sample $")
      const side = await observe("select on right")
      expect(side.tabs).toEqual([...known, id])
      expect(side.chat).toBe(false)
    }
    return id
  }
  const close = async (id: string) => {
    await tab(id).hover()
    await shot("close-" + id.replace(/:/g, "-"))
    log("press tab close", { id })
    await tab(id).locator(".ai-chat__open-tab-close").click()
  }
  expect(await runs()).toHaveLength(0)
  const first = await create()
  const id = cancel ? await create() : first
  const origin = pane(center ? bot : right)
  const screen = await origin.locator(".xterm").elementHandle()
  const listener = await page.evaluateHandle(([pluginId, runId]) => {
    const plugin = window.app.plugins.plugins[pluginId] as { aiTaskManager: { runs: Map<string, { terminalListeners: Set<unknown> }> } }
    return [...plugin.aiTaskManager.runs.get(runId)!.terminalListeners][0]
  }, [PLUGIN_ID, id])
  await origin.locator(".xterm-screen").click()
  await page.keyboard.type("python3 ~/probe.py $$\n")
  await expect.poll(sample, { timeout: 10000 }).toBeTruthy()
  await expect(origin.locator(".xterm-rows")).toContainText("ORIGIN-147")
  const shellPid = sample().shellPid
  const focusLog = () => document.addEventListener("focusin", event => {
    if ((event.target as Element)?.closest?.(".xterm")) performance.mark("focus819")
  }, true)
  await page.evaluate(focusLog)
  const snapshot = async (step: string) => {
    const state = await page.evaluate(({ pluginId, runId, original }) => {
      type Chat = { terminals: Map<string, { adapter: { snapshotText(): string } }> }
      type View = Partial<Chat> & { chat?: Chat }
      const ws = window.app.workspace as unknown as { getLeavesOfType(name: string): { view: View }[] }
      const plugin = window.app.plugins.plugins[pluginId] as {
        aiTaskManager: { runs: Map<string, { terminalListeners: Set<unknown>; terminalData: { chunks: string[] } }> }
      }
      const run = plugin.aiTaskManager.runs.get(runId)
      const views = [...ws.getLeavesOfType("taskchute-ai-chat"), ...ws.getLeavesOfType("taskchute-bot")]
      const adapter = views.map(({ view }) => (view.chat ?? view).terminals?.get(runId)?.adapter).find(Boolean)
      const marks = (s?: string) => s === undefined ? null : s.match(/ORIGIN-147|RECEIVED-258|FIRST-[1-4]/g) ?? []
      return { managerAt: Date.now(), subscriptions: run?.terminalListeners.size, sameListener: run?.terminalListeners.has(original),
        manager: marks(run?.terminalData?.chunks.join("")), buffer: marks(adapter?.snapshotText()) }
    }, { pluginId: PLUGIN_ID, runId: id, original: listener })
    const view = await screen.evaluate(el => ({
      domAt: Date.now(), connected: el.isConnected, visible: !!el.getClientRects().length,
      inRight: !!el.closest(".mod-right-split"), focused: !!el.querySelector("textarea:focus"),
      drawn: el.querySelector(".xterm-rows")?.textContent?.match(/ORIGIN-147|RECEIVED-258|FIRST-[1-4]/g) ?? [],
    }))
    const data = { ...sample(), ...state, ...view, starts: starts() }
    log(step, data)
    expect.soft(data).toMatchObject({ sameShell: true, shellPid, subscriptions: 1, sameListener: true, connected: true, inRight: !center })
    return data
  }
  log("probe ready", { id, shellPid })
  const initial = await snapshot("history")
  expect(initial).toMatchObject({ receivedBytes: 0, visible: true })
  expect(initial.starts[cancel ? 1 : 0]).toBe(String(shellPid))
  await shot("history")
  if (route === "restore") {
    await page.evaluate(() => (window.app.workspace as unknown as { saveLayout(): Promise<void> }).saveLayout())
    await page.waitForTimeout(1000)
    await page.addInitScript(focusLog)
    await page.reload()
    await page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, { timeout: 60_000 })
    await enableAiTasks(page, agent.cli)
    await expect(tab(id)).toBeVisible({ timeout: 20000 })
    await page.waitForTimeout(1000)
    writeFileSync(home + "/FIRST", "go")
    await page.waitForTimeout(4000)
    const passive = await observe("real reload before selection")
    await shot("reload")
    log("post reload probe", { probe: sample(), starts: starts() })
    expect(passive).toMatchObject({ focusEvents: 0, screens: 0, ai: 0, side: false, main: false,
      runs: [{ id, session: id, bot: botId, mode: "terminal", status: "running" }] })
    expect(starts()).toEqual([String(shellPid)])
    expect(sample()).toMatchObject({ sameShell: true, shellPid, receivedBytes: 0 })
    expect(Object.keys(sample().emitted)).toEqual(["FIRST-1", "FIRST-2", "FIRST-3", "FIRST-4"])
    return
  }
  if (route === "restore-owner") {
    await openRight()
    await expect(tab(id)).toBeVisible()
    await resize(460)
  } else {
    let closing: string
    if (cancel) {
      await close(id)
      const button = page.locator(".taskchute-confirm-modal").getByRole("button", { name: "Cancel" })
      await expect(button).toBeVisible()
      await shot("confirm")
      await button.click()
      await page.waitForTimeout(500)
      const still = await observe("cancel")
      await shot("cancel")
      expect(still).toMatchObject({ selected: id, tabs: [first, id], side: true })
      expect(still.runs.filter(r => r.status === "running")).toHaveLength(2)
      expect(await snapshot("after cancel")).toMatchObject({ visible: true, receivedBytes: 0 })
      closing = first
    } else if (route === "terminal") {
      closing = await create()
    } else {
      await right.locator(".ai-chat__new").click()
      await page.locator(".menu .menu-item", { hasText: "Claude" }).first().click()
      await expect(current).toHaveAttribute("data-tab", /^new:claude:/)
      closing = (await current.getAttribute("data-tab"))!
    }
    const prior = await observe("before close")
    expect(prior.selected).toBe(cancel ? id : closing)
    expect(prior.tabs).toHaveLength(2)
    expect(prior.tabs).toContain(id)
    expect(prior.chat).toBe(route === "chat" || route === "elsewhere")
    await close(closing)
    await expect(tab(closing)).toHaveCount(0, { timeout: 15000 })
  }

  await page.waitForTimeout(500)
  const result = await observe("after action")
  await shot("result")
  const prior = await snapshot("before idle output")
  expect.soft(prior.receivedBytes).toBe(0)
  const showRight = fixed && !center
  expect.soft(result).toMatchObject({ tabs: [id], selected: showRight ? id : null, list: !showRight,
    side: showRight, main: center, ai: 0, chat: false, screens: 1 })
  expect.soft(result.runs.filter(r => r.status === "running")).toEqual([
    { id, session: id, bot: botId, mode: "terminal", status: "running" },
  ])
  if (center) expect.soft(result.focusEvents).toBe(0)

  // The PTY writes without a click or keyboard event, even when the old version returns to the list.
  const start = Date.now()
  writeFileSync(home + "/FIRST", "go")
  for (const ms of [900, 1500, 2100, 2800]) {
    await page.waitForTimeout(Math.max(0, start + ms - Date.now()))
    await snapshot("idle-" + ms)
  }
  await page.waitForTimeout(Math.max(0, start + 4000 - Date.now()))
  const idle = await snapshot("idle-4000")
  await shot("idle")
  const marks = ["ORIGIN-147", "FIRST-1", "FIRST-2", "FIRST-3", "FIRST-4"]
  expect.soft(idle.manager).toEqual(marks)
  expect.soft(idle.buffer).toEqual(marks)
  expect.soft(idle.visible).toBe(fixed)
  expect.soft(idle.receivedBytes).toBe(0)
  expect.soft(idle.starts).toHaveLength(route === "terminal" || cancel ? 2 : 1)
  if (fixed) expect.soft(idle.drawn).toEqual(marks)
  if (fixed && !center && idle.visible && result.selected === id) {
    if (!idle.focused) {
      log("focus for explicit key only after idle evidence", {})
      await origin.locator(".xterm-screen").click()
    }
    await expect(origin.locator("textarea:focus")).toHaveCount(1)
    await page.keyboard.type("a")
    await expect.poll(() => sample()?.answers, { timeout: 4000 }).toBe(1)
    await page.waitForTimeout(500)
    const reply = await snapshot("explicit input")
    await shot("reply")
    expect(reply).toMatchObject({ keys: "a", answers: 1, otherBytes: 0, visible: true })
    for (const source of [reply.manager, reply.buffer, reply.drawn]) expect.soft(source).toEqual([...marks, "RECEIVED-258"])
  }
  const end = await observe("end")
  expect.soft(end.ai).toBe(0)
  expect.soft(end.runs.filter(r => r.id === id && r.status === "running")).toHaveLength(1)
})
