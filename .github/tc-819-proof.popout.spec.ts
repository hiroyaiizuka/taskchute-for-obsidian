import { appendFileSync, copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import type { Locator } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { enableAiTasks, PLUGIN_ID } from "../../helpers/aiTask"
import { botView, makeBot } from "../../helpers/bots"
import { writeFakeAgent } from "../../helpers/fakeAgent"

for (const mode of ["same", "popout"]) test(mode + " window continuous output before and after moving", async ({ obsidian: { page }, home }) => {
  const prefix = "evidence/" + process.env.EDITION + "-" + mode
  const log = (step: string, data: object) =>
    appendFileSync(prefix + ".jsonl", JSON.stringify({ step, at: Date.now(), ...data }) + "\n")
  test.setTimeout(100_000)
  const gently = expect.configure({ soft: true })
  if (!home) throw Error("Missing isolated home")
  writeFileSync(home + "/.bash_profile", "PS1='Sample $ '\n")
  copyFileSync(".github/tc-819-proof.popout.py", home + "/probe.py")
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
  const resize = async (width: number) => {
    await page.evaluate(size => {
      const ws = window.app.workspace as unknown as { rightSplit: { setSize(px: number): void } }
      ws.rightSplit.setSize(size)
    }, width)
    await expect(right).toHaveCSS("width", width + "px")
  }
  await resize(360)
  let pop = page
  if (mode === "popout") {
    const opened = page.context().waitForEvent("page", { timeout: 15000 }).catch(() => null)
    await page.evaluate(async () => {
      const ws = window.app.workspace as unknown as {
        getLeavesOfType(name: string): object[]
        moveLeafToPopout(leaf: object, options: object): Promise<void>
      }
      await ws.moveLeafToPopout(ws.getLeavesOfType("taskchute-bot")[0], { size: { width: 1440, height: 900 } })
    })
    const windowPage = await opened
    if (!windowPage) throw Error("No separate window was detected")
    pop = windowPage
    await pop.bringToFront()
    await pop.setViewportSize({ width: 1440, height: 900 })
  }
  const bot = botView(pop).locator(".ai-chat")
  await expect(bot).toBeVisible()
  if (mode === "popout") await expect(botView(page)).toHaveCount(0)
  await expect(right).toBeVisible()
  log("opened", { method: mode === "popout" ? "moveLeafToPopout" : "same window", rightVisible: await right.isVisible() })
  await bot.getByRole("button", { name: "New chat or terminal" }).click()
  await pop.locator(".menu .menu-item", { hasText: "New terminal" }).click()
  const shell = (root: Locator) => root.locator(".ai-chat__terminal:not(.is-hidden)")
  const origin = shell(bot)
  await expect(origin.locator(".xterm-rows")).toContainText("Sample $", { timeout: 20000 })
  const id = await bot.locator(".ai-chat__tab.is-active").getAttribute("data-chat")
  expect(id).toBeTruthy()
  const tab = right.locator('.ai-chat__open-tab[data-tab="' + id + '"]')
  await expect(tab).toHaveCount(1)
  await origin.locator(".xterm-screen").click()
  await pop.keyboard.type("saved=$$; python3 ~/probe.py $$\n")
  await expect.poll(sample).toBeTruthy()
  const shellPid = sample().shellPid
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
      return { subscriptions: run?.terminalListeners.size, manager: marks(run?.terminalData?.chunks.join("")),
        buffer: marks(adapter?.snapshotText()) }
    }, [PLUGIN_ID, id!])
    const view = await pane.evaluate(el => {
      const rows = el.querySelector(".xterm-rows")?.textContent ?? ""
      return { drawn: rows.match(/ORIGIN-147|RECEIVED-258|RESIZED-369|SAME_419|(?:FIRST|MOVED|WIDE)-[1-4]/g) ?? [],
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
    for (const source of [Object.keys(last.emitted), last.manager, last.buffer, last.drawn]) {
      expect.soft(source, name + " before click").toEqual(expect.arrayContaining(expected))
    }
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
  if (mode === "popout") {
    const closed = pop.waitForEvent("close", { timeout: 12000 })
    await pop.locator(".titlebar-button.mod-close:visible").first().click()
    await closed
    await page.bringToFront()
    log("titlebar click", { closed: pop.isClosed() })
  }
  await expect(right).toBeVisible()
  await tab.getByRole("tab").click()
  const moved = shell(right)
  await expect(moved).toBeVisible()
  await page.waitForTimeout(750)
  const selected = await snapshot(moved, "selected", true)
  expect.soft(selected.drawn).toContain("ORIGIN-147")
  const frames = await page.evaluate(() =>
    performance.getEntriesByName("tc819-visible-frame").map(entry => (entry as PerformanceMark).detail))
  log("visible frame", { frames })
  if (mode === "popout" && process.env.EDITION === "after") {
    expect.soft(frames).toHaveLength(1)
    expect.soft(frames[0]?.width).toBeGreaterThan(0)
    expect.soft(frames[0]?.height).toBeGreaterThan(0)
  } else expect.soft(frames).toEqual([])
  const narrow = await burst(moved, "MOVED")
  await page.waitForTimeout(900)
  await press(moved, "ab")
  const received = await snapshot(moved, "received", true)
  expect.soft(received.drawn).toContain("RECEIVED-258")
  await resize(540)
  await gently.poll(() => sample().cols, { timeout: 4000 }).toBeGreaterThan(narrow.cols)
  const wide = await burst(moved, "WIDE")
  expect.soft(wide.grid).toBeGreaterThan(narrow.grid)
  expect.soft(wide.cols).toBeGreaterThan(narrow.cols)
  await page.waitForTimeout(900)
  await press(moved, "abc")
  const resized = await snapshot(moved, "resized", true)
  expect.soft(resized.drawn).toContain("RESIZED-369")
  await page.keyboard.type("q")
  await page.waitForTimeout(500)
  await page.keyboard.type('test "$saved" = "$$" && echo SAME_$((400+19)) | tee ~/alive\n')
  await page.waitForTimeout(3000)
  const alive = existsSync(home + "/alive") && readFileSync(home + "/alive", "utf8").trim() === "SAME_419"
  const final = await snapshot(moved, "shell-idle", true)
  const after = await click(moved, "shell")
  log("end", { alive, ai: agent.starts().length })
  expect.soft(final.drawn).toContain("SAME_419")
  expect.soft(after.drawn).toContain("SAME_419")
  expect.soft(after).toMatchObject({ keys: "abc", answers: 3 })
  expect({ alive, ai: agent.starts().length }).toEqual({ alive: true, ai: 0 })
})
