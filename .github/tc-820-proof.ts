import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { mkdirSync, writeFileSync } from "node:fs"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks } from "../../helpers/aiTask"
import { botView, makeBot } from "../../helpers/bots"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"

const after = process.env.EDITION === "after"
const file = (name: string) => process.env.PROOF + "/" + process.env.EDITION + "-" + name
const save = (name: string, result: unknown) => writeFileSync(file(name + ".json"), JSON.stringify(result, null, 2), { flag: "wx" })
const mouse = (...args: string[]) => execFileSync("xdotool", args, { encoding: "utf8" }).trim()
const paneOf = (page: Page) => page.locator(".mod-right-split .ai-chat")
const history = (page: Page) => page.evaluate(id => window.app.commands.executeCommandById(id), PLUGIN_ID + ":open-session-history")
const answer = "Start with the course outline, then prepare the exercises."

async function resize(page: Page, width: number) {
  await page.evaluate(px => {
    const ws = window.app.workspace as unknown as { rightSplit: { setSize(n: number): void } }
    ws.rightSplit.setSize(px)
  }, width)
  await expect(paneOf(page)).toHaveCSS("width", width + "px")
}

async function wide(page: Page, home: string) {
  const win = mouse("search", "--onlyvisible", "--class", "obsidian").split("\n").at(-1)!
  expect(win).toMatch(/^\d+$/)
  mouse("windowmove", win, "0", "0", "windowsize", win, "1440", "900", "windowfocus", win)
  mouse("mousemove", "0", "0")
  await page.setViewportSize({ width: 1440, height: 900 })
  const agent = writeFakeAgent(home, { turns: [[reply(answer)]] })
  await enableAiTasks(page, agent.cli)
  await history(page)
  await expect(paneOf(page).locator(".ai-chat__new")).toBeVisible()
  await resize(page, 800)
  return agent
}

async function start(page: Page, click = (el: Locator) => el.click()) {
  const pane = paneOf(page)
  await click(pane.locator(".ai-chat__new"))
  await click(page.locator(".menu-item", { hasText: "Claude" }).first())
  await expect(pane.locator(".ai-chat__input")).toBeVisible()
}

async function send(page: Page, text: string) {
  const pane = paneOf(page)
  const input = pane.locator(".ai-chat__input")
  await input.pressSequentially(text, { delay: 55 })
  await input.press("Enter")
  await expect(pane.locator(".ai-chat__user-text")).toHaveText(text)
  await expect(pane.locator(".ai-chat__reply")).toHaveText(answer)
}

async function sample(pane: Locator, name: string) {
  const boxes = await pane.evaluate(root => {
    const box = (el: Element | null) => {
      if (!el || !el.getClientRects().length) return null
      const { left, right, width, height } = el.getBoundingClientRect()
      return { left, right, width, height }
    }
    const toggle = root.querySelector<HTMLButtonElement>(".ai-chat__toggle-list")
    return {
      toggle: toggle && { disabled: toggle.disabled, opacity: getComputedStyle(toggle).opacity, color: getComputedStyle(toggle).color },
      focused: root.contains(document.activeElement) ? document.activeElement?.className : null,
      pane: box(root)!, list: box(root.querySelector(".ai-chat__list")),
      chat: box(root.querySelector(".ai-chat__chat")), tabs: box(root.querySelector(".ai-chat__pane-tabs")),
      savedWidth: window.app.loadLocalStorage("taskchute-plus.ai-chat-list-width.v1"),
      closed: window.app.loadLocalStorage("taskchute-plus.ai-chat-list-closed.v1"),
    }
  })
  save(name, boxes)
  await pane.screenshot({ path: file(name + ".png") })
  return boxes
}

test("compare the same chat at 800, 640 and 639 px", async ({ obsidian: { page }, home }) => {
  await wide(page, home!)
  const pane = paneOf(page)
  await start(page)
  await send(page, "Course planning")
  await expect(pane.locator(".ai-chat__row:visible").first()).toBeVisible()
  for (const width of [800, 640]) {
    await resize(page, width)
    await expect(pane.locator(".ai-chat__list")).toBeVisible()
    const { list, chat, tabs } = await sample(pane, "wide-" + width)
    expect(list?.width).toBe(after ? 240 : 280)
    expect(after ? list?.left : list?.right).toBe(after ? chat?.right : chat?.left)
    expect(tabs?.left).toBe(chat?.left)
    expect(tabs?.right).toBe(chat?.right)
  }
  await resize(page, 639)
  await expect(pane.locator(".ai-chat__list")).toBeHidden()
  await expect(pane.locator(".ai-chat__toggle-list")).toBeHidden()
  expect((await sample(pane, "narrow-chat")).chat?.width).toBe(639)
  await pane.locator(".ai-chat__back").click()
  await expect(pane.locator(".ai-chat__chat")).toBeHidden()
  expect((await sample(pane, "narrow-list")).list?.width).toBe(639)
  await pane.locator(".ai-chat__pane-tabs").getByRole("tab").click()
  await expect(pane.locator(".ai-chat__reply")).toHaveText(answer)
  await expect(pane.locator(".ai-chat__list")).toBeHidden()
})

test("Command center keeps its list on the left", async ({ obsidian: { page }, home }) => {
  await enableAiTasks(page, writeFakeAgent(home!).cli)
  await makeBot(page)
  const view = botView(page)
  const list = (await view.locator(".bot-view__list").boundingBox())!
  const main = (await view.locator(".bot-view__main").boundingBox())!
  save("command-center", { list, main })
  await view.screenshot({ path: file("command-center.png") })
  expect(list.width).toBeGreaterThan(0)
  expect(list.x + list.width).toBeLessThanOrEqual(main.x)
  await expect(view.locator(".ai-chat__toggle-list")).toHaveCount(0)
})

if (after) {
  test("Tab reaches the divider before the list and expanding at the limit preserves the preferred width", async ({ obsidian: { page }, home }) => {
    await wide(page, home!)
    await start(page)
    const pane = paneOf(page)
    await pane.locator(".ai-chat__open-tab-close").focus()
    await page.keyboard.press("Tab")
    await expect(pane.locator(".ai-chat__new")).toBeFocused()
    const stops: string[] = []
    for (let i = 0; i < 40; i++) {
      const stop = await pane.evaluate(root => {
        const el = document.activeElement!
        return { inside: root.contains(el), tag: el.tagName, cls: el.className, list: !!el.closest(".ai-chat__list") }
      })
      stops.push(stop.tag + " " + stop.cls)
      if (!stop.inside || stop.list) break
      await page.keyboard.press("Tab")
    }
    save("tab", stops)
    const order = ["ai-chat__new", "ai-chat__toggle-list", "ai-chat__input", "taskchute-resize-handle", "ai-chat__list-nav-button"]
    expect(stops.flatMap(stop => order.filter(cls => stop.split(" ").includes(cls)))).toEqual(order)
    await expect(pane.locator(".ai-chat__list button").first()).toBeFocused()
    const divider = pane.locator(":scope > .taskchute-resize-handle")
    const list = pane.locator(".ai-chat__list")
    const drag = async (dx: number) => {
      const edge = (await divider.boundingBox())!
      await page.mouse.move(edge.x, edge.y + 150)
      await page.mouse.down()
      await expect(divider).toHaveClass(/is-dragged/)
      await page.mouse.move(edge.x + dx, edge.y + 150, { steps: 12 })
      await page.mouse.up()
      await expect(divider).not.toHaveClass(/is-dragged/)
    }
    await drag(-180)
    await expect(list).toHaveCSS("width", "420px")
    expect((await sample(pane, "preferred")).savedWidth).toBe(420)
    for (const action of ["drag", "ArrowLeft"]) {
      await resize(page, 640)
      await expect(list).toHaveCSS("width", "320px")
      if (action === "drag") await drag(-40)
      else {
        await divider.focus()
        await expect(divider).toBeFocused()
        await page.keyboard.press("ArrowLeft")
      }
      const limited = await sample(pane, "limit-" + action)
      expect(limited.list?.width).toBe(320)
      expect(limited.savedWidth).toBe(420)
      await resize(page, 800)
      await expect(list).toHaveCSS("width", "420px")
      expect((await sample(pane, "restored-" + action)).savedWidth).toBe(420)
    }
    await resize(page, 640)
    await expect(list).toHaveCSS("width", "320px")
    await drag(20)
    await resize(page, 800)
    await expect(list).toHaveCSS("width", "300px")
    expect((await sample(pane, "intentional-shrink")).savedWidth).toBe(300)
  })

  test("closed preference survives the last tab and two Obsidian restarts", async ({ obsidian, home }) => {
    test.setTimeout(120_000)
    const { cli } = await wide(obsidian.page, home!)
    let pane = paneOf(obsidian.page)
    await start(obsidian.page)
    const border = (await pane.locator(":scope > .taskchute-resize-handle").boundingBox())!
    await obsidian.page.mouse.move(border.x, border.y + 150)
    await obsidian.page.mouse.down()
    await obsidian.page.mouse.move(border.x - 72, border.y + 150, { steps: 12 })
    await obsidian.page.mouse.up()
    await expect(pane.locator(".ai-chat__list")).toHaveCSS("width", "312px")
    await pane.locator(".ai-chat__toggle-list").click()
    await expect(pane.locator(".ai-chat__list")).toBeHidden()
    await pane.locator(".ai-chat__open-tab-close").click()
    await expect(pane.locator(".ai-chat__open-tab")).toHaveCount(0)
    const fallback = async (name: string) => {
      await expect(pane.locator(".ai-chat__list button").first()).toBeInViewport()
      await expect(pane.locator(".ai-chat__toggle-list")).toBeDisabled()
      const data = await sample(pane, name)
      expect(data.list?.width).toBe(312)
      expect(data.savedWidth).toBe(312)
      expect(data.closed).toBe(true)
      await start(obsidian.page)
      await expect(pane.locator(".ai-chat__list")).toBeHidden()
      expect((await sample(pane, name + "-chat")).chat?.width).toBe(800)
    }
    await fallback("last-tab")
    const restart = async () => {
      await obsidian.reopen()
      const { page } = obsidian
      await page.setViewportSize({ width: 1440, height: 900 })
      await enableAiTasks(page, cli)
      await page.evaluate(async () => {
        const ws = window.app.workspace
        const leaf = ws.getLeavesOfType("taskchute-ai-chat")[0]
        if (leaf) await (ws as unknown as { revealLeaf(leaf: unknown): Promise<void> }).revealLeaf(leaf)
      })
      pane = paneOf(page)
      await resize(page, 800)
    }
    await restart()
    await fallback("restart-closed")
    await pane.locator(".ai-chat__toggle-list").click()
    await expect(pane.locator(".ai-chat__list")).toHaveCSS("width", "312px")
    await restart()
    await start(obsidian.page)
    await expect(pane.locator(".ai-chat__list")).toBeVisible()
    const open = await sample(pane, "restart-open")
    expect(open.closed).toBeFalsy()
    expect(open.list?.width).toBe(312)
  })

  test("Open AI chats reveals the list after collapse and Enter transfers focus when the row disappears", async ({ obsidian: { page, vaultDir }, home }) => {
    const folder = home + "/.claude/projects/p"
    mkdirSync(folder, { recursive: true })
    const outline = Array.from({ length: 50 }, (_, i) => "Lesson " + (i + 1) + " covers the next exercise.").join("\n\n")
    writeFileSync(folder + "/77777777-7777-4777-8777-777777777777.jsonl", [
      { type: "user", uuid: "a", parentUuid: null, cwd: vaultDir, message: { role: "user", content: "Earlier outline" } },
      { type: "assistant", uuid: "b", parentUuid: "a", cwd: vaultDir, message: { id: "m", role: "assistant", content: [{ type: "text", text: outline }] } },
      { type: "ai-title", aiTitle: "Earlier outline" },
    ].map(line => JSON.stringify(line)).join("\n") + "\n")
    const agent = await wide(page, home!)
    await start(page)
    const pane = paneOf(page)
    await pane.locator(".ai-chat__toggle-list").click()
    await expect(pane.locator(".ai-chat__list")).toBeHidden()
    await page.evaluate(() => (window.app.workspace as unknown as { rightSplit: { collapse(): void } }).rightSplit.collapse())
    await expect(pane).not.toBeInViewport()
    await history(page)
    await expect(pane.locator(".ai-chat__list")).toBeInViewport({ ratio: 1 })
    await expect(pane.locator(".ai-chat__toggle-list")).toBeDisabled()
    expect((await sample(pane, "open-history")).closed).toBe(true)
    await pane.locator(".ai-chat__open-tab-button").click()
    await expect(pane.locator(".ai-chat__input")).toBeVisible()
    await expect(pane.locator(".ai-chat__list")).toBeHidden()
    await send(page, "Current outline")
    const input = pane.locator(".ai-chat__input")
    const toggle = pane.locator(".ai-chat__toggle-list")
    await expect(input).toHaveValue("")
    const expected = ["Current outline"]
    const submit = async (kind: string) => {
      const before = agent.messages()
      expect.soft(before).toEqual(expected)
      await expect(input).toBeFocused()
      await page.keyboard.press("Enter")
      await expect(input).toHaveValue("")
      await expect(pane.locator(".ai-chat__user-text").last()).toHaveText("Next lesson")
      if (kind === "run") await expect(pane.locator(".ai-chat__reply")).toHaveCount(2)
      await expect(pane.locator(".ai-chat__reply").last()).toHaveText(answer)
      expected.push("Next lesson")
      await expect.poll(() => agent.messages().length).toBeGreaterThanOrEqual(expected.length)
      const received = agent.messages()
      save("sent-" + kind, { before, received, count: received.length - before.length })
      expect.soft(received).toEqual(expected)
    }
    for (const [kind, title] of [["run", "Current outline"], ["session", "Earlier outline"]]) {
      await history(page)
      const row = pane.locator(".ai-chat__row[data-" + kind + "]:visible .ai-chat__row-self", { hasText: title }).first()
      await expect(row).toBeVisible()
      await expect(toggle).toBeDisabled()
      await row.focus()
      await expect(row).toBeFocused()
      await sample(pane, "row-" + kind)
      await expect(row).toBeFocused()
      const events = await pane.evaluateHandle(root => {
        const trace: string[] = []
        const record = (event: Event) => {
          trace.push([event.type, (event.target as Element).tagName, (event as InputEvent).inputType,
            event.isTrusted, event.defaultPrevented].join(" "))
        }
        for (const type of ["keydown", "focusin", "beforeinput", "input", "keyup"]) {
          root.addEventListener(type, record, { once: true })
        }
        return trace
      })
      await page.keyboard.press("Enter")
      await expect(pane.locator(".ai-chat__list")).toBeHidden()
      await expect(pane.locator(".ai-chat__user-text")).toHaveText(title)
      await expect(input).toBeFocused()
      const afterEnter = await input.inputValue()
      const trace = await events.jsonValue()
      await page.keyboard.type("Next lesson")
      const afterTyping = await input.inputValue()
      save("enter-" + kind, { trace, afterEnter, afterTyping })
      expect.soft(trace.join(" "), kind + " Enter events").not.toContain("insertLineBreak")
      expect.soft(afterEnter, kind + " after Enter").toBe("")
      expect.soft(afterTyping, kind + " after typing").toBe("Next lesson")
      expect((await sample(pane, "focus-" + kind)).closed).toBe(true)
      if (kind === "run") await submit(kind)
    }
    await expect(pane.locator(".ai-chat__reply")).toContainText("Lesson 50")
    const messages = pane.locator(".ai-chat__messages")
    for (const state of ["closed", "open"]) {
      if (state === "open") await toggle.click()
      await sample(pane, "long-" + state)
      const scroll = await messages.evaluate(el => {
        const r = el.getBoundingClientRect()
        const y = r.top + r.height / 2
        const dividerHits = Array.from({ length: 16 }, (_, i) => i + 1).filter(dx =>
          document.elementFromPoint(r.right - dx, y)?.closest(".taskchute-resize-handle"))
        return { scrollTop: el.scrollTop, overflow: el.scrollHeight - el.clientHeight,
          gutter: r.width - el.clientWidth, dividerHits, right: r.right, y,
          lastLineBottom: el.querySelector(".ai-chat__reply")!.getBoundingClientRect().bottom, bottom: r.bottom }
      })
      save("scroll-" + state, scroll)
      if (state === "open") {
        await page.mouse.move(scroll.right - 12, scroll.y)
        await page.mouse.wheel(0, -240)
        await page.waitForTimeout(500)
        save("wheel", { before: scroll.scrollTop, after: await messages.evaluate(el => el.scrollTop) })
      }
    }
    await toggle.click()
    await expect(input).toHaveValue("Next lesson")
    await input.focus()
    await submit("session")
    await sample(pane, "session-after-send")
    expect(agent.messages()).toEqual(expected)
  })

  test("Search keeps Enter and a read-only row returns focus to the toggle", async ({ obsidian: { page, vaultDir }, home }) => {
    const agent = await wide(page, home!)
    const pane = paneOf(page)
    const list = pane.locator(".ai-chat__list")
    const toggle = pane.locator(".ai-chat__toggle-list")
    await start(page)
    await toggle.click()
    await expect(list).toBeHidden()
    await history(page)
    const folder = vaultDir + "/TaskChute/AI/Chats"
    mkdirSync(folder, { recursive: true })
    const at = Date.now() - 3600000
    writeFileSync(folder + "/elsewhere.json", JSON.stringify({
      version: 1, id: "elsewhere", host: "codex", name: "Compare the prices", startedAt: at,
      updatedAt: at, project: "Projects/Course site.md", status: "succeeded", outputs: [],
    }))
    const row = list.locator('.ai-chat__row[data-elsewhere="elsewhere"]:visible .ai-chat__row-self')
    await expect(row).toContainText("Another computer", { timeout: 20000 })
    await list.getByRole("button", { name: "Search", exact: true }).click()
    const search = list.locator(".ai-chat__list-search input")
    await expect(search).toBeFocused()
    await search.fill("unrelated")
    await expect(row).toHaveCount(0)
    await search.fill("")
    await page.keyboard.type("prices")
    await page.keyboard.press("Enter")
    await expect(search).toBeFocused()
    await expect(search).toHaveValue("prices")
    await expect(row).toBeVisible()
    await sample(pane, "search")
    await row.focus()
    await expect(row).toBeFocused()
    await page.keyboard.press("Enter")
    await expect(pane.locator(".ai-chat__card")).toContainText("This chat was started on another computer")
    await expect(pane.locator(".ai-chat__input")).toHaveCount(0)
    await expect(list).toBeHidden()
    await expect(toggle).toBeFocused()
    await sample(pane, "read-only")
    await page.keyboard.press("Enter")
    await expect(list).toBeVisible()
    await expect(search).toHaveValue("prices")
    expect(agent.messages()).toEqual([])
  })

  test("record real drags, toggle and a second chat while closed", async ({ obsidian: { page }, home }) => {
    await wide(page, home!)
    await start(page)
    await send(page, "Course planning")
    const pane = paneOf(page)
    const list = pane.locator(".ai-chat__list")
    await expect(list.locator(".ai-chat__row:visible", { hasText: "Course planning" }).first()).toBeInViewport()
    const toggle = pane.locator(".ai-chat__toggle-list")
    const box = (await pane.boundingBox())!
    const origin = await page.evaluate(() => ({ x: window.screenX, y: window.screenY + window.outerHeight - window.innerHeight }))
    const move = (x: number, y: number) => mouse("mousemove", String(Math.round(x + origin.x)), String(Math.round(y + origin.y)))
    const pause = (ms = 600) => page.waitForTimeout(ms)
    const click = async (el: Locator) => {
      await expect(el).toBeVisible()
      const r = (await el.boundingBox())!
      move(r.x + r.width / 2, r.y + r.height / 2)
      await pause(350)
      mouse("mousedown", "1")
      await pause(110)
      mouse("mouseup", "1")
      await pause()
    }
    const drag = async (dx: number, width: number) => {
      const edge = (await pane.locator(":scope > .taskchute-resize-handle").boundingBox())!
      move(edge.x, edge.y + 200)
      await pause(350)
      mouse("mousedown", "1")
      for (let i = 1; i <= 20; i++) {
        move(edge.x + dx * i / 20, edge.y + 200)
        await pause(40)
      }
      mouse("mouseup", "1")
      await pause()
      await expect(list).toHaveCSS("width", width + "px")
      const data = await sample(pane, "drag-" + width)
      expect(data.savedWidth).toBe(width)
      expect(data.chat?.left).toBe(box.x)
    }
    const input = process.env.DISPLAY + "+" + Math.round(origin.x + box.x) + "," + Math.round(origin.y + box.y)
    const video = spawn("ffmpeg", ["-loglevel", "error", "-f", "x11grab", "-draw_mouse", "1", "-framerate", "24",
      "-video_size", "800x" + 2 * Math.floor(box.height / 2), "-i", input, "-c:v", "libx264", "-preset", "ultrafast",
      "-crf", "12", process.env.RUNNER_TEMP + "/sidebar.mkv"], { stdio: ["pipe", "ignore", "inherit"] })
    const closed = once(video, "close")
    try {
      await pause(1600)
      await drag(110, 180)
      await drag(-120, 300)
      await click(toggle)
      await expect(list).toBeHidden()
      expect((await sample(pane, "closed")).chat).toMatchObject({ left: box.x, width: 800 })
      await start(page, click)
      await expect(pane.locator(".ai-chat__open-tab")).toHaveCount(2)
      await expect(list).toBeHidden()
      await send(page, "Workshop plan")
      await expect(list).toBeHidden()
      expect((await sample(pane, "second")).chat).toMatchObject({ left: box.x, width: 800 })
      await pause(900)
      await click(toggle)
      await expect(list).toBeVisible()
      await expect(list.locator(".ai-chat__row:visible", { hasText: "Workshop plan" }).first()).toBeInViewport()
      move(box.x + 60, box.y + 220)
      await pause(1000)
      const reopened = await sample(pane, "reopened")
      expect(reopened.chat?.left).toBe(box.x)
      expect(reopened.list?.width).toBe(300)
      await pause(700)
    } finally {
      video.stdin.end("q")
      expect((await closed)[0]).toBe(0)
    }
  })
}
