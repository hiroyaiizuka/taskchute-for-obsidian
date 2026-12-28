import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { appendFileSync, existsSync } from "node:fs"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks } from "../../helpers/aiTask"
import { makeBot } from "../../helpers/bots"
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
const files = (locator: Locator) => locator.evaluateAll((nodes, samples) => nodes.map(el => {
  const name = el.getAttribute("alt")
  const side = name?.split(".")[0] as Side
  return samples[side] && el.getAttribute("src") === "data:image/png;base64," + samples[side] ? name : "unexpected"
}), images)
const draft = async (chat: Locator) => ({
  text: await input(chat).inputValue(), files: await files(attachments(chat)),
})
const empty = { text: "", files: [] }
async function attach(chat: Locator, who: Side) {
  await chat.locator(".ai-chat__file-input").setInputFiles({
    name: who + ".png", mimeType: "image/png", buffer: Buffer.from(images[who], "base64"),
  })
  await expect(attachments(chat)).toHaveAttribute("alt", who + ".png")
}

const panes = (page: Page) => page.locator(".bot-view:visible")
const course = (page: Page) => panes(page).locator("[data-bot].is-shown", { hasText: "Course site" })
const paneChat = (page: Page, i: number) => panes(page).nth(i).locator(".ai-chat")
async function openCenter(page: Page) {
  await page.locator(".workspace-tab-header", { hasText: "TaskChute" }).first().click()
  await page.locator('.taskchute-view-root [data-screen="bots"]').click()
  await expect(panes(page).first()).toBeVisible()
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

async function closePane(page: Page, index: number) {
  const count = await panes(page).count()
  const tab = page.locator(".workspace-tab-header", { hasText: "Command center" }).nth(index)
  await tab.hover()
  await tab.locator(".workspace-tab-header-inner-close-button").click({ timeout: 4000 })
  await expect(panes(page)).toHaveCount(count - 1)
  await page.waitForTimeout(400)
}

const cases = ["picker", "prepick", "closed", "preclose", "start", "close", "switch"]
  .flatMap(path => [path + "-draft", path + "-sent"])
const body = (who: Side) => ({ text: who + " only", files: [who + ".png"] })
const ids = (chat: Locator) => chat.locator(".ai-chat__tab").evaluateAll(nodes => nodes.map(n => n.getAttribute("data-chat")))
const closeTab = async (chat: Locator) => {
  await active(chat).hover()
  await active(chat).locator(".ai-chat__tab-close").click()
}
async function splitRight(page: Page, record = false) {
  await page.locator(".workspace-tab-header", { hasText: "Command center" }).first().click({ button: "right" })
  const split = menu(page, "Split right").first()
  await expect(split).toBeVisible()
  if (record) await page.waitForTimeout(900)
  await split.click()
  await expect(course(page)).toHaveCount(2)
  await page.waitForTimeout(650)
}

for (const key of cases) {
  test("split chain " + key, async ({ obsidian: { page }, home }) => {
    test.setTimeout(65000)
    if (!home) throw Error("Missing isolated home")
    const claude = writeFakeAgent(home)
    const agy = writeFakeAgent(home, { host: "antigravity", models: ["gemini-4-carbon"] })
    await enableAiTasks(page, claude.cli)
    await page.evaluate(([id, cli]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      Object.assign(plugin.settings, { aiTaskEnabledHosts: ["claude", "antigravity"], aiTaskAntigravityPath: cli })
    }, [PLUGIN_ID, agy.cli])
    const agents = { claude, antigravity: agy }
    const messages = () => Object.entries(agents).flatMap(([host, agent]) => agent.received().map(m => ({ ...m, host })))
    await makeBot(page)
    await page.evaluate(async id => {
      const { store } = (window.app.plugins.plugins[id] as {
        bots: { store: { writeNote(path: string, text: string): Promise<void> } }
      }).bots
      await store.writeNote("TaskChute/AI/Bots/Course site/AGENTS.md", "Course instruction")
      await store.writeNote("TaskChute/AI/Bots/Course site/MEMORY.md", "Course memory")
    }, PLUGIN_ID)
    await page.setViewportSize({ width: 3200, height: 900 })
    const left = paneChat(page, 0)
    const right = paneChat(page, 1)
    const bot = await course(page).getAttribute("data-bot")
    expect(bot).toBeTruthy()

    const runs = () => page.evaluate(pluginId => {
      type Run = { id: string; host: string; mode: string; status: string; sessionId?: string; origin?: { bot?: string } }
      const plugin = window.app.plugins.plugins[pluginId] as { aiTaskManager: { getRuns(): Run[] } }
      return plugin.aiTaskManager.getRuns().filter(r => r.mode === "chat")
        .map(r => ({ id: r.id, host: r.host, status: r.status, session: r.sessionId, room: r.origin?.bot }))
    }, PLUGIN_ID)
    const prompts = () => messages().filter(m => m.method === "session/prompt").map(({ params, host }) => {
      const blocks = params.prompt as { type: string; text?: string; data?: string }[]
      const text = blocks.map(b => b.text ?? "").join("\n")
      const count = (value: string) => text.split(value).length - 1
      return {
        host, session: params.sessionId, A: count("A only"), B: count("B only"),
        instruction: count("Course instruction"), memory: count("Course memory"),
        images: blocks.filter(b => b.type === "image").map(b => b.data === images.A ? "A" : b.data === images.B ? "B" : "unknown"),
      }
    })
    const processes = () => messages().filter(m => m.method === "started").map(({ params, host }) => {
      const pid = Number(params.pid)
      return { host, pid, alive: Number.isInteger(pid) && pid > 0 && existsSync("/proc/" + pid) }
    })
    const state = async (step: string, png = false) => {
      const views = []
      const count = await panes(page).count()
      for (let i = 0; i < count; i++) {
        const chat = paneChat(page, i)
        const sent = chat.locator('[data-kind="user"]')
        const shown = await chat.evaluate(el => {
          type Chat = { shown?: { runId?: string; tab?: { id: string } }; conversation?: { sessionId?: string } }
          type Leaf = { view: { containerEl: HTMLElement; chat?: Chat } }
          const workspace = window.app.workspace as unknown as { getLeavesOfType(type: string): Leaf[] }
          const view = workspace.getLeavesOfType("taskchute-bot").find(l => l.view.containerEl.contains(el))?.view
          const row = el.querySelector(".ai-chat__tab-row")!
          return { width: row.clientWidth, narrow: !!row.querySelector(".ai-chat__tab-one"),
            title: row.querySelector(".ai-chat__tab-one .ai-chat__tab-name, .is-active .ai-chat__tab-name")?.textContent,
            current: view?.chat?.shown?.runId ?? view?.chat?.shown?.tab?.id, session: view?.chat?.conversation?.sessionId }
        })
        views.push({ ...shown, bot: await course(page).nth(i).getAttribute("data-bot"), id: await active(chat).count() ? await tabId(chat) : null, tabs: await ids(chat),
          draft: await input(chat).count() ? await draft(chat) : null,
          sent: { texts: await sent.locator(".ai-chat__user-text").allTextContents(), files: await files(sent.locator("img")) } })
      }
      const data = { views, stored: await saved(page), runs: await runs(), processes: processes(), received: prompts() }
      log(key + " " + step, data)
      if (png) await page.screenshot({ path: prefix + key + "-" + step + ".png" })
      return data
    }
    const sessionFor = async (run: string) => {
      const found = () => runs().then(list => list.find(r => r.id === run))
      await expect.poll(async () => (await found())?.session, { timeout: 12000 }).toBeTruthy()
      const r = (await found())!
      expect(r.room).toBe("TaskChute/AI/Bots/Course site")
      return r
    }
    const [path, variant] = key.split("-")
    const record = after && key === "picker-sent"
    const submit = variant === "sent"
    const closeRun = path === "closed" || path === "preclose"
    const secondPicker = closeRun || path === "picker" || path === "prepick"
    const keepsA = path === "start" || path === "switch"
    const start = async (chat: Locator, who: Side, host: string) => {
      await input(chat).fill(who + " only")
      await expect(active(chat)).toHaveAttribute("data-chat", /^ai-run-/)
      const run = await sessionFor((await tabId(chat))!)
      expect(run.host).toBe(host)
      await state("started-" + who, true)
      return run
    }
    const change = async (chat: Locator, who: Side) => {
      await state("before-picker-" + who, true)
      const trigger = chat.locator(".ai-chat-model-picker__trigger")
      await trigger.click()
      const picker = page.getByRole("dialog", { name: "Choose AI model" })
      await picker.getByRole("button", { name: "Antigravity" }).click()
      if (record) await page.waitForTimeout(700)
      await picker.getByRole("button", { name: "Apply" }).click()
      await expect(trigger).toContainText("Antigravity")
      await expect(active(chat)).toHaveAttribute("data-chat", who === "A" && path === "switch" ? /^ai-run-/ : /^new:antigravity:/)
      return state("changed-" + who, true)
    }
    const send = async (chat: Locator, who: Side, run: Awaited<ReturnType<typeof sessionFor>>) => {
      const index = who === "A" ? 0 : 1
      const ready = await state("before-send-" + who, true)
      const view = ready.views[index]
      expect(view).toMatchObject({ bot, current: run.id, session: run.session,
        draft: { text: who + " only" }, sent: { texts: [], files: [] } })
      const picture = view.draft!.files
      if (after || who === "A" || !secondPicker) expect.soft(picture).toEqual([who + ".png"])
      expect(ready.received.some(r => r.session === run.session)).toBe(false)
      if (record) await page.waitForTimeout(950)
      await input(chat).press("Enter")
      await expect.poll(() => prompts().length, { timeout: 15000 }).toBe(ready.received.length + 1)
      await expect(chat.locator(".ai-chat__reply").last()).toContainText("Done.", { timeout: 10000 })
      await page.waitForTimeout(450)
      const sent = await state("sent-" + who, true)
      expect.soft(sent.received.filter(r => r.session === run.session)).toEqual([{
        host: run.host, session: run.session, A: +(who === "A"), B: +(who === "B"),
        instruction: 1, memory: 1, images: picture.map(f => f[0]) }])
      expect.soft(sent.views[index]).toMatchObject({ bot, current: run.id, draft: empty,
        sent: { texts: [who + " only"], files: picture } })
      expect.soft(sent.views[1 - index]).toMatchObject({
        current: ready.views[1 - index].current, draft: ready.views[1 - index].draft, sent: ready.views[1 - index].sent })
      if (record) await page.waitForTimeout(950)
    }
    await choose(left, "Claude")
    const other = (await tabId(left))!
    await choose(left, "Claude")
    const id = (await tabId(left))!
    expect(id).not.toBe(other)
    expect(id).toMatch(/^new:claude:/)
    await openCenter(page)
    await page.waitForTimeout(650)
    await expect(course(page)).toHaveCount(1)
    await expect(active(left)).toHaveAttribute("data-chat", id)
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
      await splitRight(page, record)
      const both = await state("split", true)
      expect(both.views).toMatchObject([{ bot, id, draft: empty }, { bot, id, draft: empty }])
      expect(both.processes).toHaveLength(0)
      expect(both.received).toHaveLength(0)
      let initial: string | undefined
      if (closeRun || path === "switch") {
        await attach(left, "A")
        const run = await start(left, "A", "claude")
        initial = run.id
        expect(await draft(left)).toEqual(body("A"))
        if (closeRun && submit) await send(left, "A", run)
      }
      if (path.startsWith("pre")) {
        await attach(right, "B")
        await state("early-image", true)
      }
      if (!closeRun) await change(left, "A")
      if (path === "close" || closeRun) {
        await closeTab(left)
        await expect(active(left)).toHaveAttribute("data-chat", other)
        if (initial) {
          await expect.poll(() => processes().map(p => p.alive)).toEqual([false])
          await expect.poll(() => page.evaluate(([id, run]) => {
            const plugin = window.app.plugins.plugins[id] as { aiTaskManager: { getRun(runId: string): unknown } }
            return plugin.aiTaskManager.getRun(run) === undefined
          }, [PLUGIN_ID, initial!])).toBe(true)
        }
        await state("closed-first", true)
      }
      if (keepsA) {
        if (path === "start") {
          await attach(left, "A")
          await start(left, "A", "antigravity")
        } else {
          await expect.poll(() => processes().filter(p => p.host === "claude").map(p => p.alive)).toEqual([false])
        }
        const run = await sessionFor((await tabId(left))!)
        expect(run.host).toBe("antigravity")
        expect(run.id).not.toBe(initial)
        expect(await draft(left)).toEqual(body("A"))
        if (submit) await send(left, "A", run)
      }

      const first = (await tabId(left))!
      const leading = first === other ? [other] : [other, first]
      if (!path.startsWith("pre")) await attach(right, "B")
      expect(await tabId(right)).toBe(id)
      expect(await draft(right)).toEqual({ text: "", files: ["B.png"] })
      const image = secondPicker ? (await change(right, "B")).views[1].draft : await draft(right)
      const host = secondPicker ? "antigravity" : "claude"
      const second = await start(right, "B", host)
      const before = await state("independent", true)
      const wanted = [...leading, second.id]
      const firstSent = submit && (keepsA || closeRun)
      expect.soft(before.received).toHaveLength(+firstSent)
      expect.soft(before.views[0]).toMatchObject({ bot, current: first, draft: keepsA && !submit ? body("A") : empty })
      expect.soft(before.stored.active).toBe(first)
      const liveCount = keepsA ? 2 : 1
      expect.soft(before.processes).toHaveLength(liveCount + (initial ? 1 : 0))
      expect.soft(before.processes.filter(p => p.alive)).toHaveLength(liveCount)
      expect.soft(before.views[1]).toMatchObject({ bot, current: second.id, session: second.session })
      expect.soft(second.id).not.toBe(first)
      if (after) {
        expect.soft(image).toEqual({ text: "", files: ["B.png"] })
        expect.soft(before.stored.ids).toEqual(wanted)
        expect.soft(before.views[1].draft).toEqual(body("B"))
      }
      if (submit) await send(right, "B", second)
      const final = await state("both", true)
      expect.soft(final.received).toHaveLength(Number(firstSent) + Number(submit))
      expect.soft(final.processes).toEqual(before.processes)
      if (after) expect.soft(final.stored.ids).toEqual(wanted)

      await closePane(page, 1)
      await closePane(page, 0)
      await state("closed")
      await openCenter(page)
      await expect(input(left)).toBeVisible()
      await page.waitForTimeout(450)
      const again = await state("reopened", true)
      expect.soft(again.received).toEqual(final.received)
      expect.soft(again.processes).toEqual(final.processes)
      if (after) {
        expect.soft(again.stored.ids).toEqual(wanted)
        if (!submit) expect.soft(again.views[0]).toMatchObject({ bot, current: first, draft: keepsA ? body("A") : empty })
      }
      const open = left.getByRole("button", { name: "Open chats", exact: true })
      const popup = await open.isVisible()
      if (popup) await open.click()
      const rows = popup ? page.locator(".menu:visible .menu-item:visible") : left.locator(".ai-chat__tab:visible")
      await rows.first().waitFor({ state: "visible" })
      const choices = await rows.evaluateAll(nodes => nodes.map(node => ({
        title: (node.querySelector(".menu-item-title, .ai-chat__tab-name") ?? node).textContent?.trim(),
        id: node.getAttribute("data-chat"),
      })))
      const index = popup ? again.stored.ids.indexOf(second.id) : choices.findIndex(c => c.id === second.id)
      log(key + " candidates", { popup, choices, target: second.id, index, image,
        listed: before.stored.ids.includes(second.id), received: final.received })
      await state("choices", true)
      if (after) {
        expect.soft(choices).toHaveLength(wanted.length)
        if (!popup) expect.soft(choices.map(c => c.id)).toEqual(wanted)
        expect.soft(index).toBe(wanted.length - 1)
      }
      if (index < 0 || index >= choices.length) return
      await rows.nth(index).locator(popup ? ".menu-item-title" : ".ai-chat__tab-open").click()
      await page.waitForTimeout(450)
      const restored = await state("restored", true)
      expect.soft(restored.views[0]).toMatchObject({ bot, current: second.id, session: second.session,
        draft: submit ? empty : before.views[1].draft, sent: final.views[1].sent })
      expect.soft(restored.received).toEqual(final.received)
      expect.soft(restored.processes).toEqual(final.processes)
      if (after) expect.soft(restored.stored.ids).toEqual(wanted)
    } catch (error) {
      await state("interrupted", true).catch(() => log(key + " state unavailable", {}))
      throw error
    } finally {
      if (video && closed) {
        video.stdin.end("q")
        expect((await closed)[0]).toBe(0)
      }
    }
  })
}
