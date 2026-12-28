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

const cases = [
  "split-LR-none", "split-RL-none", "revisit-LR-L", "revisit-RL-R", "pair-LR-stop-R", "pair-RL-stop-L",
  "stale-image-B-editor", "stale-text-B-editor", "stale-image-B-switch", "stale-text-B-switch",
  "reverse-image", "reverse-text", "owner-remove", "owner-send", "owner-close", "owner-untouched",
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
  test("shared draft " + key, async ({ obsidian: { page, errors }, home }) => {
    test.setTimeout(65000)
    if (!home) throw Error("Missing isolated home")
    const stop = key.startsWith("pair")
    const revisit = key.startsWith("revisit")
    const branch = stop || revisit || key.startsWith("split")
    const reverse = key.startsWith("reverse")
    const agent = writeFakeAgent(home, stop ? { turns: [["until-stopped"]] } : {})
    await enableAiTasks(page, agent.cli)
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
    const prompts = () => agent.received().filter(m => m.method === "session/prompt").map(({ params }) => {
      const blocks = params.prompt as { type: string; text?: string; data?: string }[]
      const text = blocks.map(b => b.text ?? "").join("\n")
      const count = (value: string) => text.split(value).length - 1
      return {
        session: params.sessionId, A: count("A only"), B: count("B only"),
        instruction: count("Course instruction"), memory: count("Course memory"),
        images: blocks.filter(b => b.type === "image").map(b => b.data === images.A ? "A" : b.data === images.B ? "B" : "unknown"),
      }
    })
    const processes = () => agent.received().filter(m => m.method === "started").map(({ params }) => {
      const pid = Number(params.pid)
      return { pid, alive: Number.isInteger(pid) && pid > 0 && existsSync("/proc/" + pid) }
    })
    const state = async (step: string, png = false) => {
      const views = []
      const count = await panes(page).count()
      for (let i = 0; i < count; i++) {
        const chat = paneChat(page, i)
        const sent = chat.locator('[data-kind="user"]')
        views.push({ bot: await course(page).nth(i).getAttribute("data-bot"), id: await active(chat).count() ? await tabId(chat) : null, tabs: await ids(chat),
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
      expect(r.host).toBe("claude")
      expect(r.room).toBeTruthy()
      return r
    }
    const send = async (chat: Locator, who: Side, imageOnly = false) => {
      await input(chat).press("Enter")
      await expect.poll(() => prompts().length, { timeout: 15000 }).toBe(1)
      await expect(active(chat)).toHaveAttribute("data-chat", /^ai-run-/)
      const run = await sessionFor((await tabId(chat))!)
      if (!stop) await expect(chat.locator(".ai-chat__reply").last()).toContainText("Done.", { timeout: 10000 })
      await page.waitForTimeout(450)
      await state("sent", true)
      expect.soft(prompts()).toEqual([{ session: run.session, A: +(who === "A" && !imageOnly), B: +(who === "B"),
        instruction: 1, memory: 1, images: [who] }])
      expect.soft(await draft(chat)).toEqual(empty)
      return run.id
    }
    await choose(left, "Claude")
    const other = (await tabId(left))!
    if (!branch) await choose(left, "Claude")
    const id = (await tabId(left))!
    expect(id).toMatch(/^new:claude:/)
    if (!branch && !reverse) {
      expect(other).not.toBe(id)
      await attach(left, "A")
      await closePane(page, 0)
      await openCenter(page)
      await expect(active(left)).toHaveAttribute("data-chat", id)
      expect(await draft(left)).toEqual(picture)
    }
    await openCenter(page)
    await page.waitForTimeout(650)
    await expect(course(page)).toHaveCount(1)
    await expect(active(left)).toHaveAttribute("data-chat", id)
    const record = after && key === "stale-image-B-editor"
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
      expect(both.views).toMatchObject([{ bot, id, draft: branch || reverse ? empty : picture }, { bot, id, draft: empty }])
      expect(both.processes).toHaveLength(0)
      expect(both.received).toHaveLength(0)
      if (branch) {
        const first = key.includes("-LR-") ? "A" : "B"
        const second = first === "A" ? "B" : "A"
        const sides = { A: left, B: right }
        const start = async (who: Side) => {
          const chat = sides[who]
          expect(await tabId(chat)).toBe(id)
          expect(await draft(chat)).toEqual(empty)
          await attach(chat, who)
          await input(chat).fill(body(who).text)
          await expect(active(chat)).toHaveAttribute("data-chat", /^ai-run-/)
          await state("promoted-" + who)
          const run = await sessionFor((await tabId(chat))!)
          await state("started-" + who, true)
          expect.soft(await draft(chat)).toEqual(body(who))
          expect.soft(prompts()).toHaveLength(0)
          return run
        }
        const one = await start(first)
        const two = await start(second)
        expect(one.id).not.toBe(two.id)
        expect(one.session).not.toBe(two.session)
        expect(one.room).toBe(two.room)
        const ordered = [one.id, two.id]
        const expected = after ? ordered : [one.id]
        const check = async (step: string) => {
          const current = await state(step)
          expect.soft(current.stored.ids).toEqual(expected)
          expect.soft(current.stored.active).toBe(one.id)
          expect.soft(current.processes.map(p => p.alive)).toEqual([true, true])
          expect.soft(current.views[first === "A" ? 0 : 1].id).toBe(one.id)
          expect.soft(current.views[second === "A" ? 0 : 1].id).toBe(two.id)
        }
        await check("independent")
        if (revisit) {
          expect(await send(sides[first], first)).toBe(one.id)
          expect.soft(await draft(sides[second])).toEqual(body(second))
          await check("one sent")
          await closePane(page, second === "A" ? 0 : 1)
          await state("only sender open")
          await splitRight(page)
          if (key === "revisit-RL-R") {
            // The surviving B pane is now on the left. Its new split is on the right.
            const selected = (chat: Locator) => chat.evaluate(el => {
              type Chat = { shown?: { runId?: string }; conversation?: { sessionId?: string } }
              type Leaf = { view: { containerEl: HTMLElement; chat?: Chat } }
              const workspace = window.app.workspace as unknown as { getLeavesOfType(type: string): Leaf[] }
              const view = workspace.getLeavesOfType("taskchute-bot").find(l => l.view.containerEl.contains(el))?.view
              const row = el.querySelector(".ai-chat__tab-row")!
              return {
                width: row.clientWidth,
                layout: row.querySelector(".ai-chat__tab-one") ? "one" : "tabs",
                title: row.querySelector(".ai-chat__tab-one .ai-chat__tab-name, .is-active .ai-chat__tab-name")?.textContent,
                run: view?.chat?.shown?.runId, session: view?.chat?.conversation?.sessionId,
              }
            })
            const options = async (chat: Locator, side: string) => {
              const current = await selected(chat)
              const open = chat.getByRole("button", { name: "Open chats", exact: true })
              const popup = await open.isVisible()
              if (popup) await open.click()
              const rows = popup ? page.locator(".menu:visible .menu-item:visible") : chat.locator(".ai-chat__tab:visible")
              await rows.first().waitFor({ state: "visible", timeout: 4000 })
              const choices = await rows.evaluateAll(nodes => nodes.map(node => ({
                title: (node.querySelector(".menu-item-title, .ai-chat__tab-name") ?? node).textContent?.trim(),
                id: node.getAttribute("data-chat"), checked: node.matches(".is-active,.is-checked,[aria-checked=true]"),
              })))
              log(key + " " + side, { current, popup, choices })
              await state(side + "-options", true)
              expect.soft(current).toMatchObject({ title: "B only", run: one.id, session: one.session })
              expect.soft(current.layout).toBe(current.width < 340 ? "one" : "tabs")
              expect.soft(choices.map(c => c.title)).toContain("B only")
              if (side === "left" && popup) {
                await page.keyboard.press("Escape")
                await rows.first().waitFor({ state: "hidden" })
              }
              return { rows, choices, popup }
            }
            const checkDelivery = (data: Awaited<ReturnType<typeof state>>) => {
              expect.soft(data.received).toEqual([{ session: one.session, A: 0, B: 1, instruction: 1, memory: 1, images: ["B"] }])
              expect.soft(data.processes.map(p => p.alive)).toEqual([true, true])
              expect.soft(data.runs.map(r => r.id).sort()).toEqual([...ordered].sort())
              expect.soft(data.stored.ids).toEqual(expected)
            }
            const reopened = await state("reopened", true)
            checkDelivery(reopened)
            const sender = { bot, draft: empty, sent: { texts: ["B only"], files: ["B.png"] } }
            expect.soft(reopened.views).toMatchObject([sender, sender])
            const survivor = await options(left, "left")
            const { rows, choices, popup } = await options(right, "right")
            const matches = choices.filter(c => c.title === "New chat")
            if (matches.length !== 1) {
              log(key + " not selectable", { target: two.id, matches: matches.length })
              expect.soft(after).toBe(false)
              expect.soft(choices.map(c => c.title)).toEqual(["B only"])
              expect.soft(survivor.choices.map(c => c.title)).toEqual(["B only"])
              checkDelivery(await state("unavailable", true))
              return
            }
            const row = rows.nth(choices.indexOf(matches[0]))
            if (!popup) expect(await row.getAttribute("data-chat")).toBe(two.id)
            const label = row.locator(popup ? ".menu-item-title" : ".ai-chat__tab-open")
            await (popup && !await label.count() ? row : label).click({ timeout: 4000 })
            await page.waitForTimeout(500)
            const result = await state("selected", true)
            const a = await selected(right)
            const b = await selected(left)
            log(key + " selection", { target: two.id, a, b })
            expect.soft(after).toBe(true)
            expect.soft(a).toMatchObject({ title: "New chat", run: two.id, session: two.session })
            expect.soft(b).toMatchObject({ title: "B only", run: one.id, session: one.session })
            expect.soft(result.views).toMatchObject([sender, { bot, draft: body("A"), sent: { texts: [], files: [] } }])
            expect.soft(result.stored.active).toBe(two.id)
            checkDelivery(result)
            return
          }
        } else {
          if (stop) {
            const sending = sides[second]
            expect(await send(sending, second)).toBe(two.id)
            await closeTab(sending)
            const modal = page.locator(".taskchute-confirm-modal")
            await expect(modal).toBeVisible()
            await state("confirm", true)
            await modal.getByRole("button", { name: "Cancel" }).click()
            await page.waitForTimeout(500)
            await check("cancel")
            expect.soft(await draft(sides[first])).toEqual(body(first))
            await closeTab(sending)
            await modal.getByRole("button", { name: "Stop and close" }).click()
            await expect.poll(() => processes().map(p => p.alive), { timeout: 12000 }).toEqual([true, false])
            const kept = await state("stopped", true)
            expect.soft(kept.stored.ids).toEqual([one.id])
            expect.soft(await tabId(sides[first])).toBe(one.id)
            expect.soft(await draft(sides[first])).toEqual(body(first))
          }
          await closePane(page, 1)
          await closePane(page, 0)
          await state("both closed")
          await openCenter(page)
        }
        const restored = revisit ? right : left
        await expect(active(restored)).toHaveAttribute("data-chat", one.id)
        const opened = await state("reopened", true)
        const wanted = stop ? [one.id] : expected
        expect.soft(opened.stored.ids).toEqual(wanted)
        expect.soft(await ids(restored)).toEqual(wanted)
        if (revisit) {
          expect.soft(await tabId(left)).toBe(one.id)
          expect.soft(await draft(left)).toEqual(empty)
          expect.soft(await draft(right)).toEqual(empty)
          expect.soft(opened.views[0].sent).toEqual({ texts: [body(first).text], files: body(first).files })
        } else expect.soft(await draft(restored)).toEqual(body(first))
        if (!stop && (await ids(restored)).includes(two.id)) {
          await switchTo(restored, two.id)
          await state("second", true)
          expect.soft(await draft(restored)).toEqual(body(second))
          if (revisit) expect.soft(await tabId(left)).toBe(one.id)
          await switchTo(restored, one.id)
          expect.soft(await draft(restored)).toEqual(revisit ? empty : body(first))
        } else log(key + " second not offered", { id: two.id, explicitlyClosed: stop })
        const end = await state("final")
        expect.soft(end.stored.ids).toEqual(wanted)
        expect.soft(end.received).toHaveLength(+(stop || revisit))
        expect.soft(end.processes.map(p => p.alive)).toEqual([true, !stop])
        expect.soft(end.runs.filter(r => r.status === "running").map(r => r.id).sort()).toEqual((stop ? [one.id] : ordered).sort())
        return
      }

      const owner = reverse ? right : left
      const peer = reverse ? left : right
      const clear = !key.startsWith("owner-")
      const switchPeer = key.endsWith("-switch")
      const sendX = key === "owner-send"
      const dropX = key === "owner-close"
      const loss = clear && !after
      const wanted = key === "owner-remove" || sendX || dropX || loss ? empty : picture
      if (reverse) {
        await attach(owner, "A")
        await switchTo(owner, other)
        await switchTo(owner, id)
      }
      const seen = await state("before edit")
      expect(seen.views[reverse ? 1 : 0]).toMatchObject({ id, draft: picture })
      expect(seen.views[reverse ? 0 : 1]).toMatchObject({ id, draft: empty })
      let target = id
      if (clear) {
        const eraseText = key.includes("text")
        if (eraseText) {
          await failOnce(page)
          await input(peer).fill("B only")
          await rejected(page, errors)
        } else await attach(peer, "B")
        expect(await draft(peer)).toEqual(eraseText ? { text: "B only", files: [] } : { text: "", files: ["B.png"] })
        expect(await draft(owner)).toEqual(picture)
        await state("edited", true)
        if (record) await page.waitForTimeout(950)
        if (eraseText) await input(peer).fill("")
        else await removeImage(peer)
        expect(await draft(peer)).toEqual(empty)
        await state("removed", true)
        if (record) await page.waitForTimeout(750)
        if (switchPeer) {
          await switchTo(peer, other)
          expect(await draft(peer)).toEqual(empty)
          await switchTo(owner, other)
          expect(await draft(owner)).toEqual(empty)
          await switchTo(owner, id)
          await state("return while split", true)
          expect.soft(await draft(owner)).toEqual(wanted)
        }
      } else if (key === "owner-remove") await removeImage(owner)
      else if (sendX) target = await send(owner, "A", true)
      else if (dropX) {
        await closeTab(owner)
        target = other
        await expect(active(owner)).toHaveAttribute("data-chat", target)
      }
      expect.soft(await draft(peer)).toEqual(empty)
      expect.soft(await draft(owner)).toEqual(clear && !switchPeer ? picture : wanted)
      const ownerFirst = !clear
      await closePane(page, ownerFirst || reverse ? 0 : 1)
      await state("first-close", true)
      if (ownerFirst) {
        await switchTo(left, other)
        expect.soft(await draft(left)).toEqual(empty)
        if (key !== "owner-untouched") {
          await switchTo(left, id)
          expect.soft(await draft(left)).toEqual(empty)
          await state("old peer after action")
        }
      } else {
        expect.soft(await tabId(left)).toBe(id)
        expect.soft(await draft(left)).toEqual(switchPeer ? wanted : picture)
      }
      if (record) await page.waitForTimeout(700)
      await closePane(page, 0)
      const closedPanes = await state("both-closed")
      const expectedIds = dropX ? [other] : [other, target]
      expect.soft(closedPanes.stored.ids).toEqual(expectedIds)
      await openCenter(page)
      await expect(course(page)).toHaveCount(1)
      await expect(input(left)).toBeVisible()
      await page.waitForTimeout(450)
      const reopened = await state("reopened", true)
      expect.soft(await ids(left)).toEqual(expectedIds)
      if (clear) {
        expect.soft(reopened.views[0].id).toBe(id)
        expect.soft(reopened.views[0].draft).toEqual(wanted)
      }
      if (record) await page.waitForTimeout(1200)
      await switchTo(left, other)
      expect.soft(await draft(left)).toEqual(empty)
      await state("sibling")
      if (!dropX) await switchTo(left, target)
      await page.waitForTimeout(400)
      const again = await state("original-again", true)
      log(key + " verdict", { id, target, loss, actual: again.views[0], keptOnce: clear && again.views[0].draft?.files.length === 1 })
      expect.soft(again.stored.ids).toEqual(expectedIds)
      expect.soft(again.views[0]).toMatchObject({ bot, id: target, draft: wanted })
      expect.soft(again.views[0].sent.files).toEqual(sendX ? ["A.png"] : [])
      expect.soft(again.processes.map(p => p.alive)).toEqual(sendX ? [true] : [])
      expect.soft(again.received).toHaveLength(+sendX)
      if (record) await page.waitForTimeout(1300)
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
