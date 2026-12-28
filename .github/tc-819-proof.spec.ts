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

async function failOnce(page: Page, hold = false) {
  await page.evaluate(([id, delay]) => {
    const plugin = window.app.plugins.plugins[id] as { aiTaskManager: { startAgentSession(): Promise<unknown> } }
    const manager = plugin.aiTaskManager
    const start = manager.startAgentSession
    manager.startAgentSession = async () => {
      manager.startAgentSession = start
      if (delay) await new Promise<void>(resolve => {
        window.addEventListener("tc819-release", () => resolve(), { once: true })
        performance.mark("tc819-held")
      })
      performance.mark("tc819-rejected")
      throw new Error("Sample agent unavailable")
    }
  }, [PLUGIN_ID, hold] as const)
}
async function rejected(page: Page, errors: string[]) {
  await page.waitForFunction(() => performance.getEntriesByName("tc819-rejected").length > 0, undefined, { timeout: 5000 })
  await page.waitForTimeout(400)
  const expected = errors.filter(line => line.startsWith("[error] [ChatView] Could not start the chat Error: Sample agent unavailable"))
  log("injected failure", { expected: expected.length, unexpected: errors.length - expected.length })
  expect(errors).toHaveLength(1)
  expect(expected).toHaveLength(1)
  errors.shift()
  await page.evaluate(() => performance.clearMarks("tc819-rejected"))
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

const cases = [
  "fresh-image", "fresh-text", "owner-remove", "owner-send", "owner-close",
  "immediate", "late-A", "late-B", "edit-away", "edit-here", "firstX", "changeSecond", "changeFirst",
  "own-image", "own-refused", "peer-change",
]
const picture = { text: "", files: ["A.png"] }
const body = (who: Side) => ({ text: who + " only", files: [who + ".png"] })
const ids = (chat: Locator) => chat.locator(".ai-chat__tab").evaluateAll(nodes => nodes.map(n => n.getAttribute("data-chat")))
const removeImage = (chat: Locator) => chat.locator(".ai-chat__attachment.is-image button").click()
const closeTab = async (chat: Locator) => {
  await active(chat).hover()
  await active(chat).locator(".ai-chat__tab-close").click()
}
async function switchTo(chat: Locator, id: string) {
  await openTab(chat, id)
  await expect(active(chat)).toHaveAttribute("data-chat", id)
  await expect(input(chat)).toBeVisible()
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
  test("split ownership " + key, async ({ obsidian: { page, errors }, home }) => {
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
        host, session: params.sessionId, later: count("later"), A: count("A only"), B: count("B only"),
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
    const textOnly = (who: Side) => ({ text: who + " only", files: [] as string[] })
    const begin = async (chat: Locator, who: Side, withImage = true) => {
      expect(await draft(chat)).toEqual(empty)
      if (withImage) await attach(chat, who)
      await input(chat).fill(who + " only")
      await expect(active(chat)).toHaveAttribute("data-chat", /^ai-run-/)
      const run = await sessionFor((await tabId(chat))!)
      expect(await draft(chat)).toEqual(withImage ? body(who) : textOnly(who))
      await state("started-" + who, true)
      return run
    }
    const change = async (chat: Locator) => {
      const trigger = chat.locator(".ai-chat-model-picker__trigger")
      await trigger.click()
      const picker = page.getByRole("dialog", { name: "Choose AI model" })
      await picker.getByRole("button", { name: "Antigravity" }).click()
      if (record) await page.waitForTimeout(700)
      await picker.getByRole("button", { name: "Apply" }).click()
      await expect(trigger).toContainText("Antigravity")
      await expect(active(chat)).toHaveAttribute("data-chat", /^new:antigravity:/)
      await state("changed", true)
      return (await tabId(chat))!
    }
    const send = async (chat: Locator, host: string, wanted: typeof empty, previous?: string) => {
      const index = (await panes(page).count()) === 2 && chat === right ? 1 : 0
      const ready = await state("before-send", true)
      expect(ready.received).toHaveLength(0)
      expect(ready.views[index].draft).toEqual(wanted)
      expect(ready.views[index].sent).toEqual({ texts: [], files: [] })
      if (record) await page.waitForTimeout(950)
      await input(chat).press("Enter")
      await expect.poll(() => prompts().length, { timeout: 15000 }).toBe(1)
      await expect(chat.locator(".ai-chat__reply").last()).toContainText("Done.", { timeout: 10000 })
      await page.waitForTimeout(450)
      const sent = await state("sent", true)
      const current = sent.views[index].current!
      const run = await sessionFor(current)
      if (previous) expect.soft(current).toBe(previous)
      expect.soft(run.host).toBe(host)
      expect.soft(sent.received).toEqual([{ host, session: run.session, later: 0, A: +(wanted.text === "A only"),
        B: +(wanted.text === "B only"), instruction: 1, memory: 1, images: wanted.files.map(f => f[0]) }])
      expect.soft(sent.views[index]).toMatchObject({ bot, draft: empty, sent: {
        texts: wanted.text ? [wanted.text] : [], files: wanted.files } })
      if (record) await page.waitForTimeout(950)
      return current
    }
    const refusal = async (chat: Locator, who: Side) => {
      await failOnce(page)
      await input(chat).fill(who + " only")
      await rejected(page, errors)
    }
    const refuseEnter = async (chat: Locator) => {
      await failOnce(page)
      await input(chat).press("Enter")
      await rejected(page, errors)
    }
    const record = after && key === "own-image"
    await choose(left, "Claude")
    const other = (await tabId(left))!
    await choose(left, "Claude")
    const id = (await tabId(left))!
    expect(id).not.toBe(other)
    expect(id).toMatch(/^new:claude:/)
    const edit = key.startsWith("edit-")
    const seeded = ["immediate", "late-A", "late-B", "own-image"].includes(key) || edit || key.startsWith("owner-")
    if (seeded) {
      await attach(left, "A")
      await switchTo(left, other)
      await switchTo(left, id)
      expect(await draft(left)).toEqual(picture)
    }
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
      expect(both.views).toMatchObject([{ bot, id, draft: seeded ? picture : empty }, { bot, id, draft: empty }])
      expect(both.processes).toHaveLength(0)
      expect(both.received).toHaveLength(0)
      if (["firstX", "changeSecond", "changeFirst"].includes(key)) {
        const close = key === "firstX"
        const first = key === "changeFirst" ? await change(left) : (await begin(left, "A")).id
        if (close) {
          await closeTab(left)
          await expect(active(left)).toHaveAttribute("data-chat", other)
          await expect.poll(() => processes().map(p => p.alive)).toEqual([false])
          await state("closed-first", true)
        }
        if (key === "changeSecond") await change(right)
        const second = await begin(right, "B")
        const host = key === "changeSecond" ? "antigravity" : "claude"
        expect(second.host).toBe(host)
        const wanted = close ? [other] : [other, first]
        if (after) wanted.push(second.id)
        const live = key === "changeFirst" ? [true] : [!close, true]
        const started = await state("independent", true)
        expect.soft(started.views[0].current).toBe(close ? other : first)
        expect.soft(started.stored.ids).toEqual(wanted)
        expect.soft(started.stored.active).toBe(close ? other : first)
        expect.soft(started.received).toHaveLength(0)
        await closePane(page, 1)
        await splitRight(page)
        const again = await state("reopened", true)
        expect.soft(again.stored.ids).toEqual(wanted)
        expect.soft(again.received).toHaveLength(0)
        expect.soft(again.processes.map(p => p.alive)).toEqual(live)
        const open = right.getByRole("button", { name: "Open chats", exact: true })
        const popup = await open.isVisible()
        if (popup) await open.click()
        const rows = popup ? page.locator(".menu:visible .menu-item:visible") : right.locator(".ai-chat__tab:visible")
        await rows.first().waitFor({ state: "visible" })
        const choices = await rows.evaluateAll(nodes => nodes.map(node => ({
          title: (node.querySelector(".menu-item-title, .ai-chat__tab-name") ?? node).textContent?.trim(),
          id: node.getAttribute("data-chat"),
        })))
        log(key + " candidates", { popup, choices, target: second.id })
        await state("choices", true)
        expect(choices).toHaveLength(wanted.length)
        if (!popup) expect(choices.map(c => c.id)).toEqual(wanted)
        if (!after) return
        // Every unsent row says New chat. Select the last visible entry and verify its actual run.
        await rows.last().locator(popup ? ".menu-item-title" : ".ai-chat__tab-open").click()
        await page.waitForTimeout(450)
        const restored = await state("restored", true)
        expect(restored.views[1]).toMatchObject({ bot, current: second.id, session: second.session, draft: body("B") })
        expect(restored.received).toHaveLength(0)
        await send(right, host, body("B"), second.id)
        const final = await state("final")
        expect.soft(final.views[0]).toMatchObject({ current: close ? other : first, draft: key === "changeSecond" ? body("A") : empty })
        expect.soft(final.stored.ids).toEqual(wanted)
        expect.soft(final.processes).toEqual(again.processes)
        expect.soft(final.received).toHaveLength(1)
        return
      }
      if (key.startsWith("fresh-")) {
        const image = key === "fresh-image"
        if (image) await attach(left, "A")
        else await refusal(left, "A")
        await state("first-edit", true)
        await switchTo(left, other)
        if (image) await attach(right, "B")
        else await refusal(right, "B")
        await state("peer-edit", true)
        if (image) await removeImage(right)
        else await input(right).fill("")
        await switchTo(right, other)
        await switchTo(right, id)
        await switchTo(left, id)
        const end = await state("restored", true)
        expect.soft(end.views).toMatchObject([{ id, draft: after ? (image ? picture : textOnly("A")) : empty }, { id, draft: empty }])
        expect.soft(end.processes).toHaveLength(0)
        expect.soft(end.received).toHaveLength(0)
        return
      }
      if (key.startsWith("owner-")) {
        const drop = key === "owner-close"
        const sent = key === "owner-send"
        let target = id
        if (drop) await closeTab(left)
        else if (sent) target = await send(left, "claude", picture)
        else await removeImage(left)
        await state("action", true)
        await closePane(page, 0)
        await switchTo(left, other)
        await switchTo(left, id)
        expect(await draft(left)).toEqual(empty)
        await state("stale-pane", true)
        await closePane(page, 0)
        await openCenter(page)
        await expect(input(left)).toBeVisible()
        await page.waitForTimeout(450)
        if (!drop) await switchTo(left, target)
        const end = await state("original-again", true)
        expect.soft(end.stored.ids).toEqual(drop ? [other] : [other, target])
        expect.soft(end.views[0]).toMatchObject({ tabs: end.stored.ids, draft: empty, sent: { files: sent ? ["A.png"] : [] } })
        expect.soft(end.received).toHaveLength(+sent)
        expect.soft(end.processes).toHaveLength(+sent)
        return
      }
      if (key === "peer-change") {
        await attach(left, "A")
        await switchTo(left, other)
        await change(right)
        await switchTo(left, id)
        const peer = await state("owner-back", true)
        expect.soft(peer.views).toMatchObject([{ id, draft: picture }, { draft: empty }])
        expect.soft(peer.processes).toHaveLength(0)
        expect.soft(peer.received).toHaveLength(0)
        return
      }
      if (key === "own-image" || key === "own-refused") {
        const refused = key === "own-refused"
        if (refused) {
          await attach(left, "A")
          await refusal(left, "A")
          await refuseEnter(left)
        }
        const wanted = refused ? body("A") : picture
        expect(await draft(left)).toEqual(wanted)
        const peer = await begin(right, "B", false)
        expect(peer.host).toBe("claude")
        const changed = await change(left)
        const ready = await state("visible", true)
        expect.soft(ready.views).toMatchObject([{ id: changed, draft: after ? wanted : empty }, { id: peer.id, draft: textOnly("B") }])
        expect.soft(ready.processes).toHaveLength(1)
        expect.soft(ready.received).toHaveLength(0)
        if (!after) return
        expect.soft(ready.stored.ids).toEqual([other, peer.id, changed])
        if (!refused) {
          await switchTo(left, other)
          await switchTo(left, changed)
        }
        await send(left, "antigravity", wanted)
        const end = await state("final")
        expect.soft(end.views[1]).toMatchObject({ id: peer.id, draft: textOnly("B"), sent: { texts: [], files: [] } })
        expect.soft(end.processes.map(p => [p.host, p.alive])).toEqual([["claude", true], ["antigravity", true]])
        expect.soft(end.received).toHaveLength(1)
        return
      }

      await switchTo(left, other)
      if (key === "immediate") {
        await refusal(right, "B")
        await refuseEnter(right)
        await state("refused-visible", true)
        await switchTo(right, other)
      } else {
        await failOnce(page, true)
        await input(right).fill("B only")
        await page.waitForFunction(() => performance.getEntriesByName("tc819-held").length === 1)
        await input(right).press("Enter")
        await expect(input(right)).toHaveValue("")
        if (edit) {
          await input(right).fill("later")
          await attach(right, "B")
        }
        await state("held", true)
        if (key !== "edit-here") await switchTo(right, other)
        await page.evaluate(() => { window.dispatchEvent(new Event("tc819-release")) })
        await rejected(page, errors)
        if (key === "edit-here") {
          const visible = await state("refused-visible", true)
          if (after) expect.soft(visible.views[1].draft).toEqual({ text: "later", files: ["B.png"] })
          await switchTo(right, other)
        }
      }
      await state("both-away")
      const first = key === "late-A" || key === "immediate" ? left : right
      await switchTo(first, id)
      await state("first-back", true)
      await switchTo(first === left ? right : left, id)
      const restored = await state("restored", true)
      expect(restored.processes).toHaveLength(0)
      expect(restored.received).toHaveLength(0)
      if (after) {
        expect.soft(restored.views).toMatchObject([{ id, draft: picture },
          { id, draft: edit ? { text: "later", files: ["B.png"] } : textOnly("B") }])
        if (edit) {
          await input(right).fill("")
          await removeImage(right)
          await switchTo(right, other)
          await switchTo(right, id)
          await state("cleared-later", true)
        }
        await send(right, "claude", textOnly("B"))
        await switchTo(left, other)
        await switchTo(left, id)
        const final = await state("owner-back", true)
        expect.soft(final.views[0]).toMatchObject({ id, draft: picture })
        expect.soft(final.received).toHaveLength(1)
        expect.soft(final.processes).toHaveLength(1)
      } else {
        // Measure the old mixed payload only where B's actual text returned to B's pane.
        const b = restored.views[1].draft
        if (key === "late-B" && b?.text === "B only") await send(right, "claude", b)
        log(key + " baseline", { separated: restored.views[0].draft?.files.length === 1 &&
          b?.text === (edit ? "later" : "B only") && !b.files.includes("A.png") })
      }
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
