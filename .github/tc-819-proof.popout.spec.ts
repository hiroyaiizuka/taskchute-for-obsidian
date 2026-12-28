import { spawn } from "node:child_process"
import { once } from "node:events"
import { appendFileSync, copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { enableAiTasks, PLUGIN_ID } from "../../helpers/aiTask"
import { botView, makeBot } from "../../helpers/bots"
import { writeFakeAgent } from "../../helpers/fakeAgent"

const fixed = process.env.EDITION === "after"
const routes = fixed ? ["popout", "central", "same", "move", "restore", "fresh"] : ["popout", "same"]

for (const route of routes) test("Bot terminal first display " + route, async ({ obsidian: { page }, home }) => {
  const prefix = process.env.PROOF + "/" + process.env.EDITION + "-" + route
  const oldFailure = !fixed && route === "popout"
  const fromPop = ["popout", "central", "fresh"].includes(route)
  const log = (step: string, data: object) =>
    appendFileSync(prefix + ".jsonl", JSON.stringify({ step, at: Date.now(), ...data }) + "\n")
  test.setTimeout(100_000)
  const gently = expect.configure({ soft: true })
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
  await page.setViewportSize({ width: route === "central" ? 3200 : 1920, height: 900 })
  const right = page.locator(".mod-right-split .ai-chat")
  if (route !== "fresh") {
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
  if (route !== "fresh") await resize(360)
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
  const header = page.locator(".workspace-tab-header", { hasText: "Command center" })
  if (route === "central") {
    await header.click({ button: "right" })
    await page.locator(".menu .menu-item", { hasText: /Split right/i }).first().click()
    await expect(botView(page).locator("[data-bot].is-shown")).toHaveCount(2)
  }
  const move = async () => {
    await header.last().click({ button: "right" })
    const item = page.locator(".menu:visible .menu-item:visible", { hasText: /\bmove\b.*\bnew window/i }).first()
    const [pop] = await Promise.all([page.context().waitForEvent("page", { timeout: 15000 }), item.click()])
    await expect(botView(pop).locator(".ai-chat")).toBeVisible()
    log("moved via tab menu", { botId: await owner(pop), centers: await botView(page).count() })
    expect(await owner(pop)).toBe(botId)
    await expect(botView(page)).toHaveCount(route === "central" ? 1 : 0)
    return pop
  }
  let pop = fromPop ? await move() : null
  const source = pop ?? page
  if (pop) {
    await pop.bringToFront()
    await pop.setViewportSize({ width: 1440, height: 900 })
  }
  const sourceChat = botView(source).locator(".ai-chat")
  const shell = (root: Locator) => root.locator(".ai-chat__terminal:not(.is-hidden)")
  const observe = async (step: string) => {
    const live = pop && !pop.isClosed() ? pop : null
    const notices = /Opened the bot terminal in the main window|No safe place to show this terminal/i
    const seen = async (p: Page) => p.locator(".notice", { hasText: notices }).allTextContents()
    const data = { runs: await runs(), main: await shell(bot).count(), side: await shell(right).count(),
      separate: live ? await shell(botView(live)).count() : 0, notices: [...await seen(page), ...(live ? await seen(live) : [])] }
    log(step, data)
    return data
  }
  const checkOpening = async (where: "main" | "side" | "separate", step: string) => {
    const pane = where === "side" ? shell(right) : where === "main" ? shell(bot) : shell(botView(pop!))
    const visible = await pane.waitFor({ state: "visible", timeout: 2500 }).then(() => true, () => false)
    const current = await observe(step)
    await page.screenshot({ path: prefix + "-" + step + "-main.png" })
    if (pop) await pop.screenshot({ path: prefix + "-" + step + "-pop.png" })
    expect(visible).toBe(true)
    expect.soft(current).toMatchObject({ main: +(where === "main"), side: +(where === "side"), separate: +(where === "separate") })
    if (pop && fixed) expect.soft(current.notices.join(" ")).toContain("Opened the bot terminal in the main window")
    if (where === "main") expect.soft(await owner(page)).toBe(botId)
    return pane
  }
  expect(await runs()).toHaveLength(0)
  await sourceChat.getByRole("button", { name: "New chat or terminal" }).click()
  const choice = source.locator(".menu .menu-item", { hasText: "New terminal" })
  await choice.hover()
  await source.screenshot({ path: prefix + "-plus.png" })
  log("choose new terminal", { botId, pop: !!pop, rightVisible: await right.isVisible() })
  const video = fixed && route === "popout" && process.env.PROOF_VIDEO === "1"
    ? spawn("ffmpeg", ["-loglevel", "error", "-f", "x11grab", "-draw_mouse", "1",
      "-framerate", "10", "-video_size", "1920x1080", "-i", process.env.DISPLAY + "+0,0",
      "-c:v", "libx264", "-preset", "ultrafast", "-crf", "14", "-pix_fmt", "yuv420p", prefix + ".mp4"],
      { stdio: ["pipe", "ignore", "inherit"] }) : null
  const recorded = video && once(video, "close")
  let origin: Locator
  try {
    if (video) await page.waitForTimeout(800)
    await choice.click()
    origin = await checkOpening(!fromPop || route === "central" ? "main" : fixed ? "side" : "separate", "created")
    if (video) await page.waitForTimeout(1600)
  } finally {
    if (video) {
      video.stdin.end("q")
      await recorded
    }
  }
  await expect(origin.locator(".xterm-rows")).toContainText("Sample $", { timeout: 20000 })
  const [run] = await runs()
  const id = run.id
  const checkRun = async (step: string) => {
    const current = await runs()
    log(step, { runs: current })
    expect.soft(current).toEqual([{ id, session: id, bot: botId, mode: "terminal", status: "running" }])
  }
  await checkRun("first run")
  const tab = right.locator('.ai-chat__open-tab[data-tab="' + id + '"]')
  await expect(tab).toHaveCount(1)
  if (route === "fresh") await resize(360)
  await origin.page().bringToFront()
  await origin.locator(".xterm-screen").click()
  const originalNode = await origin.elementHandle()
  await origin.page().keyboard.type("saved=$$; python3 ~/probe.py $$\n")
  await expect.poll(sample, { timeout: 10000 }).toBeTruthy()
  const shellPid = sample().shellPid
  log("started", { id, shellPid })
  const snapshot = async (pane: Locator, step: string, png = false) => {
    const state = await page.evaluate(([pluginId, runId]) => {
      type Chat = { terminals: Map<string, { adapter: { snapshotText(): string } }> }
      type View = Partial<Chat> & { chat?: Chat }
      const ws = window.app.workspace as unknown as { getLeavesOfType(name: string): { view: View }[] }
      const plugin = window.app.plugins.plugins[pluginId] as {
        aiTaskManager: { runs: Map<string, { terminalListeners: Set<unknown>; terminalData: { chunks: string[] } }> }
      }
      const run = plugin.aiTaskManager.runs.get(runId)
      const views = [...ws.getLeavesOfType("taskchute-ai-chat"), ...ws.getLeavesOfType("taskchute-bot")]
      const adapter = views.map(({ view }) => (view.chat ?? view).terminals?.get(runId)?.adapter).find(Boolean)
      const marks = (s?: string) => s === undefined ? null :
        s.match(/ORIGIN-147|RECEIVED-258|RESIZED-369|SAME_419|(?:FIRST|MOVED|WIDE)-[1-4]/g) ?? []
      return { managerAt: Date.now(), subscriptions: run?.terminalListeners.size, manager: marks(run?.terminalData?.chunks.join("")),
        buffer: marks(adapter?.snapshotText()) }
    }, [PLUGIN_ID, id!])
    const view = await pane.evaluate(el => {
      const rows = el.querySelector(".xterm-rows")?.textContent ?? ""
      return { domAt: Date.now(), drawn: rows.match(/ORIGIN-147|RECEIVED-258|RESIZED-369|SAME_419|(?:FIRST|MOVED|WIDE)-[1-4]/g) ?? [],
        grid: el.querySelector(".xterm-screen")?.getBoundingClientRect().width,
        width: el.getBoundingClientRect().width, focused: !!el.querySelector("textarea:focus") }
    })
    const data = { ...sample(), ...state, ...view }
    log(step, data)
    expect.soft(data).toMatchObject({ sameShell: true, shellPid, subscriptions: 1 })
    if (png) await pane.page().screenshot({ clip: (await pane.boundingBox())!, path: prefix + "-" + step + ".png" })
    return data
  }
  const press = async (pane: Locator, keys: string) => {
    await pane.page().keyboard.type(keys.slice(-1))
    await gently.poll(() => sample()?.keys, { timeout: 3000 }).toBe(keys)
    await gently.poll(() => sample()?.answers, { timeout: 3000 }).toBe(keys.length)
    await page.waitForTimeout(400)
    expect.soft(sample()).toMatchObject({ keys, answers: keys.length })
  }
  const burst = async (pane: Locator, name: string) => {
    // The probe sees a flag in its own home. No window input during the four writes.
    writeFileSync(home + "/" + name, "go")
    const start = Date.now()
    for (const ms of [300, 900, 1500, 2100, 2800, 4000]) {
      await page.waitForTimeout(Math.max(0, start + ms - Date.now()))
      await snapshot(pane, name + "-" + ms)
    }
    const last = await snapshot(pane, name + "-idle", true)
    const expected = [1, 2, 3, 4].map(n => name + "-" + n)
    for (const source of [Object.keys(last.emitted), last.manager, last.buffer]) {
      expect.soft(source, name + " before click").toEqual(expect.arrayContaining(expected))
    }
    if (oldFailure && name !== "FIRST") {
      expect.soft(last.drawn.filter((mark: string) => mark.startsWith(name + "-"))).toHaveLength(0)
    } else expect.soft(last.drawn).toEqual(expect.arrayContaining(expected))
    return last
  }
  const click = async (pane: Locator, name: string) => {
    await pane.locator(".xterm-screen").click()
    await page.waitForTimeout(900)
    return snapshot(pane, name + "-clicked", true)
  }
  await press(origin, "a")
  const first = await burst(origin, "FIRST")
  expect.soft(first.drawn).toContain("ORIGIN-147")
  if (route === "restore") {
    await page.evaluate(() => (window.app.workspace as unknown as { saveLayout(): Promise<void> }).saveLayout())
    await page.waitForTimeout(1000)
    await page.addInitScript(() => document.addEventListener("focusin", event => {
      if ((event.target as Element)?.closest?.(".xterm")) performance.mark("focus819")
    }, true))
    await page.reload()
    await page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, { timeout: 60_000 })
    await enableAiTasks(page, agent.cli)
    await expect(tab).toBeVisible({ timeout: 20000 })
    const restored = botView(page).locator('.ai-chat__tab[data-chat="' + id + '"]')
    await expect(restored).toHaveCount(1)
    await checkRun("real reload")
    const focus = await page.evaluate(() => performance.getEntriesByName("focus819").length)
    const screens = await page.locator(".ai-chat__terminal").count()
    log("before first selection", { focus, screens, probe: sample() })
    expect.soft({ focus, screens }).toEqual({ focus: 0, screens: 0 })
    await page.screenshot({ path: prefix + "-reload.png" })
    await resize(360)
    pop = await move()
    await pop.bringToFront()
    await pop.setViewportSize({ width: 1440, height: 900 })
    const existing = botView(pop).locator('.ai-chat__tab[data-chat="' + id + '"]')
    await expect(existing).toHaveCount(1)
    log("select restored tab", { id })
    await existing.getByRole("tab").click()
    await checkOpening("side", "restored")
    await checkRun("after first selection")
  }
  if (route === "move") {
    pop = await move()
    await expect(shell(botView(pop))).toBeVisible()
  }
  if (pop) {
    await pop.bringToFront()
    const closed = pop.waitForEvent("close", { timeout: 12000 })
    log("titlebar close", { id, displayedInPop: await shell(botView(pop)).isVisible() })
    await pop.locator(".titlebar-button.mod-close:visible").first().click()
    await closed
    expect(pop.isClosed()).toBe(true)
    await page.bringToFront()
    await observe("after titlebar close")
  }
  await expect(right).toBeVisible()
  await expect(tab).toHaveCount(1)
  await checkRun("before continuation")
  const moved = shell(right)
  const continuing = await moved.isVisible() && await tab.evaluate(el => el.classList.contains("is-active"))
  log("right continuation", { id, continuing, clickTab: !continuing })
  if (!continuing) await tab.getByRole("tab").click()
  await expect(moved).toBeVisible()
  await expect(tab).toHaveClass(/is-active/)
  const sameNode = await moved.evaluate((el, first) => first === el, originalNode).catch(() => null)
  log("selected run", { id: await tab.getAttribute("data-tab"), sameNode })
  await page.waitForTimeout(750)
  const selected = await snapshot(moved, "selected", true)
  expect.soft(selected.drawn).toContain("ORIGIN-147")
  const narrow = await burst(moved, "MOVED")
  await page.waitForTimeout(900)
  if (!narrow.focused) {
    log("activate right tab for keyboard after idle evidence", {})
    await tab.getByRole("tab").click()
  }
  await expect(moved.locator("textarea:focus")).toHaveCount(1)
  await press(moved, "ab")
  const received = await snapshot(moved, "received", true)
  expect.soft(received.drawn.includes("RECEIVED-258")).toBe(!oldFailure)
  log("before resize", {})
  await resize(540)
  await gently.poll(() => sample().cols, { timeout: 4000 }).toBeGreaterThan(narrow.cols)
  const wide = await burst(moved, "WIDE")
  expect.soft(wide.grid).toBeGreaterThan(narrow.grid)
  expect.soft(wide.cols).toBeGreaterThan(narrow.cols)
  await page.waitForTimeout(900)
  await press(moved, "abc")
  const resized = await snapshot(moved, "resized", true)
  expect.soft(resized.drawn.includes("RESIZED-369")).toBe(!oldFailure)
  await page.keyboard.type("q")
  await page.waitForTimeout(500)
  await page.keyboard.type('test "$saved" = "$$" && echo SAME_$((400+19)) | tee ~/alive\n')
  await page.waitForTimeout(3000)
  const alive = existsSync(home + "/alive") && readFileSync(home + "/alive", "utf8").trim() === "SAME_419"
  const final = await snapshot(moved, "shell-idle", true)
  log("before terminal click", {})
  const after = await click(moved, "shell")
  log("end", { alive, ai: agent.starts().length })
  const critical = ["ORIGIN-147", "RECEIVED-258", "RESIZED-369", "SAME_419"]
  for (const source of [final.manager, final.buffer, after.drawn]) {
    expect.soft(source).toEqual(expect.arrayContaining(critical))
  }
  expect.soft(final.drawn.includes("SAME_419")).toBe(!oldFailure)
  if (!oldFailure) expect.soft(final.drawn).toEqual(expect.arrayContaining(critical))
  expect.soft(after).toMatchObject({ keys: "abc", answers: 3 })
  await checkRun("still running after window transfer")
  const starts = readFileSync(home + "/starts", "utf8").trim().split("\n")
  log("verdict", { starts, shellPid, alive, oldFailure, finalVisible: final.drawn.includes("SAME_419"),
    moved: narrow.drawn.filter((mark: string) => mark.startsWith("MOVED-")).length,
    wide: wide.drawn.filter((mark: string) => mark.startsWith("WIDE-")).length })
  expect.soft(starts).toEqual([String(shellPid)])
  expect.soft({ alive, ai: agent.starts().length }).toEqual({ alive: true, ai: 0 })
  await page.keyboard.type("sleep 60\n")
  await expect(tab).toContainText("sleep", { timeout: 15000 })
  await tab.hover()
  await tab.locator(".ai-chat__open-tab-close").click()
  const stop = page.locator(".taskchute-confirm-modal").getByRole("button", { name: "Stop and close" })
  await expect(stop).toBeVisible()
  await page.screenshot({ path: prefix + "-stop.png" })
  await stop.click()
  await expect(tab).toHaveCount(0, { timeout: 15000 })
  await expect.poll(async () => (await runs()).filter(r => r.status === "running" || r.status === "stopping")).toHaveLength(0)
  await observe("terminal tab closed")
})
