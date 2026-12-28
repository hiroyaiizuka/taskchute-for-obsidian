import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { appendFileSync, existsSync } from "node:fs"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks } from "../../helpers/aiTask"
import { makeBot } from "../../helpers/bots"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"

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
    return Object.values(all ?? {})[0] ?? { ids: [], active: "" }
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

const cases = ["Bclose", "Bsingle", "Bconfirm", "Bcancel", "Bscreen", "closeBview", "extra", "extraKeep", "Bclose-sent", "extra-sent"]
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
  test("split removed " + key, async ({ obsidian: { page }, home }) => {
    test.setTimeout(65000)
    if (!home) throw Error("Missing isolated home")
    const busy = key === "Bconfirm" || key === "Bcancel"
    const claude = writeFakeAgent(home, busy ? {
      turns: [[reply("Working"), { waitMs: 10500 }, reply("Done.")]], answersTo: { "B only": "Done." },
    } : {})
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
      return { host, pid, run: params.runId, alive: Number.isInteger(pid) && pid > 0 && existsSync("/proc/" + pid) }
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
          return { width: row?.clientWidth, narrow: !!row?.querySelector(".ai-chat__tab-one"),
            title: row?.querySelector(".ai-chat__tab-one .ai-chat__tab-name, .is-active .ai-chat__tab-name")?.textContent,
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
    const extra = key.startsWith("extra")
    const keep = key === "extraKeep"
    const early = key.endsWith("-sent")
    const record = after && (key === "Bclose" || key === "Bsingle")
    const start = async (chat: Locator, who: Side) => {
      await attach(chat, who)
      await input(chat).fill(who + " only")
      await expect(active(chat)).toHaveAttribute("data-chat", /^ai-run-/)
      const run = await sessionFor((await tabId(chat))!)
      expect(run.host).toBe("claude")
      expect(await draft(chat)).toEqual(body(who))
      await state("started-" + who, true)
      return run
    }
    type Run = Awaited<ReturnType<typeof sessionFor>>
    const send = async (chat: Locator, who: Side, run: Run) => {
      const index = chat === left ? 0 : 1
      const ready = await state("before-send-" + who, true)
      expect(ready.views[index]).toMatchObject({ bot, current: run.id, session: run.session,
        draft: body(who), sent: { texts: [], files: [] } })
      expect(ready.received.some(r => r.session === run.session)).toBe(false)
      if (record) await page.waitForTimeout(750)
      await input(chat).press("Enter")
      await expect.poll(() => prompts().length, { timeout: 15000 }).toBe(ready.received.length + 1)
      await expect(chat.locator(".ai-chat__reply").last()).toContainText(busy && who === "A" ? "Working" : "Done.")
      await page.waitForTimeout(400)
      const sent = await state("sent-" + who, true)
      expect.soft(sent.received.filter(r => r.session === run.session)).toEqual([{
        host: run.host, session: run.session, A: +(who === "A"), B: +(who === "B"),
        instruction: 1, memory: 1, images: [who] }])
      expect.soft(sent.views[index]).toMatchObject({ bot, current: run.id, draft: empty,
        sent: { texts: [who + " only"], files: [who + ".png"] } })
      if (record) await page.waitForTimeout(750)
    }
    const past = async (who: Side, label: string, chooseItem: boolean) => {
      await panes(page).nth(1).locator(".bot-view__rows").getByRole("button", { name: "Past chats" }).click()
      await expect(page.locator(".prompt-input:visible, .ai-chat__past-choice:visible, .suggestion-empty:visible").first()).toBeVisible()
      await page.waitForTimeout(450)
      const entries = page.locator(".ai-chat__past-choice:visible")
      const target = entries.filter({ hasText: who + " only" })
      const found = await target.count()
      log(key + " history-" + label, { titles: await entries.allTextContents(), who, found })
      await state("past-" + label, true)
      if (record) await page.waitForTimeout(700)
      if (!chooseItem || found !== 1) {
        await page.keyboard.press("Escape")
        return found
      }
      await target.click()
      await page.waitForTimeout(550)
      await state("chosen-" + label, true)
      return found
    }
    const pick = async (chat: Locator, target: string, label: string) => {
      const open = chat.getByRole("button", { name: "Open chats", exact: true })
      const popup = await open.isVisible()
      if (popup) await open.click()
      const rows = popup ? page.locator(".menu:visible .menu-item:visible") : chat.locator(".ai-chat__tab:visible")
      await rows.first().waitFor({ state: "visible" })
      const choices = await rows.evaluateAll(nodes => nodes.map(node => ({
        title: (node.querySelector(".menu-item-title, .ai-chat__tab-name") ?? node).textContent?.trim(),
        id: node.getAttribute("data-chat"),
      })))
      const list = await saved(page)
      const index = popup ? list.ids.indexOf(target) : choices.findIndex(c => c.id === target)
      log(key + " candidates-" + label, { popup, choices, target, index })
      await state("choices-" + label, true)
      if (index < 0 || index >= choices.length) {
        if (popup) await page.keyboard.press("Escape")
        return false
      }
      await rows.nth(index).locator(popup ? ".menu-item-title" : ".ai-chat__tab-open").click()
      await page.waitForTimeout(500)
      return true
    }
    const sideInput = async () => {
      await page.keyboard.press("Control+p")
      const search = page.locator(".prompt-input:visible")
      await search.fill("Open AI chats", { timeout: 4000 })
      const command = page.locator(".suggestion-item:visible", { hasText: "Open AI chats" })
      await page.waitForTimeout(350)
      await state("side-command", true)
      await command.first().click({ timeout: 4000 })
      const side = page.locator(".mod-right-split .ai-chat:visible")
      await choose(side, "Antigravity")
      await input(side).fill("Side only")
      await expect.poll(async () => (await runs()).some(r => r.host === "antigravity" && !r.room && r.session)).toBe(true)
      await page.waitForTimeout(850)
      await state("side-typed", true)
      const selected = page.locator(".mod-right-split .workspace-tabs").filter({ has: page.locator(".ai-chat:visible") })
        .locator(".workspace-tab-header.is-active:visible")
      log(key + " side-header", { types: await selected.evaluateAll(nodes => nodes.map(n => n.getAttribute("data-type"))) })
      await selected.click({ button: "middle", timeout: 4000 })
      await expect(side).toHaveCount(0)
      await page.waitForTimeout(500)
      return state("side-closed", true)
    }
    let other: string | undefined
    if (key !== "Bsingle") {
      await choose(left, "Claude")
      other = (await tabId(left))!
    }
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
      const first = await start(left, "A")
      const keepFirst = keep || key === "Bcancel"
      const waitForFirstExit = async () => {
        await expect.poll(() => processes().find(p => p.host === "claude")?.alive).toBe(false)
        await expect.poll(async () => (await runs()).some(r => r.id === first.id)).toBe(false)
      }
      if (extra) {
        if (!keep) {
          await left.locator(".ai-chat__attachment.is-image button").click()
          await input(left).fill("")
          expect(await draft(left)).toEqual(empty)
        }
        expect(await pick(left, other!, "sibling")).toBe(true)
        await expect(active(left)).toHaveAttribute("data-chat", other!)
        const sideClosed = await sideInput()
        expect.soft(sideClosed.received).toHaveLength(0)
        expect.soft(sideClosed.stored.ids).toContain(first.id)
        expect(await pick(left, first.id, "old")).toBe(true)
        await state("old-clicked", true)
        if (!keep) await waitForFirstExit()
        await expect(active(left)).toHaveAttribute("data-chat", keep ? first.id : other!)
        const at = await state("reselected", true)
        expect.soft(at.stored.ids.includes(first.id)).toBe(keep)
        expect.soft(at.views[0].draft).toEqual(keep ? body("A") : empty)
      } else {
        await send(left, "A", first)
        expect(await past("A", "first", true)).toBe(1)
        await expect(active(right)).toHaveAttribute("data-chat", first.id)
        await expect(right.locator(".ai-chat__user-text")).toHaveText("A only")
        if (key === "Bscreen") {
          await closePane(page, 1)
          await splitRight(page)
          const again = await state("screen-only", true)
          expect(again.views).toMatchObject([{ current: first.id }, { current: first.id }])
          expect(again.stored.ids).toEqual([other, first.id])
          expect(again.processes.map(p => p.alive)).toEqual([true])
          expect(again.received).toHaveLength(1)
          return
        }
        await closeTab(right)
        if (busy) {
          const modal = page.locator(".modal", { hasText: "Stop the AI and close?" })
          await expect(modal).toBeVisible()
          await state("confirmation", true)
          await modal.getByRole("button", { name: keepFirst ? "Cancel" : "Stop and close" }).click()
          await expect(modal).toHaveCount(0)
        }
        if (keepFirst) {
          const cancel = await state("cancel", true)
          expect(cancel.views.map(v => v.current)).toEqual([first.id, first.id])
          expect(cancel.processes.map(p => p.alive)).toEqual([true])
          await expect(right.locator(".ai-chat__reply").last()).toContainText("Done.", { timeout: 18000 })
          expect(await pick(right, id, "original")).toBe(true)
        } else await waitForFirstExit()
      }
      await expect(active(right)).toHaveAttribute("data-chat", id)
      expect(await draft(right)).toEqual(empty)
      const firstResult = await state("original", true)
      expect.soft(firstResult.stored.ids.includes(first.id)).toBe(keepFirst)
      expect.soft(firstResult.received).toHaveLength(extra ? 0 : 1)
      const second = await start(right, "B")
      expect(second.id).not.toBe(first.id)
      expect(second.session).not.toBe(first.session)
      if (early) await send(right, "B", second)
      const bothDone = await state("both", true)
      const wanted = [...(other ? [other] : []), ...(keepFirst ? [first.id] : []), second.id]
      const expected = after || keepFirst
      if (expected) expect.soft(bothDone.stored.ids).toEqual(wanted)
      expect.soft(bothDone.views[0].draft).toEqual(firstResult.views[0].draft)
      expect.soft(bothDone.received).toHaveLength(Number(!extra) + Number(early))
      expect.soft(bothDone.processes.filter(p => p.host === "claude").map(p => p.alive)).toEqual([keepFirst, true])
      if (extra) expect.soft(bothDone.processes.filter(p => p.host === "antigravity").map(p => p.alive)).toEqual([true])

      await closePane(page, 1)
      if (key !== "closeBview") {
        await closePane(page, 0)
        await state("closed")
        await openCenter(page)
        await expect(course(page)).toHaveCount(1)
        await page.waitForTimeout(550)
      }
      const one = await state("one-pane", true)
      const originalPane = key === "Bsingle" ? await panes(page).first().elementHandle() : null
      await splitRight(page)
      const again = await state("reopened", true)
      expect.soft(again.received).toEqual(bothDone.received)
      expect.soft(again.processes).toEqual(bothDone.processes)
      expect.soft(again.stored.ids.includes(first.id)).toBe(keepFirst)
      expect.soft(again.runs.some(r => r.id === second.id && r.session === second.session && r.status === "running")).toBe(true)
      if (expected) expect.soft(again.stored.ids).toEqual(wanted)
      const found = await pick(right, second.id, "later")
      if (key === "Bsingle") {
        const selected = await state(found ? "restored" : "missing", true)
        const receipt = (who: Side, run: Run) => ({
          host: run.host, session: run.session, A: +(who === "A"), B: +(who === "B"),
          instruction: 1, memory: 1, images: [who],
        })
        expect(bothDone.processes.map(p => p.alive)).toEqual([false, true])
        for (const snap of [bothDone, one, again, selected]) {
          expect(snap.runs).toEqual([second])
          expect(snap.processes).toEqual(bothDone.processes)
          expect(snap.received).toEqual([receipt("A", first)])
          expect(snap.stored.ids).toEqual(after ? [second.id] : [""])
        }
        expect(found).toBe(after)
        if (!found) {
          for (const snap of [one, again, selected]) {
            for (const v of snap.views) expect(v.tabs).toEqual([""])
          }
          log(key + " missing-stop", { target: second.id, send: "unverified", history: "unverified" })
          return
        }
        const same = { bot, current: second.id, session: second.session }
        const unsent = { ...same, sent: { texts: [], files: [] } }
        expect(one.views).toMatchObject([{ ...unsent, draft: body("B") }])
        const holder = selected.views.findIndex(v => v.draft?.text === body("B").text)
        expect([0, 1]).toContain(holder)
        const retained = await panes(page).nth(holder).evaluate((el, original) => el === original, originalPane)
        log(key + " holder", { holder, retained })
        expect(retained).toBe(true)
        for (const snap of [again, selected]) {
          expect(snap.views).toHaveLength(2)
          expect(snap.views[holder]).toMatchObject({ ...unsent, draft: body("B") })
          expect(snap.views[1 - holder]).toMatchObject({ ...unsent, draft: empty })
        }
        await send(holder === 0 ? left : right, "B", second)
        const delivered = await state("before-history", true)
        const items = await past("B", "later", true)
        const final = await state("final", true)
        expect.soft(items).toBe(1)
        for (const snap of [delivered, final]) {
          expect.soft(snap.stored.ids).toEqual([second.id])
          expect.soft(snap.processes).toEqual(bothDone.processes)
          expect.soft(snap.runs).toEqual([second])
          expect.soft(snap.received).toEqual([receipt("A", first), receipt("B", second)])
          expect.soft(snap.views).toMatchObject([{ ...same, draft: empty }, { ...same, draft: empty }])
        }
        const history = { texts: ["B only"], files: ["B.png"] }
        expect.soft(delivered.views[holder].sent).toEqual(history)
        expect.soft(final.views[1].sent).toEqual(history)
        return
      }
      if (expected) expect.soft(found).toBe(true)
      if (found) {
        const selected = await state("restored", true)
        expect(selected.views[1]).toMatchObject({ bot, current: second.id, session: second.session,
          draft: early ? empty : body("B"), sent: early ? { texts: ["B only"], files: ["B.png"] } : { texts: [], files: [] } })
        expect.soft(selected.processes).toEqual(bothDone.processes)
        expect.soft(selected.received).toEqual(bothDone.received)
        if (!early) await send(right, "B", second)
      }
      const listed = await state("before-history", true)
      expect.soft(listed.processes).toEqual(bothDone.processes)
      expect.soft(listed.stored.ids.includes(first.id)).toBe(keepFirst)
      if (keep) expect.soft(listed.views[0].draft).toEqual(body("A"))
      const delivered = early || found
      expect.soft(listed.received).toHaveLength(Number(!extra) + Number(delivered))
      const items = await past("B", "later", delivered)
      expect.soft(items).toBe(Number(delivered))
      const final = await state("final", true)
      expect.soft(final.received).toEqual(listed.received)
      expect.soft(final.processes).toEqual(listed.processes)
      expect.soft(final.stored.ids.includes(first.id)).toBe(keepFirst)
      if (items === 1 && delivered) {
        expect.soft(final.views[1]).toMatchObject({ current: second.id, session: second.session,
          draft: empty, sent: { texts: ["B only"], files: ["B.png"] } })
      }
    } catch (error) {
      log(key + " visible-options", {
        past: await page.locator(".ai-chat__past-choice:visible").allTextContents(),
        openChats: await page.locator(".ai-chat__tab-item:visible").allTextContents(),
        modal: await page.locator(".modal:visible button").allTextContents(),
      })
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
