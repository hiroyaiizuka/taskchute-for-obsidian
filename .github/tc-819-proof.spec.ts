import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { appendFileSync } from "node:fs"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks } from "../../helpers/aiTask"
import { botView, makeBot } from "../../helpers/bots"
import { writeFakeAgent } from "../../helpers/fakeAgent"

test.use({ isolatedHome: true })
const after = process.env.EDITION === "after"
const prefix = process.env.PROOF + "/" + process.env.EDITION + "-"
const log = (step: string, values: object) =>
  appendFileSync(prefix + "observations.jsonl", JSON.stringify({ at: Date.now(), step, ...values }) + "\n")
const menu = (page: Page, name: string) => page.locator(".menu .menu-item", { hasText: name })
async function choose(chat: Locator, label: string) {
  await chat.getByRole("button", { name: "New chat or terminal" }).click()
  await menu(chat.page(), label).click()
}

const x = (...args: string[]) => execFileSync("xdotool", args, { encoding: "utf8" }).trim()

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
  files: await attachments(chat).evaluateAll((nodes, samples) => nodes.map(el => {
    const name = el.getAttribute("alt")
    const side = name?.split(".")[0] as Side
    return samples[side] && el.getAttribute("src") === "data:image/png;base64," + samples[side] ? name : "unexpected"
  }), images),
})
const empty = { text: "", files: [] }
async function attach(chat: Locator, who: Side) {
  await chat.locator(".ai-chat__file-input").setInputFiles({
    name: who + ".png", mimeType: "image/png", buffer: Buffer.from(images[who], "base64"),
  })
  await expect(attachments(chat)).toHaveAttribute("alt", who + ".png")
}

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
  await page.waitForTimeout(400)
  const expected = errors.filter(line => line.startsWith("[error] [ChatView] Could not start the chat Error: Sample agent unavailable"))
  log("injected failure", { expected: expected.length, unexpected: errors.length - expected.length })
  expect(errors).toHaveLength(1)
  expect(expected).toHaveLength(1)
  errors.shift()
}

const panes = (page: Page) => page.locator(".bot-view:visible")
const course = (page: Page) => panes(page).locator("[data-bot].is-shown", { hasText: "Course site" })
const paneChat = (page: Page, i: number) => panes(page).nth(i).locator(".ai-chat")
async function openCenter(page: Page) {
  await page.locator(".workspace-tab-header", { hasText: "TaskChute" }).first().click()
  await page.locator('.taskchute-view-root [data-screen="bots"]').click()
  await expect(panes(page).first()).toBeVisible()
}

const openTab = (chat: Locator, id: string) => chat.locator('.ai-chat__tab[data-chat="' + id + '"]').getByRole("tab").click()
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

async function closePane(page: Page, index: number) {
  const count = await panes(page).count()
  const tab = page.locator(".workspace-tab-header", { hasText: "Command center" }).nth(index)
  await tab.hover()
  await tab.locator(".workspace-tab-header-inner-close-button").click({ timeout: 4000 })
  await expect(panes(page)).toHaveCount(count - 1)
  await page.waitForTimeout(400)
}

type Scenario = {
  side: Side
  kind: "image" | "text"
  order: "editor" | "untouched"
  action: "keep" | "remove" | "stale"
}
const cases: Scenario[] = []
for (const kind of ["image", "text"] as const) {
  for (const side of ["A", "B"] as const) {
    for (const order of ["editor", "untouched"] as const) {
      for (const action of ["keep", "remove"] as const) cases.push({ side, kind, order, action })
    }
  }
  cases.push({ side: "B", kind, order: "editor", action: "stale" })
}

for (const { side, kind, order, action } of cases) {
  const key = [action, kind, side, order].join("-")
  test("shared draft " + key, async ({ obsidian: { page, errors }, home }) => {
    if (!home) throw Error("Missing isolated home")
    const agent = writeFakeAgent(home)
    await enableAiTasks(page, agent.cli)
    await makeBot(page)
    await page.setViewportSize({ width: 3200, height: 900 })
    const state = async (step: string, png = false) => {
      const views = []
      const count = await panes(page).count()
      for (let i = 0; i < count; i++) {
        const chat = paneChat(page, i)
        views.push({ bot: await course(page).nth(i).getAttribute("data-bot"), id: await tabId(chat), ...await draft(chat) })
      }
      const calls = { starts: agent.starts().length, sends: agent.received().filter(m => m.method === "session/prompt").length }
      const stored = await saved(page)
      log(key + " " + step, { views, stored, ...calls })
      if (png) await page.screenshot({ path: prefix + key + "-" + step + ".png" })
      expect.soft(calls).toEqual({ starts: 0, sends: 0 })
      return { views, stored }
    }
    const left = paneChat(page, 0)
    const right = paneChat(page, 1)
    await choose(left, "Claude")
    const other = (await tabId(left))!
    await choose(left, "Claude")
    const id = (await tabId(left))!
    expect(id).toMatch(/^new:claude:/)
    expect(other).not.toBe(id)
    const bot = await course(page).getAttribute("data-bot")
    expect(bot).toBeTruthy()
    const stale = { text: "", files: ["A.png"] }
    if (action === "stale") {
      await attach(left, "A")
      await closePane(page, 0)
      await openCenter(page)
      await expect(active(left)).toHaveAttribute("data-chat", id)
      expect(await draft(left)).toEqual(stale)
    }
    await openCenter(page)
    await page.waitForTimeout(650)
    await expect(course(page)).toHaveCount(1)
    await expect(active(left)).toHaveAttribute("data-chat", id)
    const record = after && key === "keep-image-B-editor"
    if (record) {
      const win = x("search", "--onlyvisible", "--class", "obsidian").split("\n").at(-1)!
      expect(win).toMatch(/^\d+$/)
      x("windowmove", win, "0", "0", "windowsize", win, "3200", "900", "windowfocus", win)
      await page.waitForTimeout(500)
    }
    const video = record ? spawn("ffmpeg", ["-loglevel", "error", "-f", "x11grab", "-draw_mouse", "1",
      "-framerate", "12", "-video_size", "3200x900", "-i", process.env.DISPLAY + "+0,0", "-vf", "scale=1920:-2",
      "-c:v", "libx264", "-preset", "ultrafast", "-crf", "12", "-pix_fmt", "yuv420p", process.env.PROOF + "/../tmp/shared.mp4"],
      { stdio: ["pipe", "ignore", "inherit"] }) : null
    const closed = video && once(video, "close")
    try {
      log(key + " source", { id, other, bot })
      await page.locator(".workspace-tab-header", { hasText: "Command center" }).first().click({ button: "right" })
      const split = page.locator(".menu .menu-item", { hasText: "Split right" }).first()
      await expect(split).toBeVisible()
      if (record) await page.waitForTimeout(900)
      await split.click()
      await expect(course(page)).toHaveCount(2)
      await page.waitForTimeout(650)
      await expect(active(right)).toHaveAttribute("data-chat", id)
      await expect(active(left)).toHaveAttribute("data-chat", id)
      const original = action === "stale" ? stale : empty
      const both = await state("split")
      expect(both.views).toEqual([{ bot, id, ...original }, { bot, id, ...empty }])
      const editorIndex = side === "A" ? 0 : 1
      const editor = paneChat(page, editorIndex)
      const untouched = paneChat(page, 1 - editorIndex)
      const written = kind === "image" ? { text: "", files: [side + ".png"] } : { text: side + " only", files: [] }
      if (kind === "image") await attach(editor, side)
      else {
        await failOnce(page)
        await input(editor).fill(written.text)
        await rejected(page, errors)
      }
      expect(await draft(editor)).toEqual(written)
      expect(await draft(untouched)).toEqual(original)
      await state("edited", true)
      if (action !== "keep") {
        if (kind === "image") await editor.locator(".ai-chat__attachment.is-image button").click()
        else await input(editor).fill("")
        expect(await draft(editor)).toEqual(empty)
        await state("removed", true)
      }
      if (record) await page.waitForTimeout(1000)
      const first = order === "editor" ? editorIndex : 1 - editorIndex
      await closePane(page, first)
      const remaining = await state("first-close")
      const wanted = action === "keep" ? written : empty
      expect.soft(remaining.views).toEqual([{ bot, id, ...(order === "editor" ? original : wanted) }])
      if (record) await page.waitForTimeout(600)
      await closePane(page, 0)
      const savedTabs = await state("both-closed")
      expect.soft(savedTabs.stored.ids).toEqual([other, id])
      if (record) await page.waitForTimeout(500)
      await openCenter(page)
      await expect(course(page)).toHaveCount(1)
      await expect(active(left)).toHaveAttribute("data-chat", id)
      await page.waitForTimeout(450)
      const restored = await state("reopened", true)
      const expectedLoss = !after && action === "keep" && order === "editor"
      const expectedRevival = !after && action === "stale"
      const expected = expectedLoss ? empty : expectedRevival ? stale : wanted
      log(key + " verdict", { id, expectedLoss, expectedRevival, wanted, actual: restored.views[0] })
      expect.soft(restored.views).toEqual([{ bot, id, ...expected }])
      if (record) await page.waitForTimeout(1400)
      await openTab(left, other)
      await expect(active(left)).toHaveAttribute("data-chat", other)
      expect.soft(await draft(left)).toEqual(empty)
      await input(left).press("Enter")
      await page.waitForTimeout(550)
      const separate = await state("other-enter")
      expect.soft(separate.views).toEqual([{ bot, id: other, ...empty }])
      await openTab(left, id)
      await expect(active(left)).toHaveAttribute("data-chat", id)
      const again = await state("original-again")
      expect.soft(again.views).toEqual([{ bot, id, ...expected }])
      if (record) await page.waitForTimeout(1300)
    } finally {
      if (video && closed) {
        video.stdin.end("q")
        expect((await closed)[0]).toBe(0)
      }
    }
  })
}
