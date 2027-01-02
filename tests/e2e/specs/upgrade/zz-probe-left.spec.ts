import fs from "node:fs"
import path from "node:path"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, activateProLicense, enableAiTasks, openTaskChute, rowState, showBoard, taskRow, todayKey } from "../../helpers/aiTask"
import { botView, makeBot } from "../../helpers/bots"
import { type FakeAgent, reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { installAndReload, releasedMainJs } from "../../helpers/pluginUpdate"
import { createNotes } from "../../helpers/vault"
import { pluginArtifactsDir } from "../../obsidian/paths"

// Not to be merged. What is left when the window crashes in an update, looked at
// in the scene known to crash in one of three: "bare" of zz-probe-crash.spec.ts.
// The day of zz-probe-kept.spec.ts had everything at once and never crashed in
// 120 runs, so here each condition adds one thing. All is made before the last
// message in Home, but for what is being written there, and nothing goes into the
// page between its answer and the update. Run one with -g "<name>:" and
// --repeat-each=40: even repeats ask Obsidian to quit after the crash, odd ones
// end its processes at once. Each run prints one line, "[kept] {...}".

const OLD = "3.2.0-beta.19"
const WAIT_MS = 30_000
/** The crashes came up to 2.6 seconds after the page was left. */
const AFTER_RELOAD_MS = 4_000
// Where makeBot puts its tasks: the first of the two folders there is the one that is read.
const DONE_TASK = "TaskChute/Task/Pack the box.md"
const RUNNING_TASK = "TaskChute/Task/Write the letter.md"
const COMMENT = "Finish the letter before lunch"
const QUESTION = "How are things?"
const ANSWER = "The build has started"
const DRAFT = "Half written in the Home chat"
const SIDE_DRAFT = "Half written in the right sidebar"
const WORK = "Look through the notes"
const WORKING = "Looking through them"
const WAITING = "Then make a list of them"

const LEFT_OUT = "left out"

/** What a condition has besides the Bot and its Home chat. */
interface Adds {
  day?: boolean
  sideDraft?: boolean
  waiting?: boolean
  homeDraft?: boolean
}

const CONDITIONS: { name: string; title: string; adds: Adds }[] = [
  { name: "left-home", title: "a Bot and its Home chat", adds: {} },
  { name: "left-day", title: "and a task done, one running and a comment", adds: { day: true } },
  { name: "left-side", title: "and the day, and something half written in the right sidebar", adds: { day: true, sideDraft: true } },
  { name: "left-wait", title: "and a second chat in the middle of a reply, with a message waiting", adds: { waiting: true } },
  { name: "left-typed", title: "and something half written in the Home chat", adds: { homeDraft: true } },
]

test.use({ isolatedHome: true })

const chat = (page: Page): Locator => botView(page).locator(".ai-chat")
const input = (page: Page): Locator => chat(page).locator("textarea.ai-chat__input")
const homeTab = (page: Page): Locator => chat(page).locator(".ai-chat__tab.is-home").getByRole("tab")
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** What a look at the screen gives, or why it gave nothing: one that fails must not hide the others. */
async function look<T>(work: () => Promise<T>): Promise<T | string> {
  try {
    return await work()
  } catch (error) {
    return `could not look: ${String(error).split("\n")[0]}`
  }
}

type Files = Map<string, string>

/** Every file of the vault but the plugin's own code and the places of Obsidian's panes. */
function readVault(vaultDir: string): Files {
  const files: Files = new Map()
  for (const name of fs.readdirSync(vaultDir, { recursive: true, encoding: "utf8" })) {
    const file = path.join(vaultDir, name)
    if (/(^|[\\/])(main\.js|styles\.css|workspace\.json)$/u.test(name)) continue
    try {
      if (fs.statSync(file).isFile()) files.set(name, fs.readFileSync(file, "utf8"))
    } catch {
      // It went between the listing and the reading.
    }
  }
  return files
}

/** Every value in a JSON text by its path. */
function valuesOf(text: string): Map<string, string> {
  const values = new Map<string, string>()
  const walk = (value: unknown, at: string): void => {
    if (value !== null && typeof value === "object") for (const [key, inner] of Object.entries(value)) walk(inner, `${at}.${key}`)
    else values.set(at, JSON.stringify(value))
  }
  walk(JSON.parse(text) as unknown, "")
  return values
}

function parses(name: string, text: string): boolean {
  try {
    if (name.endsWith(".json")) JSON.parse(text)
    if (name.endsWith(".jsonl")) for (const line of text.split("\n").filter(Boolean)) JSON.parse(line)
    return true
  } catch {
    return false
  }
}

interface Difference {
  /** Gone, empty or cut short. */
  broken: string[]
  /** Values, lines or texts that were there and are not any more, or are others now. */
  changed: string[]
  /** Of the notes with another text, the lines that are in them no more. */
  linesGone: Record<string, string[]>
  /** And the lines that are new in them: what a line that is gone has become. */
  linesAdded: Record<string, string[]>
}

function differences(before: Files, after: Files): Difference {
  const broken: string[] = []
  const changed: string[] = []
  const linesGone: Record<string, string[]> = {}
  const linesAdded: Record<string, string[]> = {}
  for (const [name, text] of after) if (!parses(name, text)) broken.push(`${name}: does not parse (${text.length} characters)`)
  for (const [name, text] of before) {
    const now = after.get(name)
    if (now === undefined) broken.push(`${name}: gone`)
    else if (now === "" && text !== "") broken.push(`${name}: empty`)
    else if (now === text || !parses(name, now)) continue
    else if (!parses(name, text)) changed.push(`${name}: was being written when it was first read`)
    else if (name.endsWith(".json")) {
      const values = valuesOf(now)
      for (const [at, value] of valuesOf(text)) if (values.get(at) !== value) changed.push(`${name}${at}: ${value.slice(0, 80)} -> ${values.get(at)?.slice(0, 80) ?? "gone"}`)
    } else if (name.endsWith(".jsonl")) {
      const lines = new Set(now.split("\n"))
      for (const line of text.split("\n")) if (!lines.has(line)) changed.push(`${name}: a line is gone: ${line.slice(0, 120)}`)
    } else {
      changed.push(`${name}: another text`)
      const notIn = (lines: string, others: string) => {
        const known = new Set(others.split("\n"))
        return lines.split("\n").filter((line) => !known.has(line)).map((line) => line.slice(0, 120))
      }
      linesGone[name] = notIn(text, now)
      linesAdded[name] = notIn(now, text)
    }
  }
  return { broken, changed, linesGone, linesAdded }
}

const deviceStore = (page: Page): Promise<Record<string, string>> => page.evaluate(() => ({ ...localStorage }))

async function say(page: Page, text: string): Promise<void> {
  await input(page).fill(text)
  await input(page).press("Enter")
}

/** Where the making of the day is, for the line that says where it stuck. */
let stage = ""

/** Brings a tab to the front until it stays there: the day's list comes forward by itself once it has read the tasks. */
async function bring(page: Page, type: "taskchute-view" | "taskchute-bot"): Promise<void> {
  const root = page.locator(type === "taskchute-bot" ? ".bot-view" : ".taskchute-view-root").first()
  await expect(async () => {
    await page.evaluate(async (wanted) => {
      const { workspace } = window.app as unknown as { workspace: { getLeavesOfType(type: string): unknown[]; revealLeaf(leaf: unknown): Promise<void> } }
      const [leaf] = workspace.getLeavesOfType(wanted)
      if (!leaf) throw new Error(`no tab of ${wanted}`)
      await workspace.revealLeaf(leaf)
    }, type)
    await expect(root).toBeVisible({ timeout: 1_000 })
    await sleep(700)
    expect(await root.isVisible()).toBe(true)
  }).toPass({ timeout: 10_000 })
}

/** The Bot's screen, from the day's list, which is open and has its tasks. */
async function openBot(page: Page): Promise<void> {
  await bring(page, "taskchute-view")
  await page.locator('.taskchute-view-root [data-screen="bots"]').click()
  await expect(botView(page)).toHaveCount(1)
  await bring(page, "taskchute-bot")
  await botView(page).locator(".bot-view__row[data-bot]", { hasText: "Course site" }).locator(".bot-view__open").click()
}

/** The chats in the right sidebar: unlike a Bot, they keep what is being written on the device. */
async function showSideChats(page: Page): Promise<void> {
  await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
}

/** A Bot in a window that runs the released bundle, as in zz-probe-crash.spec.ts. */
async function startOn(page: Page, vaultDir: string, agent: FakeAgent, adds: Adds): Promise<void> {
  stage = "the released version"
  await installAndReload(page, vaultDir, await releasedMainJs(OLD))
  await enableAiTasks(page, agent.cli)
  stage = "the Bot"
  // The list shows the button of the comments only when it opens with them on.
  if (adds.day) {
    await page.evaluate(async (id) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown>; saveSettings(): Promise<void> }
      plugin.settings.dayCommentsEnabled = true
      await plugin.saveSettings()
    }, PLUGIN_ID)
  }
  await makeBot(page)
  await page.evaluate(async (id) => {
    const plugin = window.app.plugins.plugins[id] as { bots: { runner: { stopHere(): Promise<void> } } }
    await plugin.bots.runner.stopHere()
  }, PLUGIN_ID)
  await page.setViewportSize({ width: 1920, height: 900 })
}

/** A task done, one running and a comment, all of them in the files. */
async function makeDay(page: Page, vaultDir: string): Promise<void> {
  stage = "the tasks of the day"
  const today = await todayKey(page)
  const note = ["---", "tags: [task]", `target_date: "${today}"`, "---", "", "What is written in the note.", ""].join("\n")
  await createNotes(page, { [DONE_TASK]: note, [RUNNING_TASK]: note })
  await openTaskChute(page)
  await bring(page, "taskchute-view")
  await showBoard(page, "human")
  // It was open before the notes were made.
  await page.evaluate(async () => {
    const { workspace } = window.app as unknown as { workspace: { getLeavesOfType(type: string): { view: { reloadTasksAndRestore(): Promise<void> } }[] } }
    await workspace.getLeavesOfType("taskchute-view")[0].view.reloadTasksAndRestore()
  })
  for (const [task, state] of [
    [DONE_TASK, "running"],
    [DONE_TASK, "done"],
    [RUNNING_TASK, "running"],
  ]) {
    await taskRow(page, task).locator(".play-stop-button").click()
    await expect.poll(() => rowState(taskRow(page, task))).toBe(state)
  }
  stage = "the comment"
  await page.locator(".taskchute-day-comments-button").click()
  const comment = page.locator(".taskchute-day-comments-window__input textarea")
  await comment.fill(COMMENT)
  await comment.press("Enter")
  await expect(page.locator(".taskchute-day-comments-window .taskchute-comment-text")).toHaveText([COMMENT])
  await page.keyboard.press("Escape")

  stage = "the records of the day"
  // The records of the day are written a moment after the clicks.
  const month = today.slice(0, 7)
  const logs = path.join(vaultDir, "TaskChute", "Logs")
  for (const [file, text] of [
    [`${month}-tasks.json`, "Pack the box"],
    [`${month}-state.json`, COMMENT],
    ["running-task.json", "Write the letter"],
  ]) await expect.poll(() => (fs.existsSync(path.join(logs, file)) ? fs.readFileSync(path.join(logs, file), "utf8") : ""), { timeout: 20_000 }).toContain(text)
}

/** Something half written in the right sidebar, which keeps it on the device. */
async function writeInSidebar(page: Page): Promise<void> {
  stage = "the chat in the right sidebar"
  await showSideChats(page)
  const side = page.locator(".mod-right-split")
  await side.locator(".ai-chat__list").getByRole("button", { name: "New chat" }).first().click({ timeout: 10_000 })
  await side.locator("textarea.ai-chat__input").fill(SIDE_DRAFT, { timeout: 10_000 })
  await expect.poll(async () => Object.values(await deviceStore(page)).some((value) => value.includes(SIDE_DRAFT)), { timeout: 5_000 }).toBe(true)
}

/** A second chat of the Bot in the middle of a reply, with a message that waits for its end. */
async function leaveMessageWaiting(page: Page): Promise<void> {
  stage = "the Bot's second chat"
  await chat(page).locator(".ai-chat__new").click()
  await page.locator(".menu .menu-item-title").filter({ hasText: /^Claude$/ }).first().click()
  await say(page, WORK)
  await expect(chat(page).locator(".ai-chat__reply")).toHaveText(WORKING, { timeout: 20_000 })
  await say(page, WAITING)
  await expect(chat(page).locator(".ai-chat__queued-text")).toHaveText(WAITING)
}

async function talkInHome(page: Page): Promise<void> {
  stage = "the Bot's Home chat"
  await homeTab(page).click()
  await say(page, QUESTION)
  await expect(chat(page).locator(".ai-chat__reply")).toHaveText(ANSWER, { timeout: 20_000 })
  await expect(chat(page).locator(".ai-chat__working")).toHaveCount(0)
}

/** What a person finds in the window, now that this version runs in it. */
async function lookAround(page: Page, agent: FakeAgent, adds: Adds): Promise<Record<string, unknown>> {
  const began = await look(async () => {
    await page.waitForFunction((id) => Boolean(window.app?.workspace?.layoutReady && window.app.plugins?.plugins?.[id]), PLUGIN_ID, { timeout: 30_000 })
    page.setDefaultTimeout(10_000)
    await enableAiTasks(page, agent.cli)
    await page.setViewportSize({ width: 1920, height: 900 })
    await openTaskChute(page)
    await bring(page, "taskchute-view")
    await showBoard(page, "human")
    return "yes"
  })
  const done = !adds.day ? LEFT_OUT : await look(async () => {
    await taskRow(page, DONE_TASK).waitFor({ timeout: 10_000 })
    return rowState(taskRow(page, DONE_TASK))
  })
  const running = !adds.day ? LEFT_OUT : await look(async () => {
    await taskRow(page, RUNNING_TASK).waitFor({ timeout: 10_000 })
    return rowState(taskRow(page, RUNNING_TASK))
  })
  const home = await look(async () => {
    await openBot(page)
    await homeTab(page).click()
    await chat(page).locator(".ai-chat__reply").first().waitFor({ timeout: 10_000 })
    return {
      said: await chat(page).locator('[data-kind="user"]').allTextContents(),
      replies: await chat(page).locator(".ai-chat__reply").allTextContents(),
      draft: await input(page).inputValue(),
    }
  })
  const work = !adds.waiting ? LEFT_OUT : await look(async () => {
    const view = botView(page)
    const open = view.locator(".bot-view__chat", { hasText: WORK })
    if (await open.waitFor({ timeout: 5_000 }).then(() => true, () => false)) await open.click()
    else {
      await view.locator(".bot-view__all-chats").click()
      await view.locator(".bot-view__history-chat", { hasText: WORK }).click()
    }
    await chat(page).locator('[data-kind="user"]', { hasText: WORK }).waitFor({ timeout: 10_000 })
    await sleep(1_000)
    const text = (await chat(page).textContent()) ?? ""
    const inInput = await look(() => input(page).inputValue({ timeout: 2_000 }))
    return { reply: text.includes(WORKING), waiting: text.includes(WAITING), waitingInTheBox: inInput.includes(WAITING) }
  })
  const side = !adds.sideDraft ? LEFT_OUT : await look(async () => {
    await showSideChats(page)
    await sleep(1_000)
    const written = await page.locator(".mod-right-split textarea.ai-chat__input").evaluateAll((boxes) => boxes.map((box) => (box as HTMLTextAreaElement).value))
    return { written, onScreen: await page.locator(".mod-right-split").getByText(SIDE_DRAFT).count() }
  })
  return { began, done, running, home, work, side }
}

/** Ends an Obsidian whose window crashed, as a person who quits it does. Whether it went by itself. */
async function quit(page: Page): Promise<boolean> {
  const cdp = await page.context().browser()!.newBrowserCDPSession()
  const { processInfo } = await cdp.send("SystemInfo.getProcessInfo")
  const pid = processInfo.find(({ type }) => type === "browser")!.id
  process.kill(pid, "SIGTERM")
  for (const until = Date.now() + 10_000; Date.now() < until; await sleep(100)) {
    try {
      process.kill(pid, 0)
    } catch {
      return true
    }
  }
  return false
}

for (const { name, title, adds } of CONDITIONS) {
  test(`${name}: ${title}`, async ({ obsidian, home }, testInfo) => {
    test.setTimeout(240_000)
    const { page, vaultDir } = obsidian
    const agent = writeFakeAgent(home!, {
      readable: true,
      ...(adds.waiting ? { turns: [[reply(WORKING), "until-stopped"]], answersTo: { [QUESTION]: ANSWER } } : { turns: [[reply(ANSWER)]] }),
    })
    page.setDefaultTimeout(10_000)
    try {
      await startOn(page, vaultDir, agent, adds)
      if (adds.day) await makeDay(page, vaultDir)
      if (adds.sideDraft) await writeInSidebar(page)
      if (adds.day) await bring(page, "taskchute-bot")
      if (adds.waiting) await leaveMessageWaiting(page)
      await talkInHome(page)
      if (adds.homeDraft) await input(page).fill(DRAFT)
    } catch (error) {
      console.log(`[kept-not-ready] condition=${name} at ${stage}: ${String(error).split("\n").slice(0, 4).join(" | ")}`)
      throw error
    }
    page.setDefaultTimeout(0)
    const sent = agent.messages().length
    // From outside: nothing is asked of the page from here to the update.
    const filesBefore = readVault(vaultDir)

    const at: { reloaded?: number; crashed?: number } = {}
    const begun = Date.now()
    page.on("domcontentloaded", () => {
      at.reloaded ??= Date.now() - begun
    })
    page.on("crash", () => {
      at.crashed ??= Date.now() - begun
    })
    await installAndReload(page, vaultDir, path.join(pluginArtifactsDir(), "main.js")).catch(() => undefined)
    await activateProLicense(page).catch(() => undefined)
    while (at.reloaded === undefined && at.crashed === undefined && Date.now() - begun < WAIT_MS) await sleep(50)
    const until = Date.now() + AFTER_RELOAD_MS
    while (at.reloaded !== undefined && at.crashed === undefined && Date.now() < until) await sleep(50)

    let outcome = "neither"
    if (at.crashed !== undefined) outcome = at.reloaded === undefined ? "crashed" : "crashed after the reload"
    else if (at.reloaded !== undefined) outcome = "reloaded"
    const isMade = (made?: boolean) => (made ? "made" : LEFT_OUT)
    const report: Record<string, unknown> = {
      condition: name,
      made: { day: isMade(adds.day), sideDraft: isMade(adds.sideDraft), waiting: isMade(adds.waiting), homeDraft: isMade(adds.homeDraft) },
      repeat: testInfo.repeatEachIndex,
      outcome,
      ms: at,
    }
    const broken: string[] = []
    if (outcome !== "reloaded") {
      const atCrash = differences(filesBefore, readVault(vaultDir))
      report.filesAtCrash = atCrash
      // A person needs a moment to see that the window does nothing any more.
      await sleep(3_000)
      const asks = testInfo.repeatEachIndex % 2 === 0
      report.ended = asks ? `asked to quit, went by itself: ${String(await look(() => quit(page)))}` : "killed"
      const onceClosed = differences(filesBefore, readVault(vaultDir))
      report.filesOnceClosed = onceClosed
      broken.push(...atCrash.broken, ...onceClosed.broken)
      await obsidian.reopen({ killed: true })
    }
    const now = obsidian.page
    report.screens = await lookAround(now, agent, adds)
    // What was on the device before the update is not read, as that goes through the page.
    const device = await look(() => deviceStore(now))
    if (typeof device === "string") report.device = device
    else {
      const isThere = (text: string) => Object.values(device).some((value) => value.includes(text))
      const made = [...(adds.sideDraft ? [SIDE_DRAFT] : []), ...(adds.waiting ? [WAITING] : [])]
      report.device = { keys: [], words: made.filter((text) => !isThere(text)), there: [QUESTION, ANSWER, DRAFT, SIDE_DRAFT, WORK, WORKING, WAITING].filter(isThere) }
    }
    await sleep(3_000)
    const afterwards = differences(filesBefore, readVault(vaultDir))
    report.filesAfterwards = afterwards
    broken.push(...afterwards.broken)
    report.sentAgain = agent.messages().slice(sent)

    console.log(`[kept] ${JSON.stringify(report)}`)
    await testInfo.attach("kept", { body: JSON.stringify(report, null, 2), contentType: "application/json" })
    // Only what must never be: a crash is counted, not failed, and the rest is compared between the two kinds of runs.
    expect(broken, "files that are gone or cut short").toEqual([])
    expect(report.sentAgain, "messages that went out by themselves").toEqual([])
  })
}
