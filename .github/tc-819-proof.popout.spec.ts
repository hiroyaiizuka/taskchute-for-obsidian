import { appendFileSync, copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import type { Locator } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { enableAiTasks, PLUGIN_ID } from "../../helpers/aiTask"
import { botView, makeBot } from "../../helpers/bots"
import { writeFakeAgent } from "../../helpers/fakeAgent"

const log = (step: string, data: object) =>
  appendFileSync("evidence/popout.jsonl", JSON.stringify({ step, ...data }) + "\n")

test("the Bot terminal keeps drawing when its own window closes", async ({ obsidian: { page }, home }) => {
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
  const subscriptions = async () => {
    const count = await page.evaluate(([pluginId, runId]) => {
      const plugin = window.app.plugins.plugins[pluginId] as {
        aiTaskManager: { runs: Map<string, { terminalListeners: Set<unknown> }> }
      }
      return plugin.aiTaskManager.runs?.get(runId)?.terminalListeners?.size
    }, [PLUGIN_ID, id!])
    expect.soft(count).toBe(1)
    return count
  }

  const observe = async (terminal: Locator, keys: string, marker: string) => {
    const current = terminal.page()
    const screen = terminal.locator(".xterm-screen")
    const rows = terminal.locator(".xterm-rows")
    await screen.click()
    await current.keyboard.type(keys.slice(-1))
    await gently.poll(() => sample()?.keys, { timeout: 3000 }).toBe(keys)
    await gently.poll(() => sample()?.answers, { timeout: 3000 }).toBe(keys.length)
    await expect.soft(rows).toContainText(marker, { timeout: 3000 })
    await current.waitForTimeout(450)
    const data = sample()
    const text = await rows.innerText()
    const box = await terminal.boundingBox()
    const gridWidth = (await screen.boundingBox())!.width
    log(marker, { ...data, subscriptions: await subscriptions(), width: box?.width, gridWidth,
      focused: await terminal.locator("textarea:focus").count(), drawn: text.includes(marker) })
    await terminal.screenshot({ path: "evidence/" + marker + ".png" })
    expect.soft(data).toMatchObject({ shellPid, sameShell: true, keys, answers: keys.length })
    return { cols: data.cols, gridWidth }
  }
  await observe(origin, "a", "ORIGIN-147")
  expect(sample().answers).toBe(1)
  await expect(origin.locator(".xterm-rows")).toContainText("ORIGIN-147")
  const close = pop.locator(".titlebar-button.mod-close:visible").first()
  await expect(close).toBeVisible()
  const closed = pop.waitForEvent("close", { timeout: 12000 })
  await close.click()
  await closed
  await page.bringToFront()
  await expect(right).toBeVisible()
  await expect(tab).toHaveCount(1)
  log("closed", { method: "titlebar click", closed: pop.isClosed(), subscriptions: await subscriptions(),
    sameTab: true, terminalNodesBeforeSelecting: await right.locator(".xterm-rows").count(), ...sample() })
  await tab.getByRole("tab").click()
  const moved = shell(right)
  await expect(moved).toBeVisible()
  await page.waitForTimeout(750)
  await expect.soft(moved.locator(".xterm-rows")).toContainText("ORIGIN-147")
  log("selected", { ...sample(), originVisible: (await moved.innerText()).includes("ORIGIN-147") })
  await right.screenshot({ path: "evidence/main-selected.png" })
  const narrow = await observe(moved, "ab", "RECEIVED-258")
  await resize(540)
  await gently.poll(() => sample().cols, { timeout: 4000 }).toBeGreaterThan(narrow.cols)
  const wide = await observe(moved, "abc", "RESIZED-369")
  expect.soft(wide.cols).toBeGreaterThan(narrow.cols)
  expect.soft(wide.gridWidth).toBeGreaterThan(narrow.gridWidth)
  await page.keyboard.type("q")
  await page.waitForTimeout(500)
  await page.keyboard.type('test "$saved" = "$$" && echo SAME_$((400+19)) | tee ~/alive\n')
  const began = Date.now()
  const trace = async () => {
    const state = await page.evaluate(([pluginId, runId]) => {
      const plugin = window.app.plugins.plugins[pluginId] as {
        aiTaskManager: { runs: Map<string, { terminalData: { chunks: string[] } }> }
      }
      const buffer = plugin.aiTaskManager.runs.get(runId)?.terminalData?.chunks.join("") ?? ""
      return { visibility: document.visibilityState, focused: document.hasFocus(),
        receivedProbe: buffer.includes("RESIZED-369"), receivedShell: buffer.includes("SAME_419") }
    }, [PLUGIN_ID, id!])
    log("reply", { ...state, elapsedMs: Date.now() - began, subscriptions: await subscriptions(),
      drawn: (await moved.locator(".xterm-rows").innerText()).includes("SAME_419") })
  }
  await page.waitForTimeout(1200)
  const alive = existsSync(home + "/alive") && readFileSync(home + "/alive", "utf8").trim() === "SAME_419"
  const drawn = (await moved.innerText()).includes("SAME_419")
  log("shell", { alive, drawn, ai: agent.starts().length, subscriptions: await subscriptions(), ...sample() })
  await trace()
  await right.screenshot({ path: "evidence/main-final.png" })
  await page.waitForTimeout(Math.max(0, 8000 - (Date.now() - began)))
  await trace()
  await right.screenshot({ path: "evidence/main-later.png" })
  expect({ alive, drawn, ai: agent.starts().length }).toEqual({ alive: true, drawn: true, ai: 0 })
})
