import { appendFileSync, copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { enableAiTasks, PLUGIN_ID } from "../../helpers/aiTask"
import { botView, makeBot } from "../../helpers/bots"
import { writeFakeAgent } from "../../helpers/fakeAgent"

// Locate call sites in the exact production bundle. The two xterm _innerRefresh
// callers, selection, decorations and the adapter's fit all use the same API.
function frameSites() {
  const lines = readFileSync("tmp/before/main.js", "utf8").split("\n")
  return lines.flatMap((line, i) => [...line.matchAll(/requestAnimationFrame\(/g)].flatMap(({ index }) => {
    const left = line.slice(Math.max(0, index - 180), index)
    const right = line.slice(index, index + 95)
    let issuer: string | undefined
    if (right.includes("_innerRefresh(")) {
      issuer = left.includes("_rowEnd") ? "xterm.refresh" : "xterm.addRefreshCallback"
    } else if (right.includes("postLayoutFitFrame")) issuer = "adapter.fit"
    else if (left.endsWith("_coreBrowserService.window.")) issuer = "xterm.other"
    return issuer ? [{ issuer, line: i + 1, column: index + 1 }] : []
  }))
}

async function observeFrames(page: Page, pop: Page, prefix: string) {
  const browser = page.context().browser()!
  const session = await browser.newBrowserCDPSession()
  const frames = new Map<string, string>()
  const targets = new Map<string, string>()
  const lifecycle: { at: number; frame: string; event: string }[] = []
  const identify = async (win: Page, frame: string) => {
    const cdp = await win.context().newCDPSession(win)
    const { frameTree } = await cdp.send("Page.getFrameTree")
    frames.set(frameTree.frame.id, frame)
    const { targetInfo } = await cdp.send("Target.getTargetInfo")
    targets.set(targetInfo.targetId, frame)
    await cdp.detach()
    win.once("close", () => lifecycle.push({ at: Date.now(), frame, event: "page.close" }))
  }
  await identify(page, "main")
  await identify(pop, "popout")
  session.on("Target.targetDestroyed", ({ targetId }) => {
    const frame = targets.get(targetId)
    if (frame) lifecycle.push({ at: Date.now(), frame, event: "targetDestroyed" })
  })
  await session.send("Target.setDiscoverTargets", { discover: true })
  const clock = await page.context().newCDPSession(page)
  await clock.send("Performance.enable")
  const sites = frameSites()
  const sync = new Map<string, number>()
  const stamps = new Map<string, number>()
  type Point = { lineNumber: number; columnNumber: number; functionName: string; url: string }
  type Entry = { ts: number; name: string; args: { frame?: string; data?: { frame?: string; id?: number; stackTrace?: Point[] } } }
  const events: { us: number; frame: string; id: number; event: string; issuer?: string; line?: number; column?: number }[] = []
  let withoutFrame = 0
  session.on("Tracing.dataCollected", ({ value }) => {
    for (const { ts, name, args } of value as Entry[]) {
      if (name === "tc819-start" || name === "tc819-end") stamps.set(name, ts)
      if (!["RequestAnimationFrame", "FireAnimationFrame", "CancelAnimationFrame", "FrameDeletedInBrowser"].includes(name)) continue
      const data = args?.data
      const frame = frames.get(data?.frame ?? args?.frame ?? "") ?? "unknown"
      if (frame === "unknown") withoutFrame++
      const event = { us: ts, frame, id: data?.id ?? -1, event: name }
      if (name !== "RequestAnimationFrame") {
        events.push(event)
        continue
      }
      const top = data?.stackTrace?.[0]
      const site = top && sites.find(s => Math.abs(s.line - top.lineNumber) <= 5 && Math.abs(s.column - top.columnNumber) <= 2)
      const fromPlugin = top?.url?.includes("taskchute-plus")
      const method = top?.functionName?.split(".").at(-1)
      const match = site && (fromPlugin || method === site.issuer.split(".")[1] ||
        (site.issuer === "adapter.fit" && method === "schedulePostLayoutFit"))
      if (top && (match || (fromPlugin && ["refresh", "addRefreshCallback", "schedulePostLayoutFit"].includes(method ?? "")))) {
        events.push({ ...event, issuer: match ? site.issuer : "plugin.unresolved", line: top.lineNumber, column: top.columnNumber })
      } else events.push({ ...event, issuer: top ? "other" : "missing" })
    }
  })
  const bounds: { offset: number; latency: number }[] = []
  const anchor = async (name: string) => {
    const start = Date.now()
    const { metrics } = await clock.send("Performance.getMetrics")
    const end = Date.now()
    const timestamp = metrics.find(m => m.name === "Timestamp")
    if (timestamp) bounds.push({ offset: (start + end) / 2 - timestamp.value * 1000, latency: end - start })
    sync.set(name, await page.evaluate(label => performance.timeOrigin + performance.mark(label).startTime, name))
  }
  await session.send("Tracing.start", {
    categories: "-*,devtools.timeline,disabled-by-default-devtools.timeline,disabled-by-default-devtools.timeline.stack,blink.user_timing",
    transferMode: "ReportEvents",
  })
  await anchor("tc819-start")
  return async () => {
    await anchor("tc819-end")
    const done = new Promise<boolean>(resolve => session.once("Tracing.tracingComplete", e => resolve(e.dataLossOccurred)))
    await session.send("Tracing.end")
    const lost = await done
    await session.detach()
    await clock.detach()
    const offsets = [...stamps].map(([name, us]) => sync.get(name)! - us / 1000)
    const offset = offsets[0] ?? bounds[0]?.offset
    const key = (e: (typeof events)[number]) => e.frame + "/" + e.id
    const requested = events.filter(e => e.event === "RequestAnimationFrame")
    const tracked = new Set(requested.filter(e => e.issuer !== "other" && e.issuer !== "missing").map(key))
    const timeline = events.filter(e => tracked.has(key(e)) || (e.event === "FrameDeletedInBrowser" && e.frame !== "unknown"))
      .sort((a, b) => a.us - b.us).map(e => ({ ...e, at: offset !== undefined ? Math.round(e.us / 1000 + offset) : null }))
    const report = {
      sites, offsets, bounds, anchors: Object.fromEntries(sync), lost, lifecycle, withoutFrame, totalRequests: requested.length,
      noStack: requested.filter(e => e.issuer === "missing").length, timeline,
    }
    writeFileSync(prefix + "-frames.json", JSON.stringify(report, null, 2))
    return report
  }
}

test("move to the right and wait for refresh before closing the popout", async ({ obsidian: { page }, home }) => {
  const prefix = "evidence/move-first"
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
  const opened = page.context().waitForEvent("page", { timeout: 15000 }).catch(() => null)
  await page.evaluate(async () => {
    const ws = window.app.workspace as unknown as {
      getLeavesOfType(name: string): object[]
      moveLeafToPopout(leaf: object, options: object): Promise<void>
    }
    await ws.moveLeafToPopout(ws.getLeavesOfType("taskchute-bot")[0], { size: { width: 1440, height: 900 } })
  })
  const pop = await opened
  if (!pop) throw Error("No separate window was detected")
  await pop.bringToFront()
  await pop.setViewportSize({ width: 1440, height: 900 })
  const bot = botView(pop).locator(".ai-chat")
  await expect(bot).toBeVisible()
  await expect(botView(page)).toHaveCount(0)
  await expect(right).toBeVisible()
  log("opened", { method: "moveLeafToPopout", rightVisible: await right.isVisible() })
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
  const readTransfer = await observeFrames(page, pop, prefix + "-transfer")
  await press(origin, "a")
  const first = await burst(origin, "FIRST")
  expect.soft(first.drawn).toContain("ORIGIN-147")
  const switching = Date.now()
  await page.bringToFront()
  await expect(right).toBeVisible()
  const selection = Date.now()
  log("before selection", { switching, selection, closed: pop.isClosed() })
  await tab.getByRole("tab").click()
  const moved = shell(right)
  await expect(moved).toBeVisible()
  const transferred = await snapshot(moved, "transferred")
  const refocus = Date.now()
  await pop.bringToFront()
  await page.waitForTimeout(750)
  const ready = await snapshot(moved, "before-close", true)

  // CDP delivers the frame events at trace end. Check them before clicking ×.
  const transfer = await readTransfer()
  const normal = transfer.timeline.filter(e => e.issuer === "xterm.refresh" && e.at !== null && e.at >= switching)
  const fit = transfer.timeline.find(e => e.issuer === "adapter.fit" && e.frame === "main" && e.at !== null && e.at >= selection)
  const executions = normal.map(request => {
    const same = transfer.timeline.filter(e => e.frame === request.frame && e.id === request.id && e.us >= request.us)
    if (same.some(e => e.event === "CancelAnimationFrame")) return undefined
    return same.find(e => e.event === "FireAnimationFrame")
  })
  const drained = executions.every(Boolean) && executions.some((fire, i) =>
    normal[i].at! <= refocus && fire && (fit ? fire.us > fit.us : fire.at! >= transferred.domAt))
  const inRight = ready.width === 360 && ready.drawn.includes("ORIGIN-147") && await origin.count() === 0
  log("transfer check", { refocus, drained, inRight, closed: pop.isClosed(), requests: normal.length })
  expect({ drained, inRight, closed: pop.isClosed(), lost: transfer.lost }).toEqual({
    drained: true, inRight: true, closed: false, lost: false,
  })
  const finish = await observeFrames(page, pop, prefix)
  const closed = pop.waitForEvent("close", { timeout: 12000 })
  log("before titlebar click", {})
  await pop.locator(".titlebar-button.mod-close:visible").first().click()
  await closed
  await page.bringToFront()
  log("titlebar click", { closed: pop.isClosed() })
  await expect(moved).toBeVisible()
  await page.waitForTimeout(750)
  const selected = await snapshot(moved, "selected", true)
  expect.soft(selected.drawn).toContain("ORIGIN-147")
  const narrow = await burst(moved, "MOVED")
  await page.waitForTimeout(900)
  await press(moved, "ab")
  const received = await snapshot(moved, "received", true)
  expect.soft(received.drawn).toContain("RECEIVED-258")
  log("before resize", {})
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
  log("before terminal click", {})
  const after = await click(moved, "shell")
  const post = await finish()
  const destroyed = post.lifecycle.find(e => e.event === "targetDestroyed" && e.frame === "popout")
  expect.soft(post.lost).toBe(false)
  expect.soft(destroyed).toBeDefined()
  log("end", { alive, ai: agent.starts().length })
  expect.soft(final.drawn).toContain("SAME_419")
  expect.soft(after.drawn).toContain("SAME_419")
  expect.soft(after).toMatchObject({ keys: "abc", answers: 3 })
  expect({ alive, ai: agent.starts().length }).toEqual({ alive: true, ai: 0 })
})
