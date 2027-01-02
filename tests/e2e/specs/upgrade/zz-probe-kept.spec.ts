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

// Not to be merged. What is left when the window crashes in an update: the files
// of the vault, as they are right after the crash and before Obsidian is opened
// again, what the plugin keeps on this device, and what the screens then show.
// The runs in which the window reloads as it should are looked at in the same way,
// so that what an update loses in any case is not taken for the crash's doing.
// Run with --repeat-each: even repeats ask Obsidian to quit after the crash, odd
// ones end its processes at once. Nothing is changed in the page.

const OLD = "3.2.0-beta.19"
const WAIT_MS = 30_000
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

const WORDS = [QUESTION, ANSWER, DRAFT, SIDE_DRAFT, WORK, WORKING, WAITING]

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
    if (/(^|[\\/])(main\.js|styles\.css|workspace\.json)$/u.test(name) || !fs.statSync(file).isFile()) continue
    files.set(name, fs.readFileSync(file, "utf8"))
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
}

function differences(before: Files, after: Files): Difference {
  const broken: string[] = []
  const changed: string[] = []
  for (const [name, text] of after) if (!parses(name, text)) broken.push(`${name}: does not parse (${text.length} characters)`)
  for (const [name, text] of before) {
    const now = after.get(name)
    if (now === undefined) broken.push(`${name}: gone`)
    else if (now === "" && text !== "") broken.push(`${name}: empty`)
    else if (now === text || !parses(name, now)) continue
    else if (name.endsWith(".json")) {
      const values = valuesOf(now)
      for (const [at, value] of valuesOf(text)) if (values.get(at) !== value) changed.push(`${name}${at}: ${value.slice(0, 80)} -> ${values.get(at)?.slice(0, 80) ?? "gone"}`)
    } else if (name.endsWith(".jsonl")) {
      const lines = new Set(now.split("\n"))
      for (const line of text.split("\n")) if (!lines.has(line)) changed.push(`${name}: a line is gone: ${line.slice(0, 120)}`)
    } else changed.push(`${name}: another text`)
  }
  return { broken, changed }
}

const deviceStore = (page: Page): Promise<Record<string, string>> => page.evaluate(() => ({ ...localStorage }))

/** The keys that are gone, and which of the words of this test are in no value any more. */
function deviceLoss(before: Record<string, string>, after: Record<string, string> | string): unknown {
  if (typeof after === "string") return after
  const has = (store: Record<string, string>, text: string) => Object.values(store).some((value) => value.includes(text))
  return {
    keys: Object.keys(before).filter((key) => !(key in after)),
    words: WORDS.filter((text) => has(before, text) && !has(after, text)),
    wordsNotThereBefore: WORDS.filter((text) => !has(before, text)),
  }
}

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

/** A day with a task done, one running and a comment, and chats with things to lose. Returns what could not be made. */
async function fillOld(page: Page, vaultDir: string, agent: FakeAgent): Promise<Record<string, string>> {
  stage = "the released version"
  await installAndReload(page, vaultDir, await releasedMainJs(OLD))
  page.setDefaultTimeout(10_000)
  await enableAiTasks(page, agent.cli)
  await page.evaluate(async (id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown>; saveSettings(): Promise<void> }
    plugin.settings.dayCommentsEnabled = true
    await plugin.saveSettings()
  }, PLUGIN_ID)
  // First of all, as in the other tests: with the day's tasks there, the list came back in front of the Bot.
  stage = "the Bot"
  await makeBot(page)
  await page.evaluate(async (id) => {
    const plugin = window.app.plugins.plugins[id] as { bots: { runner: { stopHere(): Promise<void> } } }
    await plugin.bots.runner.stopHere()
  }, PLUGIN_ID)
  await page.setViewportSize({ width: 1920, height: 900 })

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

  stage = "the chat in the right sidebar"
  const sideDraft = await look(async () => {
    await showSideChats(page)
    const side = page.locator(".mod-right-split")
    await side.locator(".ai-chat__list").getByRole("button", { name: "New chat" }).first().click({ timeout: 10_000 })
    await side.locator("textarea.ai-chat__input").fill(SIDE_DRAFT, { timeout: 10_000 })
    await expect.poll(async () => Object.values(await deviceStore(page)).some((value) => value.includes(SIDE_DRAFT)), { timeout: 5_000 }).toBe(true)
    return "made"
  })

  stage = "the Bot's second chat"
  await bring(page, "taskchute-bot")
  await chat(page).locator(".ai-chat__new").click()
  await page.locator(".menu .menu-item-title").filter({ hasText: /^Claude$/ }).first().click()
  await say(page, WORK)
  await expect(chat(page).locator(".ai-chat__reply")).toHaveText(WORKING, { timeout: 20_000 })
  const waiting = await look(async () => {
    await say(page, WAITING)
    await expect(chat(page).locator(".ai-chat__queued-text")).toHaveText(WAITING)
    return "made"
  })
  stage = "the Bot's Home chat"
  await homeTab(page).click()
  await say(page, QUESTION)
  await expect(chat(page).locator(".ai-chat__reply")).toHaveText(ANSWER, { timeout: 20_000 })
  await expect(chat(page).locator(".ai-chat__working")).toHaveCount(0)
  await input(page).fill(DRAFT)

  stage = "the records of the day"
  // The records of the day are written a moment after the clicks.
  const month = today.slice(0, 7)
  const logs = path.join(vaultDir, "TaskChute", "Logs")
  for (const [file, text] of [
    [`${month}-tasks.json`, "Pack the box"],
    [`${month}-state.json`, COMMENT],
    ["running-task.json", "Write the letter"],
  ]) await expect.poll(() => (fs.existsSync(path.join(logs, file)) ? fs.readFileSync(path.join(logs, file), "utf8") : ""), { timeout: 20_000 }).toContain(text)
  await sleep(3_000)
  return { sideDraft, waiting }
}

/** What a person finds in the window, now that this version runs in it. */
async function lookAround(page: Page, agent: FakeAgent): Promise<Record<string, unknown>> {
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
  const done = await look(async () => {
    await taskRow(page, DONE_TASK).waitFor({ timeout: 10_000 })
    return rowState(taskRow(page, DONE_TASK))
  })
  const running = await look(async () => {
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
  const work = await look(async () => {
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
  const side = await look(async () => {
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

test("kept: what is left after an update in which the window crashed", async ({ obsidian, home }, testInfo) => {
  test.setTimeout(240_000)
  const { page, vaultDir } = obsidian
  const agent = writeFakeAgent(home!, { readable: true, turns: [[reply(WORKING), "until-stopped"]], answersTo: { [QUESTION]: ANSWER } })
  const made = await fillOld(page, vaultDir, agent).catch((error: unknown) => {
    console.log(`[kept-not-ready] at ${stage}: ${String(error).split("\n").slice(0, 4).join(" | ")}`)
    throw error
  })
  const sent = agent.messages()
  const filesBefore = readVault(vaultDir)
  const deviceBefore = await deviceStore(page)

  let isReloaded = false
  let isCrashed = false
  page.on("domcontentloaded", () => (isReloaded = true))
  page.on("crash", () => (isCrashed = true))
  const begun = Date.now()
  await installAndReload(page, vaultDir, path.join(pluginArtifactsDir(), "main.js")).catch(() => undefined)
  await activateProLicense(page).catch(() => undefined)
  while (!isReloaded && !isCrashed && Date.now() - begun < WAIT_MS) await sleep(50)

  const report: Record<string, unknown> = { made, repeat: testInfo.repeatEachIndex, outcome: isReloaded ? "reloaded" : isCrashed ? "crashed" : "neither" }
  let atCrash: Difference = { broken: [], changed: [] }
  if (!isReloaded) {
    atCrash = differences(filesBefore, readVault(vaultDir))
    report.filesAtCrash = atCrash
    // A person needs a moment to see that the window is blank.
    await sleep(3_000)
    const asks = testInfo.repeatEachIndex % 2 === 0
    report.ended = asks ? `asked to quit, went by itself: ${String(await look(() => quit(page)))}` : "killed"
    const closed = differences(filesBefore, readVault(vaultDir))
    report.filesOnceClosed = closed
    atCrash.broken.push(...closed.broken)
    await obsidian.reopen({ killed: true })
  }
  const now = obsidian.page
  report.screens = await lookAround(now, agent)
  report.device = deviceLoss(deviceBefore, await look(() => deviceStore(now)))
  await sleep(3_000)
  const afterwards = differences(filesBefore, readVault(vaultDir))
  report.filesAfterwards = afterwards
  report.sentAgain = agent.messages().slice(sent.length)
  await now.screenshot({ path: testInfo.outputPath("afterwards.png") }).catch(() => undefined)

  console.log(`[kept] ${JSON.stringify(report)}`)
  await testInfo.attach("kept", { body: JSON.stringify(report, null, 2), contentType: "application/json" })
  // Only what must never be: the rest is compared between the two kinds of runs.
  expect([...atCrash.broken, ...afterwards.broken], "files that are gone or cut short").toEqual([])
  expect(report.sentAgain, "messages that went out by themselves").toEqual([])
})
