import fs from "node:fs"
import path from "node:path"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import {
  PLUGIN_ID,
  TASK_FOLDER,
  activateProLicense,
  brokerPid,
  completedTaskPaths,
  enableAiTasks,
  openTaskChute,
  readRunningTaskPaths,
  rowState,
  showBoard,
  taskRow,
  todayKey,
  writeNodeCli,
} from "../../helpers/aiTask"
import { botView, makeBot } from "../../helpers/bots"
import { type FakeAgent, reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { THIS_MANAGER, crashCode, installAndReload, releasedMainJs } from "../../helpers/pluginUpdate"
import { readJsonFile } from "../../helpers/readJsonFile"
import { createNotes } from "../../helpers/vault"
import { pluginArtifactsDir } from "../../obsidian/paths"

// LEV-864: the window crashed as it reloaded right after an update from a release
// with AI chats, in about one of three updates on Linux. It was told to reload while
// the new version was still starting, and then while the processes of the AI were
// closing. A crash comes only now and then, so one run says little: repeat a case
// with -g "3.1.15, with terminals:" --repeat-each=40. Each run prints one line,
// "[reload] {...}". It updates to whatever build is in place, so the same file on
// an older commit measures that one.

/** What is open in the window as the update comes. */
type Scene =
  /** AI tasks were never turned on. */
  | "AI off"
  /** AI tasks are on, and no AI has run. */
  | "AI idle"
  /** An AI task and a shell run in terminals: what a release before the chats has. */
  | "terminals"
  /** A Bot answered in its Home chat. */
  | "a chat"
  /** The same, and a shell runs in a terminal, and a child process of another plugin. */
  | "a chat and a terminal"

interface Case {
  from: string
  /** The number of its AiTaskManager. The window reloads only for one below this build's. */
  manager: number
  scene: Scene
  /** As measured before this test was written: this build ran in the window first. */
  sameWindow?: true
  /** A core plugin is switched on just before the update, so Obsidian has yet to save core-plugins.json. */
  corePlugin?: true
}

const CASES: Case[] = [
  { from: "3.1.15", manager: 3, scene: "AI off" },
  { from: "3.1.15", manager: 3, scene: "AI idle" },
  { from: "3.1.15", manager: 3, scene: "AI idle", corePlugin: true },
  { from: "3.1.15", manager: 3, scene: "terminals" },
  { from: "3.2.0-beta.19", manager: 14, scene: "a chat", sameWindow: true },
  { from: "3.2.0-beta.19", manager: 14, scene: "a chat and a terminal", sameWindow: true },
  { from: "3.2.0-beta.20", manager: 15, scene: "AI idle" },
  { from: "3.2.0-beta.20", manager: 15, scene: "a chat" },
  // The window crashed in about one of ten of these on Linux before LEV-864 too, and it still may: only to be counted.
  ...(process.env.TASKCHUTE_E2E_MEASURE_RELOAD === "1"
    ? (["AI idle", "terminals"] as const).map((scene): Case => ({ from: "3.1.3", manager: 2, scene }))
    : []),
]

/** From this number on, the old version is let go of once the new one has started, and the window reloads after that. */
const FIRST_WITH_CHATS = 4
/** How long the new version waits at most for the child processes of the window to close. */
const PROCESS_WAIT_MS = 3_000

const hasChat = (scene: Scene): boolean => scene === "a chat" || scene === "a chat and a terminal"

/** Longer than the minute the new version may wait for Obsidian to save its settings. */
const RELOAD_WAIT_MS = 75_000
/** Longer than the ten seconds an old manager is kept. */
const NO_RELOAD_WAIT_MS = 15_000
/** The crashes came up to 2.6 seconds after the page was left. */
const AFTER_RELOAD_MS = 4_000

const QUESTION = "How are things?"
const ANSWER = "The build has started"
const TERMINAL_CHAT = "Summarize the minutes of Monday"

test.use({ isolatedHome: true })

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const chat = (page: Page): Locator => botView(page).locator(".ai-chat")
const homeTab = (page: Page): Locator => chat(page).locator(".ai-chat__tab.is-home").getByRole("tab")

interface ManagerHandle {
  runtimeApiVersion?: number
  settleShellSessionSupport(): Promise<void>
  startShellSession(options: { name?: string; cols?: number; rows?: number }): { id: string }
  onTerminalData(runId: string, listener: (chunk: string) => void): () => void
  sendTerminalInput(runId: string, data: string): void
  getRun(runId: string): { status: string } | undefined
}

declare global {
  interface Window {
    __lev864Output?: string
  }
}

function managerNumber(page: Page): Promise<number | undefined> {
  return page.evaluate((id) => (window.app.plugins.plugins[id] as { aiTaskManager?: ManagerHandle }).aiTaskManager?.runtimeApiVersion, PLUGIN_ID)
}

async function waitForPlugin(page: Page): Promise<void> {
  await page.waitForFunction((id) => Boolean(window.app?.workspace?.layoutReady && window.app.plugins?.plugins?.[id]), PLUGIN_ID, { timeout: 30_000 })
}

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

// ---- Obsidian's own settings

const SETTINGS = ["app", "appearance", "core-plugins", "community-plugins"] as const
type Settings = Record<(typeof SETTINGS)[number], Record<string, unknown> | "none" | "broken">

async function readSettings(vaultDir: string): Promise<Settings> {
  const read = async (name: string): Promise<Settings["app"]> => {
    const file = path.join(vaultDir, ".obsidian", `${name}.json`)
    if (!fs.existsSync(file)) return "none"
    const value = await readJsonFile<Record<string, unknown> | string[]>(file).catch(() => "broken" as const)
    return Array.isArray(value) ? Object.fromEntries(value.map((id) => [id, true])) : value
  }
  return Object.fromEntries(await Promise.all(SETTINGS.map(async (name) => [name, await read(name)] as const))) as Settings
}

/** "same", or what is not as it was, as "core-plugins (graph, webviewer)". */
function compareSettings(before: Settings, after: Settings): string {
  const changed = SETTINGS.flatMap((name) => {
    const [old, now] = [before[name], after[name]]
    if (typeof old === "string" || typeof now === "string") return old === now && now !== "broken" ? [] : [`${name} (${typeof now === "string" ? now : "new"})`]
    const keys = [...new Set([...Object.keys(old), ...Object.keys(now)])].filter((key) => JSON.stringify(old[key]) !== JSON.stringify(now[key]))
    return keys.length > 0 ? [`${name} (${keys.join(", ")})`] : []
  })
  return changed.join("; ") || "same"
}

interface SettingsStores {
  plugins: { requestSaveConfig: { run(): Promise<void> | undefined } }
  internalPlugins: SettingsStores["plugins"] & { getPluginById(id: string): { enable(save: boolean): Promise<void> } | null }
  vault: SettingsStores["plugins"] & { configDir: string; adapter: { exists(path: string): Promise<boolean>; read(path: string): Promise<string> } }
}

/** Lets Obsidian finish saving its settings. Returns whose save was still to come. */
function finishSettings(page: Page): Promise<string[]> {
  return page.evaluate(async (names) => {
    const app = window.app as unknown as SettingsStores
    const waited: string[] = []
    for (let round = 0; round < 20; round += 1) {
      const begun = (["plugins", "internalPlugins", "vault"] as const).flatMap((store) => {
        const save = app[store].requestSaveConfig.run()
        if (save) waited.push(store)
        return save ? [save] : []
      })
      await Promise.all(begun)
      // Obsidian does one file operation at a time, so this also waits for a save under way.
      for (const name of names) {
        const file = `${app.vault.configDir}/${name}.json`
        if (await app.vault.adapter.exists(file)) await app.vault.adapter.read(file)
      }
      if (round > 0 && begun.length === 0) return waited
    }
    throw new Error("Obsidian does not stop saving its settings")
  }, SETTINGS)
}

/** What went wrong in Obsidian, by what the test was doing then. */
class Stages {
  private readonly begun: { name: string; from: number }[] = [{ name: "opening Obsidian", from: 0 }]

  constructor(private readonly obsidian: { errors: string[] }) {}

  begin(name: string): void {
    this.begun.push({ name, from: this.obsidian.errors.length })
  }

  errors(): Record<string, string[]> {
    const found = this.begun.map(({ name, from }, i) => [name, this.obsidian.errors.slice(from, this.begun[i + 1]?.from).map((error) => error.split("\n")[0])] as const)
    return Object.fromEntries(found.filter(([, errors]) => errors.length > 0))
  }
}

// ---- What is there before the update

interface Day {
  done: string
  running: string
  ai?: string
}

/** A task that is done and one that is running, both in the records. */
async function makeDay(page: Page, vaultDir: string, folder: string): Promise<Day> {
  const day: Day = { done: `${folder}/Pack the box.md`, running: `${folder}/Write the letter.md` }
  const note = ["---", "tags: [task]", `target_date: "${await todayKey(page)}"`, "---", "", "What is written in the note.", ""].join("\n")
  await createNotes(page, { [day.done]: note, [day.running]: note })
  await showList(page, "human")
  for (const [task, state] of [
    [day.done, "running"],
    [day.done, "done"],
    [day.running, "running"],
  ]) {
    await taskRow(page, task).locator(".play-stop-button").click()
    await expect.poll(() => rowState(taskRow(page, task))).toBe(state)
  }
  // The records are written a moment after the clicks.
  await expect.poll(() => completedTaskPaths(vaultDir), { timeout: 20_000 }).toContain(day.done)
  await expect.poll(() => readRunningTaskPaths(vaultDir), { timeout: 20_000 }).toContain(day.running)
  return day
}

/** The day's list, with what was written to the vault since it opened. */
async function showList(page: Page, board: "human" | "ai"): Promise<void> {
  await openTaskChute(page)
  await bring(page, "taskchute-view")
  await showBoard(page, board)
  await page.evaluate(async () => {
    const { workspace } = window.app as unknown as { workspace: { getLeavesOfType(type: string): { view: { reloadTasksAndRestore(): Promise<void> } }[] } }
    await workspace.getLeavesOfType("taskchute-view")[0].view.reloadTasksAndRestore()
  })
}

/** A `claude` for a terminal: it writes its conversation to its own folder, as the real one does, and goes on. */
function writeTerminalClaude(dir: string, home: string): string {
  const projects = path.join(home, ".claude", "projects", "e2e")
  const source = `
const fs = require("node:fs")
const path = require("node:path")
const cwd = process.cwd()
const rows = [
  { type: "user", uuid: "first", parentUuid: null, cwd, message: { role: "user", content: ${JSON.stringify(TERMINAL_CHAT)} } },
  { type: "ai-title", aiTitle: ${JSON.stringify(TERMINAL_CHAT)} },
  { type: "assistant", uuid: "second", parentUuid: "first", cwd, message: { id: "reply", role: "assistant", content: [{ type: "text", text: "Reading them" }] } },
]
fs.mkdirSync(${JSON.stringify(projects)}, { recursive: true })
fs.writeFileSync(path.join(${JSON.stringify(projects)}, require("node:crypto").randomUUID() + ".jsonl"), rows.map((row) => JSON.stringify(row) + "\\n").join(""))
console.log("Reading them")
setTimeout(() => {}, 600_000)`
  return writeNodeCli(dir, "claude-in-terminal", source)
}

const conversations = (home: string): string[] => {
  const dir = path.join(home, ".claude", "projects", "e2e")
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name.endsWith(".jsonl")).map((name) => fs.readFileSync(path.join(dir, name), "utf8")) : []
}

/** An AI task in its terminal, started from its row. */
async function runAiTask(page: Page, home: string): Promise<string> {
  const task = `${TASK_FOLDER}/Summarize minutes.md`
  await createNotes(page, {
    [task]: ["---", "tags: [task]", `target_date: "${await todayKey(page)}"`, "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "Summarize.", ""].join("\n"),
  })
  await showList(page, "ai")
  await taskRow(page, task).locator(".play-stop-button").click()
  await expect.poll(() => rowState(taskRow(page, task)), { timeout: 30_000 }).toBe("running")
  await expect.poll(() => conversations(home).length, { timeout: 30_000 }).toBe(1)
  return task
}

/** Without these files a shell asks how to set itself up. */
function writeShellFiles(home: string): void {
  for (const rc of [".zshrc", ".bashrc", ".bash_profile", ".zprofile"]) fs.writeFileSync(path.join(home, rc), "PS1='$ '\n")
}

/** A shell that has answered once. */
async function runShell(page: Page): Promise<string> {
  const runId = await page.evaluate(async (id) => {
    const manager = (window.app.plugins.plugins[id] as { aiTaskManager: ManagerHandle }).aiTaskManager
    await manager.settleShellSessionSupport()
    const run = manager.startShellSession({ name: "Terminal", cols: 100, rows: 30 }).id
    window.__lev864Output = ""
    manager.onTerminalData(run, (chunk) => {
      window.__lev864Output += chunk
    })
    return run
  }, PLUGIN_ID)
  // The prompt may not be up yet; send until the shell answers.
  await expect
    .poll(
      async () => {
        await page.evaluate(
          ([id, run, line]) => (window.app.plugins.plugins[id] as { aiTaskManager: ManagerHandle }).aiTaskManager.sendTerminalInput(run, line),
          [PLUGIN_ID, runId, process.platform === "win32" ? 'echo "READY_$(40+2)"\r' : 'echo "READY_$((40+2))"\r'] as const,
        )
        return page.evaluate(() => window.__lev864Output ?? "")
      },
      { timeout: 30_000, intervals: [1_000] },
    )
    .toContain("READY_42")
  return runId
}

interface Before {
  day: Day
  shell?: string
  /** The processes to end after the test: they run outside Obsidian, or go on when its window is gone. */
  pids: number[]
}

/**
 * The window of a person who updates has run nothing but the release. The vault of a
 * test starts without a core-plugins.json, so Obsidian may still be saving one. Cut off
 * by this reload, it is read empty, which looks like a fault of the update's reload.
 */
async function openAgain(page: Page, stages: Stages): Promise<string[]> {
  const waited = await finishSettings(page)
  stages.begin("the reload of the setup")
  await page.reload()
  await waitForPlugin(page)
  stages.begin("the setup")
  return waited
}

async function setScene({ manager, scene }: Case, page: Page, vaultDir: string, home: string, agent: FakeAgent, bin: string): Promise<Before> {
  if (scene !== "AI off") {
    await enableAiTasks(page, scene === "terminals" ? writeTerminalClaude(bin, home) : agent.cli)
    expect(await managerNumber(page)).toBe(manager)
  }
  if (scene === "terminals") {
    writeShellFiles(home)
    const day = await makeDay(page, vaultDir, TASK_FOLDER)
    day.ai = await runAiTask(page, home)
    const shell = await runShell(page)
    return { day, shell, pids: await brokerPids(page) }
  }
  if (!hasChat(scene)) return { day: await makeDay(page, vaultDir, TASK_FOLDER), pids: [] }

  await makeBot(page)
  // Its schedule sends nothing of its own.
  await page.evaluate(async (id) => {
    const plugin = window.app.plugins.plugins[id] as { bots: { runner: { stopHere(): Promise<void> } } }
    await plugin.bots.runner.stopHere()
  }, PLUGIN_ID)
  await page.setViewportSize({ width: 1920, height: 900 })
  // Where makeBot puts its tasks: the first of the two folders there is the one that is read.
  const day = await makeDay(page, vaultDir, "TaskChute/Task")
  await bring(page, "taskchute-bot")
  await homeTab(page).click()
  const input = chat(page).locator("textarea.ai-chat__input")
  await input.fill(QUESTION)
  await input.press("Enter")
  await expect(chat(page).locator(".ai-chat__reply")).toHaveText(ANSWER, { timeout: 20_000 })
  await expect(chat(page).locator(".ai-chat__working")).toHaveCount(0)
  if (scene === "a chat") return { day, pids: [] }
  writeShellFiles(home)
  // The terminal's own process runs outside the window, so it alone would not hold up the reload.
  const shell = await runShell(page)
  const other = await page.evaluate((node) => {
    const { spawn } = (window as unknown as { require(id: string): typeof import("node:child_process") }).require("node:child_process")
    return spawn(node, ["-e", "setTimeout(() => {}, 120_000)"], { stdio: "ignore" }).pid
  }, process.execPath)
  if (other === undefined) throw new Error("the process of another plugin did not start")
  return { day, shell, pids: [...(await brokerPids(page)), other] }
}

async function brokerPids(page: Page): Promise<number[]> {
  const pid = await brokerPid(page)
  return pid ? [pid] : []
}

/** Says on the console, as the window is told to reload, how long ago the old version was let go of and what is still open. */
function watchLettingGo(page: Page): Promise<void> {
  return page.evaluate((id) => {
    const { aiTaskManager: manager } = window.app.plugins.plugins[id] as { aiTaskManager?: { prepareForRendererReload(): void } }
    const commands = window.app.commands as unknown as { executeCommandById(id: string): unknown }
    const { process } = window as unknown as { process: { getActiveResourcesInfo?(): string[] } }
    let letGoAt: number | undefined
    if (manager) {
      const leave = manager.prepareForRendererReload.bind(manager)
      manager.prepareForRendererReload = () => {
        letGoAt ??= performance.now()
        leave()
      }
    }
    const execute = commands.executeCommandById.bind(commands)
    commands.executeCommandById = (command) => {
      if (command === "app:reload") {
        const open = process.getActiveResourcesInfo?.() ?? []
        const count = (kind: string) => open.filter((name) => name === kind).length
        const waited = letGoAt === undefined ? null : Math.round(performance.now() - letGoAt)
        console.debug(`[let go] ${JSON.stringify({ waited, processes: count("ProcessWrap"), pipes: count("PipeWrap") })}`)
      }
      return execute(command)
    }
  }, PLUGIN_ID)
}

function lettingGo(lines: string[]): { waited: number | null; processes: number; pipes: number } | null {
  const line = lines.find((said) => said.includes("[let go] "))
  return line === undefined ? null : (JSON.parse(line.slice(line.indexOf("{"))) as ReturnType<typeof lettingGo>)
}

// ---- What is there after it

/** What was looked for and is not there, and what could not be looked at. */
class Findings {
  private readonly lost: string[] = []
  private readonly unseen: string[] = []

  async look(what: string, isThere: () => boolean | Promise<boolean>): Promise<void> {
    try {
      if (!(await isThere())) this.lost.push(what)
    } catch (error) {
      this.unseen.push(`${what} (${String(error).split("\n")[0]})`)
    }
  }

  toString(): string {
    if (this.lost.length > 0) return `lost: ${this.lost.join(", ")}`
    return this.unseen.length > 0 ? `unknown: ${this.unseen.join(", ")}` : "kept"
  }
}

const appears = (locator: Locator): Promise<boolean> =>
  locator.first().waitFor({ timeout: 15_000 }).then(
    () => true,
    () => false,
  )

function isWhole(file: string): boolean {
  try {
    const text = fs.readFileSync(file, "utf8")
    if (file.endsWith(".json")) JSON.parse(text)
    if (file.endsWith(".jsonl")) for (const line of text.split("\n").filter(Boolean)) JSON.parse(line)
    return text !== ""
  } catch {
    return false
  }
}

/** The notes and data files of the vault. Obsidian writes the places of its panes as it likes. */
function wholeFiles(vaultDir: string): string[] {
  const names = fs.readdirSync(vaultDir, { recursive: true, encoding: "utf8" })
  return names.filter((name) => /\.(md|json|jsonl)$/u.test(name) && path.basename(name) !== "workspace.json" && isWhole(path.join(vaultDir, name)))
}

/** Of these files, the ones that are gone, empty or cut short, and stay so: one can be read while it is written. */
async function brokenFiles(vaultDir: string, names: string[]): Promise<string[]> {
  let broken = names
  for (const until = Date.now() + 2_000; ; await sleep(50)) {
    broken = broken.filter((name) => !isWhole(path.join(vaultDir, name)))
    if (broken.length === 0 || Date.now() > until) return broken
  }
}

/**
 * The states of every row of a task, once one of them is `state` or 15 seconds have
 * passed. A timer that 3.1.15 started on a note without an ID gets a row of its own,
 * beside that of the note, when another note was added to the folder after the start.
 */
async function statesOf(page: Page, task: string, state: string): Promise<string[]> {
  const rows = page.locator(`.taskchute-view-root .task-item[data-task-path="${task}"]`)
  for (const until = Date.now() + 15_000; ; await sleep(200)) {
    const states: string[] = await Promise.all((await rows.all()).map((row) => rowState(row)))
    if (states.includes(state) || Date.now() > until) return states
  }
}

async function lookAtRecords(page: Page, vaultDir: string, { day }: Before, broken: string[], after: Record<string, unknown>): Promise<Findings> {
  const records = new Findings()
  // A reload in the middle of a save once left this list empty.
  await records.look("the plugin in the list of those that are on", () => fs.readFileSync(path.join(vaultDir, ".obsidian", "community-plugins.json"), "utf8").includes(PLUGIN_ID))
  await records.look(`whole files (${broken.join(" ")})`, () => broken.length === 0)
  await records.look("the record of the done task", async () => (await completedTaskPaths(vaultDir)).includes(day.done))
  await records.look("the record of the running task", async () => (await readRunningTaskPaths(vaultDir)).includes(day.running))
  for (const [task, state] of [
    [day.done, "done"],
    [day.running, "running"],
  ]) {
    await records.look(`the row of the ${state} task`, async () => {
      const states = await statesOf(page, task, state)
      if (state === "running") after.timerRows = states
      return states.filter((found) => found === state).length === 1
    })
  }
  return records
}

async function lookAtChats(page: Page, scene: Scene, home: string): Promise<Findings> {
  const chats = new Findings()
  if (scene === "terminals") {
    // Its terminal is a chat of the past now.
    await chats.look("the file of the terminal's conversation", () => conversations(home).some((text) => text.includes(TERMINAL_CHAT) && text.includes("Reading them")))
    await chats.look("the terminal's conversation in the list", async () => {
      await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
      return appears(page.locator(".ai-chat__row[data-session]", { hasText: TERMINAL_CHAT }))
    })
  }
  if (hasChat(scene)) {
    await chats.look("the Home chat", async () => {
      await bring(page, "taskchute-view")
      await page.locator('.taskchute-view-root [data-screen="bots"]').click()
      await expect(botView(page)).toHaveCount(1)
      await bring(page, "taskchute-bot")
      await botView(page).locator(".bot-view__row[data-bot]", { hasText: "Course site" }).locator(".bot-view__open").click()
      await homeTab(page).click()
      return (await appears(chat(page).locator('[data-kind="user"]', { hasText: QUESTION }))) && (await appears(chat(page).locator(".ai-chat__reply", { hasText: ANSWER })))
    })
  }
  return chats
}

const answers = (page: Page): Promise<boolean> => Promise.race([page.evaluate(() => true).catch(() => false), sleep(10_000).then(() => false)])

test.describe("Update the plugin while Obsidian is open", () => {
  for (const scenario of CASES) {
    const { from, manager, scene, corePlugin } = scenario
    const open = corePlugin ? `a core plugin just switched on and ${scene}` : scene
    const reloadsExpected = scene !== "AI off" && manager < THIS_MANAGER ? 1 : 0
    const ending = reloadsExpected ? "the window reloads once and does not crash" : "the window stays as it is"

    test(`${from}, with ${open}: ${ending}, and the records and chats are still there`, async ({ obsidian, home }, testInfo) => {
      test.setTimeout(300_000)
      const { page, vaultDir } = obsidian
      const agent = writeFakeAgent(home!, { readable: true, turns: [[reply(ANSWER)]] })
      page.setDefaultTimeout(15_000)
      const stages = new Stages(obsidian)
      await installAndReload(page, vaultDir, await releasedMainJs(from))
      const savedInSetup = scenario.sameWindow ? [] : await openAgain(page, stages)
      const before = await setScene(scenario, page, vaultDir, home!, agent, testInfo.outputPath("bin"))
      const files = wholeFiles(vaultDir)
      const settings = await readSettings(vaultDir)
      if (corePlugin) {
        const core = settings["core-plugins"]
        if (typeof core === "string" || core.webviewer === true) throw new Error("the web viewer cannot be switched on")
        core.webviewer = true
      }

      try {
        stages.begin("the update")
        const at: { reloaded?: number; crashed?: number } = {}
        let reloads = 0
        const begun = Date.now()
        page.on("domcontentloaded", () => {
          reloads += 1
          at.reloaded ??= Date.now() - begun
        })
        page.on("crash", () => {
          at.crashed ??= Date.now() - begun
        })
        if (corePlugin) {
          await page.evaluate(async () => {
            const { internalPlugins } = window.app as unknown as SettingsStores
            await internalPlugins.getPluginById("webviewer")!.enable(true)
          })
          expect((await readSettings(vaultDir))["core-plugins"], "core-plugins.json is saved before the update").not.toEqual(settings["core-plugins"])
        }
        await watchLettingGo(page)
        // The reload may cut these calls off.
        await installAndReload(page, vaultDir, path.join(pluginArtifactsDir(), "main.js")).catch(() => undefined)
        if (scene !== "AI off") await activateProLicense(page).catch(() => undefined)
        const isOver = () => at.reloaded !== undefined || at.crashed !== undefined
        for (const until = begun + (reloadsExpected ? RELOAD_WAIT_MS : NO_RELOAD_WAIT_MS); !isOver() && Date.now() < until; ) await sleep(50)
        for (const until = Date.now() + AFTER_RELOAD_MS; at.crashed === undefined && Date.now() < until; ) await sleep(50)

        // Without a sign of a crash, only a window that answers counts as one that lives.
        const lives = at.crashed === undefined && (await answers(page))
        const broken = lives ? [] : await brokenFiles(vaultDir, files)
        if (!lives) await obsidian.reopen({ killed: true })
        const now = obsidian.page
        now.setDefaultTimeout(15_000)
        let records: Findings | string | undefined
        let chats: Findings | string | undefined
        const after: Record<string, unknown> = {}
        try {
          await waitForPlugin(now)
          if (scene !== "AI off") {
            await enableAiTasks(now, agent.cli)
            after.manager = await managerNumber(now)
          }
          await now.setViewportSize({ width: 1920, height: 900 })
          await showList(now, "human")
          broken.push(...(await brokenFiles(vaultDir, files)))
          records = await lookAtRecords(now, vaultDir, before, broken, after)
          if (testInfo.repeatEachIndex === 0) await now.screenshot({ path: testInfo.outputPath("records.png") })
          // Only noted: what becomes of a terminal is for the notes of the release to say.
          if (before.day.ai) {
            await showBoard(now, "ai")
            after.aiTask = await rowState(taskRow(now, before.day.ai))
          }
          if (before.shell) {
            after.shell = await now.evaluate(
              ([id, run]) => (window.app.plugins.plugins[id] as { aiTaskManager?: ManagerHandle }).aiTaskManager?.getRun(run)?.status ?? "gone",
              [PLUGIN_ID, before.shell] as const,
            )
          }
          chats = await lookAtChats(now, scene, home!)
        } catch (error) {
          const why = `unknown: ${String(error).split("\n")[0]}`
          records ??= why
          chats ??= why
        }

        let outcome = "unknown"
        if (at.crashed !== undefined) outcome = at.reloaded === undefined ? "crashed" : "crashed after the reload"
        else if (lives && reloads > 0) outcome = "reloaded"
        else if (lives && !reloadsExpected) outcome = "no reload"
        const line = {
          from,
          scene: open,
          manager: `${manager} -> ${THIS_MANAGER}`,
          repeat: testInfo.repeatEachIndex,
          outcome,
          exit: at.crashed === undefined ? null : (crashCode(page) ?? "unknown"),
          reloads,
          records: String(records),
          chats: scene === "terminals" || hasChat(scene) ? String(chats) : "none",
          after,
          settings: compareSettings(settings, await readSettings(vaultDir)),
          savedInSetup,
          letGo: lettingGo(obsidian.consoleLines),
          errors: stages.errors(),
          ms: at,
        }
        console.log(`[reload] ${JSON.stringify(line)}`)

        expect(line).toMatchObject({
          outcome: reloadsExpected ? "reloaded" : "no reload",
          reloads: reloadsExpected,
          records: "kept",
          chats: scene === "terminals" || hasChat(scene) ? "kept" : "none",
          settings: "same",
        })
        if (scene !== "AI off") expect(after.manager).toBe(THIS_MANAGER)
        if (reloadsExpected && manager >= FIRST_WITH_CHATS) expect(line.letGo?.waited, "the old version is let go of before the reload").not.toBeNull()
        if (scene === "a chat and a terminal") {
          expect(line.letGo?.waited).toBeGreaterThanOrEqual(PROCESS_WAIT_MS)
          expect(after.shell, "the shell goes on").toBe("running")
        }
      } finally {
        for (const pid of before.pids) {
          try {
            process.kill(pid, "SIGKILL")
          } catch {
            // Already gone.
          }
        }
      }
    })
  }
})
