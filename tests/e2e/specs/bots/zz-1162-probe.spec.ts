import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import type { ObsidianSession } from "../../obsidian/launch"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, taskRow, todayKey } from "../../helpers/aiTask"
import { botView, makeBot } from "../../helpers/bots"
import { type FakeAgent, reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"

// A probe, not a test of behaviour: why a message is not sent to a Bot after
// Obsidian 1.16.2 reloads. It writes what it sees as `[probe]` lines and
// expects only its own setup.

test.use({ isolatedHome: true })
test.setTimeout(150_000)

type Watched = typeof window & { probeLog?: string[]; probeNote?: (what: string) => void }

const say = (text: string): void => console.log(`[probe] ${process.platform} ${text}`)

/** Before anything of Obsidian: where a pressed key goes, and who keeps it from going on. */
function watchKeys(): void {
  const log: string[] = ((window as Watched).probeLog = [])
  const note = ((window as Watched).probeNote = (what: string) => void log.push(`${Math.round(performance.now())} ${what}`))
  const name = (target: EventTarget | null): string => {
    if (!(target instanceof Element)) return target === window ? "window" : "document"
    return `${target.tagName}.${target.className}${target.isConnected ? "" : " (gone)"}`
  }
  const callers = (): string => (new Error().stack ?? "").split("\n").slice(3, 9).map((line) => line.trim().replace(/^at /, "")).join(" < ")
  for (const type of ["keydown", "keyup", "pointerdown", "focusin", "focusout", "compositionstart"]) {
    window.addEventListener(type, (event) => {
      const { key, isComposing } = event as KeyboardEvent
      note(`${type} ${key ?? ""} on ${name(event.target)}${isComposing ? " composing" : ""} focused=${document.hasFocus()}`)
    }, true)
  }
  window.addEventListener("keydown", (event) => note(`keydown ${event.key} came back to window, prevented=${event.defaultPrevented}`))
  for (const method of ["preventDefault", "stopPropagation", "stopImmediatePropagation"] as const) {
    const original = Reflect.get(Event.prototype, method)
    Event.prototype[method] = function (this: Event) {
      if (this.type === "keydown") note(`${method} of ${(this as KeyboardEvent).key}: ${callers()}`)
      original.call(this)
    }
  }
}

/** What the chat does with a message: its own methods, as they are called. */
async function watchChat(page: Page, viewType: string): Promise<void> {
  await page.evaluate(
    ([id, type]) => {
      type Any = Record<string, unknown>
      const note = (window as Watched).probeNote ?? (() => undefined)
      const plugin = window.app.plugins.plugins[id] as Any
      const leaves = window.app.workspace.getLeavesOfType(type) as { view: Any }[]
      const views = leaves.map(({ view }) => (view.chat ?? view) as Any)
      note(`${views.length} views of ${type}`)
      const short = (value: unknown): string => {
        if (value === undefined || value === null || typeof value !== "object") return String(value)
        const { text, id: own, kind, status, phase } = value as Any
        const parts = Object.entries({ text, id: own, kind, status, phase: (phase as Any | undefined)?.kind }).filter(([, part]) => typeof part === "string")
        return `{${parts.map(([key, part]) => `${key}:${String(part)}`).join(" ")}}`
      }
      const wrapped = new Set<object>()
      const wrap = (of: string, target: Any | undefined, methods: string[]): void => {
        const proto = target && (Object.getPrototypeOf(target) as Any)
        if (!proto || wrapped.has(proto)) return
        wrapped.add(proto)
        for (const method of methods) {
          const original = proto[method]
          if (typeof original !== "function") {
            note(`no ${of}.${method}`)
            continue
          }
          proto[method] = function (this: unknown, ...args: unknown[]) {
            const from = (new Error().stack ?? "").split("\n").slice(2, 5).map((line) => line.trim().replace(/^at /, "").replace(/\(.*/, "")).join("<")
            note(`${of}.${method}(${args.map(short).join(", ")}) from ${from}`)
            const result = Reflect.apply(original, this, args) as unknown
            if (result instanceof Promise) {
              result.then((value) => note(`${of}.${method} gave ${short(value)}`), (error) => note(`${of}.${method} failed: ${String(error)}`))
            }
            return result
          }
        }
      }
      for (const view of views) {
        const { shown, conversation, chatTab, screen } = view as { shown?: Any; conversation?: Any; chatTab?: Any; screen?: Any }
        note(`shown ${short(shown)} conversation ${short(conversation)} session=${String(conversation?.sessionId)} resuming=${String(!!chatTab?.resuming)} checking=${String(chatTab?.checking)}`)
        wrap("view", view, ["send", "submitRight", "giveBack", "fill", "buildChat", "leaveChat", "openRun", "connectPast", "resumeAlone", "learnMode", "watchManager", "bringDraftBack", "startInput", "takeDraft"])
        wrap("composer", screen?.composer as Any | undefined, ["submit", "restore", "replaceDraft", "destroy"])
        wrap("conversation", conversation, ["send", "takeQueue"])
      }
      wrap("manager", plugin.aiTaskManager as Any, ["resumeAgentSession", "stopRun", "releaseRun"])
    },
    [PLUGIN_ID, viewType] as const,
  )
}

interface Ground {
  obsidian: ObsidianSession
  agent: FakeAgent
  chat: (page: Page) => Locator
  viewType: string
}

const input = (page: Page, { chat }: Ground): Locator => chat(page).locator("textarea.ai-chat__input")

async function printLog(page: Page, label: string): Promise<void> {
  const lines = await page.evaluate(() => (window as Watched).probeLog?.splice(0) ?? [])
  for (const line of lines) say(`${label} | ${line.slice(0, 420)}`)
}

/** Everything that tells whether a message went. */
async function look(ground: Ground, label: string, when: string): Promise<boolean> {
  const { page } = ground.obsidian
  const state = await page.evaluate(({ id, type }) => {
    const active = document.activeElement
    const box = active?.closest(".ai-chat") ?? document.querySelector(".ai-chat")
    const { aiTaskManager } = window.app.plugins.plugins[id] as { aiTaskManager?: { getRuns(): { id: string; status: string }[] } }
    const leaf = (window.app.workspace as unknown as { activeLeaf?: { view?: { getViewType(): string } } }).activeLeaf
    return {
      input: Array.from(document.querySelectorAll<HTMLTextAreaElement>("textarea.ai-chat__input"), (el) => el.value),
      active: `${active?.tagName}.${active?.className}`,
      said: Array.from(box?.querySelectorAll('[data-kind="user"]') ?? [], (el) => el.textContent),
      leaf: leaf?.view?.getViewType(),
      views: window.app.workspace.getLeavesOfType(type).length,
      runs: aiTaskManager?.getRuns().map(({ status }) => status),
      notices: Array.from(document.querySelectorAll(".notice"), (el) => el.textContent),
      end: Array.from(box?.querySelectorAll(".ai-chat__card, .ai-chat__failure, .ai-chat__working") ?? [], (el) => el.textContent),
    }
  }, { id: PLUGIN_ID, type: ground.viewType })
  const sent = ground.agent.messages().filter((text) => text.includes("And now?")).length
  say(`${label} ${when}: sent=${sent} ${JSON.stringify(state)}`)
  return sent > 0
}

async function opened(ground: Ground, how: "reloaded" | "quit" | "killed"): Promise<void> {
  const { obsidian, agent, chat } = ground
  await obsidian.page.evaluate(() => (window.app.workspace as unknown as { saveLayout(): Promise<void> }).saveLayout())
  if (how === "reloaded") {
    await obsidian.page.addInitScript(watchKeys)
    await obsidian.page.reload()
    await obsidian.page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, { timeout: 60_000 })
  } else {
    // What is on the disk is written a while later.
    if (how === "killed") await obsidian.page.waitForTimeout(8_000)
    await obsidian.reopen({ killed: how === "killed" })
    await obsidian.page.evaluate(watchKeys)
  }
  await enableAiTasks(obsidian.page, agent.cli)
  await expect(chat(obsidian.page).locator(".ai-chat__reply")).toHaveText("Hello.")
}

type Way = "enter" | "button" | "typed"

async function write(ground: Ground, way: Way): Promise<void> {
  const { page } = ground.obsidian
  if (way === "typed") {
    await input(page, ground).focus()
    await page.keyboard.type("And now?", { delay: 30 })
    await page.keyboard.press("Enter")
    return
  }
  await input(page, ground).fill("And now?")
  if (way === "enter") await input(page, ground).press("Enter")
  else await ground.chat(page).locator(".ai-chat__send").click()
}

/** Sends once; what is not sent by then is sent again with Enter, and then with the button. */
async function trySending(ground: Ground, label: string, way: Way): Promise<void> {
  const { page } = ground.obsidian
  await watchChat(page, ground.viewType)
  await look(ground, label, "before")
  await write(ground, way)
  let isSent = false
  for (const ms of [200, 800, 2_000, 7_000]) {
    await page.waitForTimeout(ms)
    isSent = await look(ground, label, `${way} +${ms}`)
    if (isSent) break
  }
  await printLog(page, label)
  await page.screenshot({ path: test.info().outputPath("after-first.png") })
  say(`${label} => ${isSent ? "SENT" : "NOT SENT"} by the first ${way}`)
  if (!isSent) {
    await input(page, ground).press("Enter")
    await page.waitForTimeout(4_000)
    isSent = await look(ground, label, "second Enter")
    await printLog(page, label)
    say(`${label} => ${isSent ? "SENT" : "NOT SENT"} by the second Enter`)
  }
  if (!isSent) {
    await ground.chat(page).locator(".ai-chat__send").click()
    await page.waitForTimeout(4_000)
    isSent = await look(ground, label, "button")
    await printLog(page, label)
    say(`${label} => ${isSent ? "SENT" : "NOT SENT"} by the button`)
  }
  await page.waitForTimeout(3_000)
  await look(ground, label, "at the end")
  say(`${label} => messages ${JSON.stringify(ground.agent.messages().map((text) => text.slice(-20)))}`)
}

const TURNS = [[reply("Hello.")], [reply("Let me see.")]]

async function withBot(obsidian: ObsidianSession, home: string, readable = false): Promise<Ground> {
  const agent = writeFakeAgent(home, { turns: TURNS, readable })
  const ground: Ground = { obsidian, agent, viewType: "taskchute-bot", chat: (page) => botView(page).locator(".ai-chat") }
  const { page } = obsidian
  await enableAiTasks(page, agent.cli)
  await makeBot(page)
  await input(page, ground).fill("How are things?")
  await input(page, ground).press("Enter")
  await expect(ground.chat(page).locator(".ai-chat__reply")).toHaveText("Hello.")
  await expect(ground.chat(page).locator(".ai-chat__working")).toHaveCount(0)
  return ground
}

const BOT: Record<string, { how?: "quit" | "killed"; readable?: boolean; way?: Way; first?: (page: Page, ground: Ground) => Promise<void> }> = {
  "at once, Enter": {},
  "at once, the button": { way: "button" },
  "at once, typed": { way: "typed" },
  "after 3 s, Enter": { first: (page) => page.waitForTimeout(3_000) },
  "after 20 s, Enter": { first: (page) => page.waitForTimeout(20_000) },
  "a press in the box first": { first: (page, ground) => input(page, ground).click() },
  "a press on the tab first": { first: (page, { chat }) => chat(page).locator(".ai-chat__tab").first().getByRole("tab").click() },
  "the window resized first": { first: (page) => page.setViewportSize({ width: 1400, height: 880 }) },
  "a readable history": { readable: true },
  "Obsidian quit, Enter": { how: "quit" },
  "Obsidian quit, the button": { how: "quit", way: "button" },
  "Obsidian quit, a press in the box first": { how: "quit", first: (page, ground) => input(page, ground).click() },
  "Obsidian killed, Enter": { how: "killed" },
}

for (const [title, { how = "reloaded", readable, way = "enter", first }] of Object.entries(BOT)) {
  test(`bot: ${title}`, async ({ obsidian, home }) => {
    const ground = await withBot(obsidian, home!, readable)
    await opened(ground, how)
    await first?.(obsidian.page, ground)
    await trySending(ground, `bot: ${title}`, way)
  })
}

const TASK = `${TASK_FOLDER}/Draft the page.md`
const right = (page: Page): Locator => page.locator(".mod-right-split .ai-chat")

for (const how of ["reloaded", "quit"] as const) {
  test(`task: ${how}`, async ({ obsidian, home }) => {
    const agent = writeFakeAgent(home!, { turns: TURNS })
    const ground: Ground = { obsidian, agent, viewType: "taskchute-ai-chat", chat: right }
    const { page } = obsidian
    await enableAiTasks(page, agent.cli)
    await createNotes(page, {
      [TASK]: ["---", "tags: [task]", `target_date: "${await todayKey(page)}"`, "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "Draft it.", ""].join("\n"),
    })
    await openTaskChute(page)
    await taskRow(page, TASK).locator(".play-stop-button").click()
    await expect(right(page).locator(".ai-chat__reply")).toHaveText("Hello.", { timeout: 20_000 })
    await opened(ground, how)
    await trySending(ground, `task: ${how}`, "enter")
  })

  test(`chat on the right: ${how}`, async ({ obsidian, home }) => {
    const agent = writeFakeAgent(home!, { turns: TURNS })
    const ground: Ground = { obsidian, agent, viewType: "taskchute-ai-chat", chat: right }
    const { page } = obsidian
    await enableAiTasks(page, agent.cli)
    await page.setViewportSize({ width: 1920, height: 900 })
    await page.evaluate(async () => {
      const { workspace } = window.app as unknown as { workspace: { getRightLeaf(split: boolean): { setViewState(state: object): Promise<void> }; revealLeaf(leaf: object): Promise<void> } }
      const leaf = workspace.getRightLeaf(false)
      await leaf.setViewState({ type: "taskchute-ai-chat", active: true })
      await workspace.revealLeaf(leaf)
    })
    const showList = right(page).getByRole("button", { name: "Show the list" })
    if (await showList.isVisible()) await showList.click()
    await right(page).locator(".ai-chat__list-nav").getByRole("button", { name: "New chat" }).click()
    await input(page, ground).fill("How are things?")
    await input(page, ground).press("Enter")
    await expect(right(page).locator(".ai-chat__reply")).toHaveText("Hello.")
    await expect(right(page).locator(".ai-chat__working")).toHaveCount(0)
    await opened(ground, how)
    await trySending(ground, `chat on the right: ${how}`, "enter")
  })
}
