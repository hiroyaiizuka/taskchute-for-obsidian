import fs from "node:fs"
import path from "node:path"
import type { Locator, Page, TestInfo } from "@playwright/test"
import { expect } from "../fixtures"
import type { ObsidianSession } from "../obsidian/launch"
import { PLUGIN_ID, TASK_FOLDER, aiRuns, enableAiTasks, openTaskChute, rowState, taskRow, todayKey } from "./aiTask"
import { writeFakeAgent, type FakeAgent, type FakeAgentOptions } from "./fakeAgent"
import { readJsonFile } from "./readJsonFile"
import { createNotes } from "./vault"

// Device checks of what a person sent in a chat on the right. What counts is
// what the stand-in AI wrote down of every message it got, by the number of the
// conversation. The screen is read as well, but never decides alone.

/** The version before this change has no copies: there the same steps are only written down. */
export const isBefore = process.env.TC258_TARGET === "before"

export const TASK = `${TASK_FOLDER}/Write the page.md`
/** Two lines, so that a cut text shows. */
export const TEXTS = {
  first: "Keep the first heading (first).\nThen add a table of prices.",
  second: "Ask about the opening hours (second).\nAnd about the car park.",
  third: "Check every link (third).\nLeave out the old ones.",
  other: "Plan the newsletter (other).\nFour issues are enough.",
}

export interface StrictOptions extends FakeAgentOptions {
  /** It ends before it has put anything of its conversations down. */
  forgets?: boolean
}

/**
 * The stand-in of the suite, stricter where Claude Code is: a conversation it
 * has nothing of cannot be loaded, and nothing is taken while signed out.
 * Its source is changed after it is installed, so the helper of the suite stays as it is.
 */
export function strictAgent(home: string, { forgets = false, ...options }: StrictOptions = {}): FakeAgent {
  const agent = writeFakeAgent(home, options)
  const file = path.join(home, ".local", "bin", "claude-agent-acp.js")
  let source = fs.readFileSync(file, "utf8")
  const swap = (from: string, to: string) => {
    if (source.split(from).length !== 2) throw new Error(`The stand-in has changed: ${from}`)
    source = source.replace(from, () => to)
  }
  swap(
    'if (method === "session/new" || method === "session/load") {',
    `if (method === "session/load" && !fs.existsSync(file(params.sessionId))) throw { code: -32002, message: "Resource not found: " + params.sessionId }
    if (method === "session/prompt" && !signedIn) throw { code: -32000, message: "Authentication required" }
    if (method === "session/new" || method === "session/load") {`,
  )
  swap(
    "void answer(message).then((result) => send({ id: message.id, result }))",
    "void answer(message).then((result) => send({ id: message.id, result }), (error) => send({ id: message.id, error }))",
  )
  if (forgets) {
    swap(
      "const record = (entry) =>",
      `const write = fs.writeFileSync
fs.writeFileSync = (to, ...rest) => (String(to).startsWith(sessions) || String(to).startsWith(projects) ? undefined : write(to, ...rest))
const record = (entry) =>`,
    )
    // Its turns are told apart by what this process was asked, as nothing is on disk.
    swap("let steerTurn = null", "let steerTurn = null\n  let told = 0")
    swap('const said = history(sessionId).filter((item) => item.sessionUpdate === "user_message_chunk").length', "const said = told++")
  }
  fs.writeFileSync(file, source)
  return agent
}

export interface Delivery {
  session: string
  text: string
}

/** Every message the AI got, in order, with the number of the conversation it was sent to. */
export const deliveries = (agent: FakeAgent): Delivery[] =>
  agent
    .received()
    .filter(({ method }) => method === "session/prompt")
    .map(({ params }) => ({
      session: String(params.sessionId),
      text: (params.prompt as { type: string; text?: string }[])
        .filter(({ type }) => type === "text")
        .map(({ text }) => text)
        .join("\n"),
    }))

/** The conversations that got `text`, once for each time. */
export const reached = (agent: FakeAgent, text: string): string[] =>
  deliveries(agent)
    .filter((each) => each.text.includes(text))
    .map(({ session }) => session)

// ---- the pane ----

export const pane = (page: Page): Locator => page.locator(".mod-right-split .ai-chat").first()
export const box = (chat: Locator): Locator => chat.locator("textarea.ai-chat__input:not([readonly])")
export const queued = (chat: Locator): Locator => chat.locator(".ai-chat__queued")
const TITLES = /^(Delivery unconfirmed|Not sent|Draft)( · .+)?$/
/** The rows that lead to what is kept on this device. */
export const copies = (chat: Locator): Locator =>
  chat.locator(".ai-chat__list .ai-chat__row[data-run]").filter({ has: chat.page().locator(".nav-file-title-content", { hasText: TITLES }) })

export async function say(chat: Locator, text: string): Promise<void> {
  await box(chat).fill(text)
  await box(chat).press("Enter")
}

/** A notice comes over the buttons of the pane, and stays for as long as the mouse is on it. The mouse goes elsewhere, as a person's does. */
export async function noNotice(page: Page): Promise<void> {
  const notice = page.locator(".notice")
  if (!(await notice.count())) return
  await page.mouse.move(400, 500)
  await expect(notice).toHaveCount(0, { timeout: 15_000 }).catch(() => undefined)
  // One that stays is pressed away.
  for (let left = await notice.count(); left > 0; left -= 1) await notice.first().click({ timeout: 2_000 }).catch(() => undefined)
}

export async function openList(page: Page, chat = pane(page)): Promise<void> {
  const list = chat.locator(".ai-chat__list")
  if (!(await list.isVisible().catch(() => false))) {
    const back = chat.locator(".ai-chat__back")
    if (await back.isVisible().catch(() => false)) {
      await noNotice(page)
      await back.click()
    }
    else await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
  }
  await expect(list).toBeVisible()
  const all = list.locator(".ai-chat__list-tabs button", { hasText: /^All/ })
  if ((await all.count()) && (await all.getAttribute("aria-pressed")) !== "true") await all.click()
}

export async function openCopy(page: Page, chat = pane(page), at = 0): Promise<void> {
  await openList(page, chat)
  await expect(copies(chat).nth(at)).toBeVisible({ timeout: 20_000 })
  await copies(chat).nth(at).locator(".ai-chat__row-self").click()
  await expect(queued(chat).first()).toBeVisible({ timeout: 20_000 })
}

/**
 * Sends `text` from where `show` left it: from the box, or as one of what waits.
 * Nothing but this is pressed, so it goes out once at most.
 */
export async function sendShown(page: Page, text: string, how: string): Promise<void> {
  const chat = pane(page)
  if (how === "in the box") return box(chat).press("Enter")
  const now = inRow(chat, text, "Send now")
  if (!(await now.isEnabled())) await chat.getByRole("button", { name: "Resume conversation", exact: true }).click()
  await expect(now).toBeEnabled({ timeout: 30_000 })
  await now.click()
}

/** Opens the chat or the copy where `text` waits: in a chat that Obsidian was closed on it is behind the row of that chat. */
export async function openWaiting(page: Page, text: string): Promise<void> {
  expect(await show(page, text), "where it can be sent").toMatch(/^waits: /)
}

/** What waits, with its label, word for word. */
export const waits = (chat: Locator): Promise<string[]> =>
  queued(chat).evaluateAll((rows) =>
    rows.map((row) => `${row.querySelector(".ai-chat__queued-label")?.textContent ?? ""}: ${row.querySelector(".ai-chat__queued-text")?.textContent ?? ""}`),
  )

export const inRow = (chat: Locator, text: string, name: string): Locator =>
  queued(chat).filter({ hasText: text.split("\n")[0] }).getByRole("button", { name, exact: true })

export const dialog = (page: Page): Locator => page.locator(".taskchute-confirm-modal")

export async function answerDialog(page: Page, name: string): Promise<void> {
  await dialog(page).getByRole("button", { name, exact: true }).click()
  await expect(dialog(page)).toHaveCount(0)
}

/** × on the tab that is shown. */
export async function closeChat(page: Page, chat = pane(page), asks = true): Promise<void> {
  await noNotice(page)
  await chat.locator(".ai-chat__open-tab.is-active .ai-chat__open-tab-close").click()
  if (asks) await answerDialog(page, "Stop and close")
}

export async function newChat(page: Page, chat = pane(page)): Promise<void> {
  await openList(page, chat)
  await chat.locator(".ai-chat__list-nav").getByRole("button", { name: "New chat" }).click()
  await expect(box(chat)).toBeVisible()
}

// ---- the task ----

/** Half of the runs are with notes that have no number of their own yet, as those a person wrote by hand. */
export const taskIdLines = (file: string): string[] => (process.env.TC258_NOTE === "without-id" ? [] : [`taskId: tc-task-${file.replace(/\W+/g, "-").toLowerCase()}`])

export async function makeTask(page: Page, options: { prompt?: string; file?: string; project?: string } = {}): Promise<void> {
  const { prompt, file = TASK, project } = options
  await createNotes(page, {
    [file]: [
      "---",
      "tags: [task]",
      `target_date: "${await todayKey(page)}"`,
      ...taskIdLines(file),
      "ai_task: true",
      "ai_task_host: claude",
      ...(project ? [`project: "[[${project}]]"`] : []),
      "---",
      "",
      ...(prompt ? ["## Prompt", "", prompt, ""] : []),
    ].join("\n"),
  })
}

export async function play(page: Page, file = TASK): Promise<void> {
  await taskRow(page, file).locator(".play-stop-button").click()
}

export async function stopTask(page: Page, file = TASK): Promise<void> {
  await play(page, file)
  await expect.poll(() => rowState(taskRow(page, file))).toBe("done")
}

/** The rows of the task that are measured now: a chat that goes on after its row was done has a row of its own. */
export const measured = (page: Page, file = TASK): Locator => page.locator(`.taskchute-view-root .task-item[data-task-path="${file}"] .play-stop-button.stop`)

/** What the vault says of the timers that run. */
export async function timers(vaultDir: string): Promise<[string, string][]> {
  const file = path.join(vaultDir, "TaskChute", "Logs", "running-task.json")
  if (!fs.existsSync(file)) return []
  return (await readJsonFile<{ taskPath: string; startTime: string }[]>(file)).map(({ taskPath, startTime }) => [taskPath, startTime])
}

export const running = async (page: Page): Promise<number> =>
  (await aiRuns(page)).filter(({ status }) => status === "running" || status === "starting").length

/** × on a chat of a task that runs, and its timer has ended in the vault. */
export async function closeForGood(page: Page, vaultDir: string, chat = pane(page)): Promise<void> {
  await closeChat(page, chat)
  await expect.poll(() => timers(vaultDir), { timeout: 20_000 }).toEqual([])
}

/**
 * Obsidian writes its own settings in place for a moment after it was started. Closed in
 * the middle of that, it leaves them cut short. Gives what each file was at the first look.
 */
export async function settingsAtRest(vaultDir: string, page: Page): Promise<string[]> {
  // As its window closes, Obsidian writes app.json once more and ends without waiting for it: seen in 10 of 20
  // starts (run 52975552642). What it would write then is written now, while there is time.
  await page.evaluate(() => (window.app.vault as unknown as { saveConfig?(): Promise<void> }).saveConfig?.())
  const dir = path.join(vaultDir, ".obsidian")
  const look = () => fs.readdirSync(dir).filter((name) => name.endsWith(".json")).map((name) => {
    const file = path.join(dir, name)
    const text = fs.readFileSync(file, "utf8")
    let isWhole = true
    try { JSON.parse(text) } catch { isWhole = false }
    const age = Date.now() - fs.statSync(file).mtimeMs
    return { isAtRest: isWhole && age > 1_000, line: `${name}: ${text.length} characters, ${isWhole ? "whole" : "cut short"}, written ${Math.round(age)} ms ago` }
  })
  const first = look().map(({ line }) => line)
  await expect.poll(() => look().filter(({ isAtRest }) => !isAtRest).map(({ line }) => line), { timeout: 20_000 }).toEqual([])
  return first
}

/**
 * Looks at Obsidian's own settings all the time while it starts. The test tool loads its
 * page once more as soon as it is there: `reloadedAt` tells whether a file that was cut
 * short was so when that happened.
 */
export function watchSettings(vaultDir: string): { end(page: Page): Promise<object> } {
  const dir = path.join(vaultDir, ".obsidian")
  const seen: { at: number; name: string; length: number; isWhole: boolean }[] = []
  const last = new Map<string, string>()
  let isOn = true
  const look = () => {
    if (!isOn) return
    for (const name of ["app.json", "appearance.json", "core-plugins.json", "community-plugins.json"]) {
      let text: string
      try { text = fs.readFileSync(path.join(dir, name), "utf8") } catch { continue }
      if (last.get(name) === text) continue
      last.set(name, text)
      let isWhole = true
      try { JSON.parse(text) } catch { isWhole = false }
      seen.push({ at: Date.now(), name, length: text.length, isWhole })
    }
    setImmediate(look)
  }
  look()
  return {
    async end(page) {
      isOn = false
      const reloadedAt = Math.round(await page.evaluate(() => performance.timeOrigin))
      return { reloadedAt, seen: seen.map(({ at, ...rest }) => ({ ms: at - reloadedAt, ...rest })) }
    },
  }
}

/** Obsidian is closed and started again on the same vault and home. */
export async function reopen(obsidian: ObsidianSession, agent: FakeAgent, how?: { killed?: boolean }): Promise<Page> {
  await obsidian.reopen(how)
  await enableAiTasks(obsidian.page, agent.cli)
  await openTaskChute(obsidian.page)
  return obsidian.page
}

// ---- what is written down ----

/** The keys of this device's storage that hold `text`. */
export const onDevice = (page: Page, text: string): Promise<string[]> =>
  page.evaluate((wanted) => {
    const part = JSON.stringify(wanted).slice(1, -1)
    return Object.keys(localStorage)
      .filter((key) => (localStorage.getItem(key) ?? "").includes(part))
      .map((key) => key.replace(/^[0-9a-z]+-/, ""))
  }, text)

export interface Found {
  row: string
  how: string
}

/** What says that a text is still to be sent, and is there in full: in the chat that was cut off, in its box, or among what waits. */
export const isUnsent = ({ how }: Found): boolean => ["waits: Not sent", "in the box", "in the conversation: Not sent"].includes(how)

/** Where `text` is on the screen, in full, one entry for each time. */
const look = (chat: Locator, text: string): Promise<string[]> =>
  chat.evaluate((el, wanted) => {
      const has = (value: string | null | undefined) => !!value?.includes(wanted)
      const area = el.querySelector(".ai-chat__chat") ?? el
      return [
        ...Array.from(area.querySelectorAll(".ai-chat__queued"))
          .filter((row) => has(row.querySelector(".ai-chat__queued-text")?.textContent))
          .map((row) => `waits: ${row.querySelector(".ai-chat__queued-label")?.textContent}`),
        ...Array.from(area.querySelectorAll("textarea"))
          .filter((input) => has(input.value))
          .map((input) => (input.readOnly ? "kept draft" : "in the box")),
        ...Array.from(area.querySelectorAll(".ai-chat__user-text"))
          .filter((said) => has(said.textContent))
          .map((said) => {
            // One line stands below all that was not sent.
            let next = said.closest(".ai-chat__item")?.nextElementSibling
            while (next?.getAttribute("data-kind") === "user") next = next.nextElementSibling
            return next?.querySelector(".ai-chat__notice.is-info")?.textContent === "Not sent" ? "in the conversation: Not sent" : "in the conversation"
          }),
      ]
  }, text)

/** Opens every row of the list and says where `text` can be read. */
export async function readable(page: Page, text: string, chat = pane(page)): Promise<Found[]> {
  const found: Found[] = []
  const rows = chat.locator(".ai-chat__list .ai-chat__row:visible")
  await openList(page, chat)
  const count = await rows.count()
  for (let at = 0; at < count; at += 1) {
    await openList(page, chat)
    if (at >= (await rows.count())) break
    const row = rows.nth(at)
    const name = ((await row.locator(".nav-file-title-content").first().textContent()) ?? "").trim()
    await row.locator(".ai-chat__row-self").click()
    await page.waitForTimeout(1_500)
    for (const how of await look(chat, text)) found.push({ row: `row ${at}: ${name}`, how })
  }
  return found
}

/** The same, with the tabs that are open first. */
export async function everywhere(page: Page, text: string): Promise<Found[]> {
  const chat = pane(page)
  const found: Found[] = []
  if (await chat.isVisible().catch(() => false)) {
    const tabs = chat.locator(".ai-chat__open-tab-button")
    for (let at = 0; at < (await tabs.count()); at += 1) {
      await noNotice(page)
      await tabs.nth(at).click()
      await page.waitForTimeout(1_000)
      const name = ((await tabs.nth(at).textContent()) ?? "").trim()
      for (const how of await look(chat, text)) found.push({ row: `tab ${at}: ${name}`, how })
    }
  }
  return [...found, ...(await readable(page, text))]
}

/** What is on the device and behind every tab and row, 1.5 and 5 seconds after it was opened: for a text that is on no screen. */
export async function survey(page: Page): Promise<object[]> {
  const chat = pane(page)
  const seen: object[] = [await page.evaluate(() => Object.fromEntries(Object.keys(localStorage)
    .filter((key) => /ai-chat-(drafts|threads|recovery)|right-chat-tabs|ai-run-session/.test(key)).map((key) => [key, localStorage.getItem(key)])))]
  const screen = () => chat.evaluate((el) => {
    const texts = (selector: string) => Array.from(el.querySelectorAll(selector)).map((each) => each.textContent)
    return {
      tabs: Array.from(el.querySelectorAll(".ai-chat__open-tab")).map((tab) => [tab.textContent, tab.className]),
      waits: texts(".ai-chat__queued"), said: texts(".ai-chat__user-text"), card: texts(".ai-chat__card"),
      boxes: Array.from(el.querySelectorAll("textarea")).map((box) => [box.value, box.readOnly, box.offsetParent !== null]),
    }
  })
  const both = async (what: string) => {
    await page.waitForTimeout(1_500)
    seen.push({ what, after: 1.5, ...(await screen()) })
    await page.waitForTimeout(3_500)
    seen.push({ what, after: 5, ...(await screen()) })
  }
  await both("as it was")
  const tabs = chat.locator(".ai-chat__open-tab-button")
  for (let at = 0; at < (await tabs.count()); at += 1) {
    await tabs.nth(at).click()
    await both(`tab ${at}`)
  }
  const rows = chat.locator(".ai-chat__list .ai-chat__row:visible")
  await openList(page, chat)
  seen.push({ rows: await rows.evaluateAll((all) => all.map((row) => [row.textContent, { ...(row as HTMLElement).dataset }])) })
  const count = await rows.count()
  for (let at = 0; at < count; at += 1) {
    await openList(page, chat)
    if (at >= (await rows.count())) break
    await rows.nth(at).locator(".ai-chat__row-self").click()
    await both(`row ${at}`)
  }
  return seen
}

/** Shows `text` where a person can send it, in a box or among what waits, and says which. */
export async function show(page: Page, text: string): Promise<string> {
  const chat = pane(page)
  const sendable = async () => (await look(chat, text)).find((how) => how === "in the box" || how.startsWith("waits"))
  if (await chat.isVisible().catch(() => false)) {
    const tabs = chat.locator(".ai-chat__open-tab-button")
    for (let at = 0; at < (await tabs.count()); at += 1) {
      await tabs.nth(at).click()
      await page.waitForTimeout(1_000)
      const how = await sendable()
      if (how) return how
    }
  }
  const rows = chat.locator(".ai-chat__list .ai-chat__row:visible")
  await openList(page, chat)
  const count = await rows.count()
  for (let at = 0; at < count; at += 1) {
    await openList(page, chat)
    if (at >= (await rows.count())) break
    await rows.nth(at).locator(".ai-chat__row-self").click()
    await page.waitForTimeout(1_500)
    const how = await sendable()
    if (how) return how
  }
  const file = process.env.TC258_OBSERVATIONS
  if (file) fs.appendFileSync(file, `${JSON.stringify({ step: "nothing can send it", text, seen: await survey(page) })}\n`)
  throw new Error(`Nothing can send ${text}`)
}

/** Writes what happened to the evidence: the AI's own list, the rows, the device. */
export class Notes {
  private step = 0

  constructor(
    private readonly op: string,
    private readonly agent: FakeAgent,
    private readonly testInfo: TestInfo,
    private readonly texts: readonly string[],
  ) {}

  private put(value: object): void {
    const file = process.env.TC258_OBSERVATIONS
    if (file) fs.appendFileSync(file, `${JSON.stringify({ op: this.op, target: isBefore ? "before" : "after", ...value })}\n`)
  }

  async at(page: Page, what: string, more: object = {}): Promise<void> {
    this.step += 1
    const device: Record<string, string[]> = {}
    for (const text of this.texts) device[text.split("\n")[0]] = await onDevice(page, text)
    const notices = await page.locator(".notice").allTextContents()
    this.put({ step: this.step, what, deliveries: deliveries(this.agent), device, waits: await waits(pane(page)).catch(() => []), notices, ...more })
    const dir = process.env.TC258_SHOTS ?? this.testInfo.outputPath("shots")
    fs.mkdirSync(dir, { recursive: true })
    const name = `${this.op}-${isBefore ? "before-" : ""}${String(this.step).padStart(2, "0")}.png`
    await page.screenshot({ path: path.join(dir, name) })
    expect(notices.join("\n"), "a chat that is there").not.toContain("Could not verify this conversation")
  }

  /** `expected`: how many times each text reached the AI. It is counted again, from this list, after the run. */
  end(expected: Record<string, number>): void {
    this.put({ step: "end", expected, deliveries: deliveries(this.agent) })
  }
}

/** Nothing goes out while nobody presses anything. */
export async function nothingGoesOut(page: Page, agent: FakeAgent, before: number): Promise<void> {
  await page.waitForTimeout(3_000)
  expect(deliveries(agent), "messages the AI got while nobody pressed anything").toHaveLength(before)
}
