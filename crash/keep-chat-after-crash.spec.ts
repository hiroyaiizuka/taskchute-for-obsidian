import { type ChildProcess, execFileSync, spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import net from "node:net"
import path from "node:path"
import { type Browser, type Page, chromium } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, aiRunLogStatuses, enableAiTasks, openTaskChute, processAlive, readRunningTaskPaths, rowState, skipOnWindows, taskRow, todayKey } from "../../helpers/aiTask"
import { type FakeAgent, type FakeStep, reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"
import { pathWithoutAgents } from "../../obsidian/pathWithoutAgents"

// Obsidian is killed, quit, reloaded, or gets the plugin turned off and on
// while an AI chat runs, and is opened again on the same vault. The fake agent
// ends when its stdin does, as claude-agent-acp 0.119.0 and codex-acp 2.16.1
// did with their real CLIs (measured on macos-15-intel and ubuntu-latest).
//
// What was kept depends on when localStorage reached the disk, so each test
// prints it as a line that starts with FACT. Only what must always hold is
// asserted, and for a crash long after the start also that nothing is lost.

const TASK = `${TASK_FOLDER}/Draft the page.md`
const NOTE = "written-by-ai.md"

interface Again {
  page: Page
  errors: string[]
  kill(): void
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const fact = (value: Record<string, unknown>) => console.log(`FACT ${JSON.stringify({ os: process.platform, ...value })}`)

async function startTask(page: Page, agent: FakeAgent): Promise<void> {
  await enableAiTasks(page, agent.cli)
  await createNotes(page, {
    [TASK]: ["---", "tags: [task]", `target_date: "${await todayKey(page)}"`, "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "Draft it.", ""].join("\n"),
  })
  await openTaskChute(page)
  await taskRow(page, TASK).locator(".play-stop-button").click()
}

const ps = (columns: string) => execFileSync("ps", ["-axo", columns], { encoding: "utf8", maxBuffer: 1 << 26 }).split("\n")

/** The agent's processes that run out of this test's own home folder. */
function agentPids(home: string): number[] {
  const script = path.join(home, ".local", "bin", "claude-agent-acp.js")
  return ps("pid=,command=")
    .filter((line) => line.includes(script))
    .map((line) => Number.parseInt(line, 10))
}

/** The process group of the Obsidian that shows `page`: its helpers are in it too, the agents are not. */
async function groupOf(page: Page): Promise<number> {
  const renderer = await page.evaluate(() => (window as unknown as { process: { pid: number } }).process.pid)
  const line = ps("pid=,pgid=").find((each) => Number.parseInt(each, 10) === renderer)
  const group = Number(line?.trim().split(/\s+/)[1])
  if (!Number.isInteger(group) || group <= 1) throw new Error(`No process group for the window ${renderer}`)
  return group
}

async function groupEnds(group: number): Promise<void> {
  const isThere = () => ps("pgid=,stat=").some((line) => Number.parseInt(line, 10) === group && !/\sZ/.test(line))
  await expect.poll(isThere, { timeout: 20_000 }).toBe(false)
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo
      server.close(() => resolve(port))
    })
  })
}

/** Opens the same vault with the same config folder, as launch.ts does for a new one. */
async function reopen(runDir: string, home: string): Promise<Again> {
  const port = await freePort()
  const ownHome = fs.realpathSync.native(home)
  const child: ChildProcess = spawn(
    process.env.TASKCHUTE_E2E_OBSIDIAN!,
    ["--no-sandbox", `--user-data-dir=${path.join(runDir, "config")}`, `--remote-debugging-port=${port}`, ...(process.platform === "darwin" ? ["--use-mock-keychain"] : [])],
    {
      detached: true,
      stdio: "ignore",
      env: {
        ...process.env,
        ...(process.platform === "linux" ? { LC_ALL: undefined, LC_CTYPE: "C.UTF-8" } : {}),
        LD_LIBRARY_PATH: process.env.TASKCHUTE_E2E_LD_LIBRARY_PATH ?? "",
        HOME: ownHome,
        USERPROFILE: ownHome,
        PATH: pathWithoutAgents(process.env.PATH ?? "", path.join(runDir, "path-again")),
      },
    },
  )
  const kill = () => {
    process.removeListener("exit", kill)
    try {
      if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL")
    } catch {
      // Already gone.
    }
  }
  process.once("exit", kill)
  try {
    let browser: Browser | undefined
    await expect(async () => {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
    }).toPass({ timeout: 30_000 })
    let page: Page | undefined
    await expect(async () => {
      for (const each of browser!.contexts().flatMap((context) => context.pages())) {
        if (await each.evaluate(() => Boolean(window.app?.vault?.adapter)).catch(() => false)) page = each
      }
      expect(page).toBeDefined()
    }).toPass({ timeout: 30_000 })
    const errors: string[] = []
    page!.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text())
    })
    page!.on("pageerror", (error) => errors.push(error.message))
    // The trust given to the first window may not have reached the disk.
    await page!.evaluate(() => {
      localStorage.setItem("enable-plugin-e2e0000000000001", "true")
      localStorage.setItem("language", "en")
    })
    await page!.reload()
    await isLoaded(page!)
    return { page: page!, errors, kill }
  } catch (error) {
    kill()
    throw error
  }
}

async function isLoaded(page: Page): Promise<void> {
  await page.waitForFunction((id) => window.app?.workspace?.layoutReady === true && !!window.app.plugins.plugins[id], PLUGIN_ID, { timeout: 30_000 })
}

/** What localStorage has of the run and of the chat, before the AI tasks are on. */
const stored = (page: Page) =>
  page.evaluate(() => {
    const read = (name: string): unknown => {
      const key = Object.keys(localStorage).find((each) => each.endsWith(name))
      return key === undefined ? undefined : JSON.parse(localStorage.getItem(key) ?? "null")
    }
    type Runs = { runs?: { record: { status: string; sessionId?: string; events: { kind: string }[] } }[] } | undefined
    const runs = (read("taskchute-plus.ai-run-session-state.v1") as Runs)?.runs ?? []
    const threads = (read("taskchute-plus.ai-chat-threads") as { threads?: unknown[] } | undefined)?.threads ?? []
    return {
      runs: runs.map(({ record }) => ({ status: record.status, hasSession: record.sessionId !== undefined, events: record.events.map(({ kind }) => kind) })),
      threads: threads.length,
    }
  })

/** The run ledger as another program reads it. */
function ledger(home: string, vaultDir: string): string[] {
  const mark = crypto.createHash("sha256").update(fs.realpathSync.native(vaultDir).normalize("NFC"), "utf8").digest("hex").slice(0, 24)
  try {
    const { runs } = JSON.parse(fs.readFileSync(path.join(home, ".taskchute", "runtime", `${mark}.json`), "utf8")) as { runs: { status: string; log: string | null }[] }
    return runs.map(({ status, log }) => `${status}/${log}`)
  } catch {
    return ["unreadable"]
  }
}

const sizeOfNote = (vaultDir: string): number => {
  const file = path.join(vaultDir, NOTE)
  return fs.existsSync(file) ? fs.statSync(file).size : 0
}

/** A reply of two minutes, writing to a note of the vault all the while. */
const writing = (vaultDir: string): FakeStep[] => [
  reply("Working on it."),
  ...Array.from({ length: 1200 }, (): FakeStep[] => [{ write: { file: path.join(vaultDir, NOTE), text: "x\n" } }, { waitMs: 100 }]).flat(),
]

type State = "replying" | "waiting for an answer" | "idle"
const STEPS: Record<State, (vaultDir: string) => FakeStep[]> = {
  replying: writing,
  "waiting for an answer": () => [reply("May I?"), { ask: "Publish the page" }, reply("Published.")],
  idle: () => [reply("Here is a draft.")],
}

/** Waits for the agents to end, and says how long that took. Nothing may be written after them. */
async function agentsEnd(home: string, pids: number[], vaultDir: string): Promise<number> {
  const from = Date.now()
  await expect.poll(() => pids.filter(processAlive), { timeout: 10_000, intervals: [20] }).toEqual([])
  const took = Date.now() - from
  const size = sizeOfNote(vaultDir)
  await sleep(1_000)
  expect(sizeOfNote(vaultDir), "nothing is written to the vault once Obsidian is gone").toBe(size)
  return took
}

test.describe("Keep an AI chat when Obsidian goes away", () => {
  test.beforeEach(() => skipOnWindows("reads process groups with ps"))

  const crashes: { state: State; seconds: number }[] = [
    ...[0, 1, 2, 4, 8, 30].map((seconds) => ({ state: "replying" as const, seconds })),
    { state: "waiting for an answer", seconds: 30 },
    { state: "idle", seconds: 30 },
  ]
  for (const { state, seconds } of crashes) {
    test(`Obsidian killed ${seconds} seconds into a chat that is ${state} leaves no AI behind, and the task can be started again`, async ({ obsidian, home }) => {
      test.setTimeout(180_000)
      const { page, vaultDir } = obsidian
      const agent = writeFakeAgent(home!, { turns: [STEPS[state](vaultDir), [reply("Went on.")]] })
      await startTask(page, agent)
      // Zero seconds: as soon as the agent's process is there.
      await expect.poll(() => agent.starts().length, { timeout: 20_000, intervals: [10] }).toBe(1)
      if (seconds > 0) {
        await expect(page.locator(".ai-chat__reply")).toHaveCount(1, { timeout: 20_000 })
        await sleep(seconds * 1_000)
      }
      const pids = agentPids(home!)
      expect(pids).toHaveLength(1)
      const group = await groupOf(page)
      process.kill(-group, "SIGKILL")
      const agentGoneMs = await agentsEnd(home!, pids, vaultDir)
      expect(agentPids(home!), "no agent of the killed Obsidian is left").toEqual([])
      await groupEnds(group)
      const ledgerAtCrash = ledger(home!, vaultDir)

      const again = await reopen(path.dirname(vaultDir), home!)
      try {
        const kept = await stored(again.page)
        await enableAiTasks(again.page, agent.cli)
        await openTaskChute(again.page)
        const row = taskRow(again.page, TASK)
        await expect.poll(() => rowState(row), { timeout: 20_000 }).toBe("idle")
        await expect.poll(() => readRunningTaskPaths(vaultDir)).toEqual([])
        await expect.poll(() => ledger(home!, vaultDir)[0], { timeout: 20_000 }).toMatch(/^interrupted\/(saved|none)$/)
        expect(agentPids(home!), "opening Obsidian again starts no AI by itself").toEqual([])

        await again.page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
        const chats = again.page.locator(".ai-chat__row")
        await chats
          .first()
          .waitFor({ timeout: 5_000 })
          .catch(() => undefined)
        const listed = await chats.count()
        const marked = await again.page.locator(".ai-chat__row .ai-chat__state.is-interrupted").count()
        const said = agent.messages().length
        let card = false
        let wentOn = false
        if (listed > 0) {
          await chats.first().click()
          const goOn = again.page.locator(".ai-chat__card.is-interrupted").getByRole("button", { name: "Continue" })
          card = await goOn.waitFor({ timeout: 3_000 }).then(
            () => true,
            () => false,
          )
          if (card) await goOn.click()
          else {
            await again.page.locator(".ai-chat__input").fill("Continue")
            await again.page.locator(".ai-chat__input").press("Enter")
          }
          const limit = Date.now() + 15_000
          while (agent.messages().length <= said && Date.now() < limit) await sleep(100)
          wentOn = agent.messages().length > said
        }
        const loaded = agent.received().filter(({ method }) => method === "session/load").length
        fact({ how: "crash", state, seconds, agentGoneMs, ledgerAtCrash, kept, ledger: ledger(home!, vaultDir), log: aiRunLogStatuses(vaultDir), listed, marked, card, wentOn, loaded })

        // The task of the chat, or a new chat of the task when the old one is not there to go on with.
        if (!wentOn) await row.locator(".play-stop-button").click()
        await expect.poll(() => agent.starts().length, { timeout: 20_000 }).toBeGreaterThan(1)
        await expect.poll(() => agentPids(home!).length).toBe(1)
        await sleep(1_000)
        expect(agentPids(home!), "one AI of this task, not two").toHaveLength(1)
        if (seconds >= 30) {
          const interrupted = state !== "idle"
          expect({ runs: kept.runs.length, threads: kept.threads, marked, card, wentOn, loaded }).toEqual({ runs: 1, threads: 1, marked: interrupted ? 1 : 0, card: interrupted, wentOn: true, loaded: 1 })
          await expect.poll(() => rowState(row), { message: "going on runs the task again" }).toBe("running")
        }
        expect(again.errors, "console errors after opening again").toEqual([])
      } finally {
        again.kill()
      }
    })
  }

  // --- what a reload and a quit do, written down and not judged ---

  const SECOND = 1_000

  /** Runs a step; what went wrong is written down instead of ending the test. */
  async function attempt<T>(facts: Record<string, unknown>, name: string, step: () => Promise<T>): Promise<T | undefined> {
    try {
      const value = await step()
      facts[name] = value ?? "done"
      return value
    } catch (error) {
      facts[name] = `ERROR ${String(error).replace(/\s+/g, " ").slice(0, 300)}`
      return undefined
    }
  }

  /** `kill(pid, 0)` also finds a process that ended and was not waited for: ps tells them apart (Z). */
  function look(pids: number[], vaultDir: string, from: number): Record<string, unknown> {
    const lines = ps("pid=,ppid=,pgid=,stat=,command=").map((line) => line.trim().split(/\s+/))
    const nameOf = (pid: string) => lines.find(([id]) => id === pid)?.slice(4).join(" ").slice(-60) ?? "?"
    return {
      atMs: Date.now() - from,
      noteBytes: sizeOfNote(vaultDir),
      agents: pids.map((pid) => {
        const found = lines.find(([id]) => id === String(pid))
        if (!found) return "gone"
        const [, parent, , stat] = found
        return { stat, isZombie: stat.startsWith("Z"), parent: parent === "1" ? "init" : nameOf(parent) }
      }),
    }
  }

  async function watch(pids: number[], vaultDir: string, from: number, seconds: number[]): Promise<Record<string, unknown>[]> {
    const seen: Record<string, unknown>[] = []
    for (const second of seconds) {
      await sleep(Math.max(0, from + second * SECOND - Date.now()))
      seen.push(look(pids, vaultDir, from))
    }
    return seen
  }

  /** Answers the question whether to leave the page, and writes down that it was asked. */
  function answerDialogs(page: Page, dialogs: string[]): void {
    page.on("dialog", (dialog) => {
      dialogs.push(`${dialog.type()}: ${dialog.message()}`)
      // The window may be gone before the answer arrives.
      dialog.accept().catch(() => undefined)
    })
  }

  /** Has the window say which script holds up its unload. Only the names of the scripts are kept. */
  const tellWhoHoldsUnload = (page: Page) =>
    page.evaluate(() => {
      const scripts = () => [...new Set((new Error().stack ?? "").match(/(app\.js|plugin:[\w-]+|enhance\.js|starter\.js)/g) ?? ["unknown"])].join(",")
      const proto = BeforeUnloadEvent.prototype
      // eslint-disable-next-line @typescript-eslint/unbound-method -- called with its own `this` below
      const prevent = Event.prototype.preventDefault
      proto.preventDefault = function (this: BeforeUnloadEvent) {
        console.log(`UNLOAD preventDefault by ${scripts()}`)
        prevent.call(this)
      }
      const value = Object.getOwnPropertyDescriptor(proto, "returnValue")
      if (value?.set && value.get) {
        // eslint-disable-next-line @typescript-eslint/unbound-method -- called with its own `this` below
        const { set, get } = value
        Object.defineProperty(proto, "returnValue", {
          configurable: true,
          get,
          set(this: BeforeUnloadEvent, next: unknown) {
            console.log(`UNLOAD returnValue by ${scripts()}`)
            set.call(this, next)
          },
        })
      }
      const handler = window.onbeforeunload
      if (handler) {
        window.onbeforeunload = function (this: WindowEventHandlers, event: BeforeUnloadEvent) {
          const result: unknown = handler.call(this as Window & WindowEventHandlers, event)
          console.log(`UNLOAD window.onbeforeunload returned ${typeof result}`)
          return result as string | undefined
        } as typeof window.onbeforeunload
      }
      return { hasWindowHandler: Boolean(handler) }
    })

  async function quit(page: Page): Promise<void> {
    await page
      .evaluate(() => {
        const { remote } = (window as unknown as { require(name: string): { remote: { app: { quit(): void } } } }).require("electron")
        window.setTimeout(() => remote.app.quit(), 0)
      })
      .catch(() => undefined)
  }

  async function groupIsGone(group: number, seconds: number): Promise<boolean> {
    const limit = Date.now() + seconds * SECOND
    const isThere = () => ps("pgid=,stat=").some((line) => Number.parseInt(line, 10) === group && !/\sZ/.test(line))
    while (isThere() && Date.now() < limit) await sleep(200)
    return !isThere()
  }

  const running = async (page: Page): Promise<string> => {
    const row = taskRow(page, TASK)
    await row.waitFor({ timeout: 20_000 })
    return rowState(row)
  }

  const reloads: { by: "the command" | "the browser"; then: "starts the task again" | "goes on with the chat" }[] = [
    { by: "the command", then: "starts the task again" },
    { by: "the command", then: "goes on with the chat" },
    { by: "the browser", then: "starts the task again" },
  ]
  for (const { by, then } of reloads) {
    test(`Facts: a window reloaded by ${by} in the middle of a reply, a person who ${then}, and a quit`, async ({ obsidian, home }) => {
      test.setTimeout(240_000)
      const { page, vaultDir } = obsidian
      const facts: Record<string, unknown> = { how: "reload", by, then }
      const dialogs: string[] = []
      answerDialogs(page, dialogs)
      try {
        const agent = writeFakeAgent(home!, { turns: [writing(vaultDir), [reply("Went on.")]] })
        await startTask(page, agent)
        await expect(page.locator(".ai-chat__reply")).toHaveCount(1, { timeout: 20_000 })
        const old = agentPids(home!)
        const group = await groupOf(page)
        facts["oldAgents"] = old.length
        await page.evaluate(() => {
          ;(window as unknown as { beforeReload: boolean }).beforeReload = true
        })
        facts["before"] = look(old, vaultDir, Date.now())
        const from = Date.now()
        if (by === "the browser") await page.reload()
        else await page.evaluate(() => void window.app.commands.executeCommandById("app:reload")).catch(() => undefined)

        const watching = watch(old, vaultDir, from, [0.5, 1, 2, 5, 10, 20, 30, 45, 60])
        await attempt(facts, "isNewWindow", async () => {
          await page.waitForFunction((id) => !(window as unknown as { beforeReload?: boolean }).beforeReload && window.app?.workspace?.layoutReady === true && !!window.app.plugins.plugins[id], PLUGIN_ID, { timeout: 40_000 })
          return true
        })
        facts["loadedAfterMs"] = Date.now() - from
        facts["sameProcessGroup"] = await groupOf(page).then(
          (now) => now === group,
          () => "unknown",
        )
        await attempt(facts, "kept", () => stored(page))
        await attempt(facts, "aiTasksOn", () => enableAiTasks(page, agent.cli))
        await attempt(facts, "opened", () => openTaskChute(page))
        await sleep(3 * SECOND)
        await attempt(facts, "rowSoon", () => running(page))
        facts["ledgerSoon"] = ledger(home!, vaultDir)
        facts["timeline"] = await watching
        await attempt(facts, "rowAfter60s", () => running(page))
        facts["ledgerAfter60s"] = ledger(home!, vaultDir)
        facts["log"] = aiRunLogStatuses(vaultDir)
        facts["livingBefore"] = agentPids(home!).length

        await attempt(facts, "person", async () => {
          if (then === "starts the task again") {
            await taskRow(page, TASK).locator(".play-stop-button").click({ timeout: 10_000 })
            return "pressed the start button"
          }
          await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
          // The chat may be on screen already.
          const goOn = page.locator(".ai-chat__card.is-interrupted").getByRole("button", { name: "Continue" })
          if (!(await goOn.isVisible())) await page.locator(".ai-chat__row[data-run]").first().click({ timeout: 10_000 })
          await goOn.click({ timeout: 10_000 })
          return "pressed Continue"
        })
        await sleep(8 * SECOND)
        const living = agentPids(home!)
        facts["livingAfter"] = { all: living.length, old: living.filter((pid) => old.includes(pid)).length }
        facts["startsInAll"] = agent.starts().length
        facts["opened sessions"] = agent
          .received()
          .map(({ method }) => method)
          .filter((method) => method === "session/new" || method === "session/load")
        await attempt(facts, "rowAfterPerson", () => running(page))
        facts["ledgerAfterPerson"] = ledger(home!, vaultDir)

        const all = [...new Set([...old, ...living])]
        const quitAt = Date.now()
        await quit(page)
        facts["quitTimeline"] = await watch(all, vaultDir, quitAt, [0.5, 1, 2, 5, 10])
        facts["obsidianGone"] = await groupIsGone(group, 15)
        facts["agentsOnceObsidianIsGone"] = look(all, vaultDir, quitAt)
      } catch (error) {
        facts["stoppedBy"] = String(error).replace(/\s+/g, " ").slice(0, 300)
      } finally {
        fact({ ...facts, dialogs })
      }
    })
  }

  for (const isOn of [true, false]) {
    test(`Facts: Obsidian is quit ${isOn ? "in the middle of a reply" : "with the plugin off"}`, async ({ obsidian, home }) => {
      test.setTimeout(180_000)
      const { page, vaultDir } = obsidian
      const facts: Record<string, unknown> = { how: "quit", plugin: isOn ? "on" : "off" }
      const dialogs: string[] = []
      answerDialogs(page, dialogs)
      let again: Again | undefined
      try {
        const agent = writeFakeAgent(home!, { turns: [writing(vaultDir), [reply("Went on.")]] })
        if (isOn) {
          await startTask(page, agent)
          await expect(page.locator(".ai-chat__reply")).toHaveCount(1, { timeout: 20_000 })
          await sleep(2 * SECOND)
        } else {
          await page.evaluate((id) => (window.app.plugins as unknown as { disablePlugin(id: string): Promise<void> }).disablePlugin(id), PLUGIN_ID)
        }
        const old = agentPids(home!)
        const group = await groupOf(page)
        await attempt(facts, "unload", () => tellWhoHoldsUnload(page))
        const from = Date.now()
        await quit(page)
        facts["timeline"] = await watch(old, vaultDir, from, [0.2, 0.5, 1, 2, 5])
        facts["obsidianGone"] = await groupIsGone(group, 20)
        facts["obsidianGoneMs"] = Date.now() - from
        facts["agentsOnceObsidianIsGone"] = look(old, vaultDir, from)
        if (!isOn) return
        facts["ledgerOnceGone"] = ledger(home!, vaultDir)
        again = await reopen(path.dirname(vaultDir), home!)
        const { page: next } = again
        await attempt(facts, "kept", () => stored(next))
        await attempt(facts, "aiTasksOn", () => enableAiTasks(next, agent.cli))
        await attempt(facts, "opened", () => openTaskChute(next))
        await sleep(3 * SECOND)
        await attempt(facts, "row", () => running(next))
        facts["ledger"] = ledger(home!, vaultDir)
        facts["log"] = aiRunLogStatuses(vaultDir)
        facts["living"] = agentPids(home!).length
      } catch (error) {
        facts["stoppedBy"] = String(error).replace(/\s+/g, " ").slice(0, 300)
      } finally {
        again?.kill()
        fact({ ...facts, dialogs, whoHoldsUnload: obsidian.consoleLines.filter((line) => line.includes("UNLOAD ")).slice(0, 10) })
      }
    })
  }

  test("Facts: the start button of a task whose chat went on from the past ones after a crash", async ({ obsidian, home }) => {
    test.skip(process.platform !== "linux", "what is kept a second after the start was the same twice on Linux only")
    test.setTimeout(180_000)
    const { page, vaultDir } = obsidian
    const facts: Record<string, unknown> = { how: "crash, go on, start" }
    // The chat that goes on writes to a note of its own, so that two AIs at work can be told apart.
    const ownNote = path.join(vaultDir, "written-by-the-chat-that-went-on.md")
    const sizes = () => ({ wentOn: fs.existsSync(ownNote) ? fs.statSync(ownNote).size : 0, started: sizeOfNote(vaultDir) })
    const goesOn = writing(vaultDir).map((step): FakeStep => (typeof step === "object" && "write" in step ? { write: { file: ownNote, text: "y\n" } } : step))
    let again: Again | undefined
    try {
      const agent = writeFakeAgent(home!, { turns: [writing(vaultDir), goesOn] })
      await startTask(page, agent)
      await expect(page.locator(".ai-chat__reply")).toHaveCount(1, { timeout: 20_000 })
      await sleep(SECOND)
      const old = agentPids(home!)
      const group = await groupOf(page)
      process.kill(-group, "SIGKILL")
      facts["agentGoneMs"] = await agentsEnd(home!, old, vaultDir)
      await groupEnds(group)
      again = await reopen(path.dirname(vaultDir), home!)
      const { page: next } = again
      facts["kept"] = await stored(next)
      await enableAiTasks(next, agent.cli)
      await openTaskChute(next)
      facts["rowOpened"] = await running(next)

      const said = agent.messages().length
      await next.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
      await next.locator(".ai-chat__row").first().click({ timeout: 10_000 })
      facts["card"] = await next.locator(".ai-chat__card.is-interrupted").isVisible()
      await next.locator(".ai-chat__input").fill("Continue")
      await next.locator(".ai-chat__input").press("Enter")
      await expect.poll(() => agent.messages().length, { timeout: 20_000 }).toBeGreaterThan(said)
      await expect.poll(() => sizes().wentOn, { timeout: 20_000 }).toBeGreaterThan(0)
      await sleep(2 * SECOND)
      const first = agentPids(home!)
      facts["wentOn"] = { living: first.length, row: await running(next), ledger: ledger(home!, vaultDir), sizes: sizes() }

      const from = Date.now()
      await attempt(facts, "pressed", () => taskRow(next, TASK).locator(".play-stop-button").click({ timeout: 10_000 }))
      const asked = new Set<string>()
      const seen: Record<string, unknown>[] = []
      for (const second of [0.5, 1, 2, 4, 6, 8, 10]) {
        await sleep(Math.max(0, from + second * SECOND - Date.now()))
        for (const text of await next.locator(".modal, .notice").allInnerTexts()) asked.add(text.replace(/\s+/g, " ").slice(0, 200))
        const living = agentPids(home!)
        seen.push({ atMs: Date.now() - from, living: living.length, ofWentOn: living.filter((pid) => first.includes(pid)).length, sizes: sizes() })
      }
      facts["afterStart"] = seen
      // Questions and notices, in the words of the screen.
      facts["asked"] = [...asked]
      facts["rowAfterStart"] = await running(next)
      facts["ledgerAfterStart"] = ledger(home!, vaultDir)
      facts["runsOnScreen"] = await next.locator(".ai-chat__row[data-run]").count()
      facts["opened sessions"] = agent
        .received()
        .map(({ method }) => method)
        .filter((method) => method === "session/new" || method === "session/load")
    } catch (error) {
      facts["stoppedBy"] = String(error).replace(/\s+/g, " ").slice(0, 300)
    } finally {
      again?.kill()
      fact(facts)
    }
  })

  for (const from of ["the past chats", "the chat still on screen"] as const) {
    test(`Facts: the start button of a task that was stopped and went on from ${from}`, async ({ obsidian, home }, info) => {
      test.setTimeout(150_000)
      const { page, vaultDir } = obsidian
      const facts: Record<string, unknown> = { how: "stop, go on, start", from }
      const ownNote = path.join(vaultDir, "written-by-the-chat-that-went-on.md")
      const sizes = () => ({ wentOn: fs.existsSync(ownNote) ? fs.statSync(ownNote).size : 0, started: sizeOfNote(vaultDir) })
      const goesOn = writing(vaultDir).map((step): FakeStep => (typeof step === "object" && "write" in step ? { write: { file: ownNote, text: "y\n" } } : step))
      const rows = page.locator(`.taskchute-view-root .task-item[data-task-path="${TASK}"]`)
      const rowStates = async () => {
        const states: string[] = []
        for (const row of await rows.all()) states.push(await rowState(row))
        return states
      }
      const screenOf = async () => ({ rows: await rowStates(), timers: (await readRunningTaskPaths(vaultDir)).length, living: agentPids(home!).length, ledger: ledger(home!, vaultDir), sizes: sizes() })
      const said = new Set<string>()
      const listen = async () => {
        for (const text of await page.locator(".modal, .notice").allInnerTexts()) said.add(text.replace(/\s+/g, " ").slice(0, 200))
      }
      try {
        const agent = writeFakeAgent(home!, { turns: [[reply("Here is a draft.")], goesOn] })
        await startTask(page, agent)
        await expect(page.locator(".ai-chat__reply")).toHaveCount(1, { timeout: 20_000 })
        await sleep(3 * SECOND)
        facts["started"] = await screenOf()
        await rows.first().locator(".play-stop-button").click()
        await expect.poll(() => agentPids(home!).length, { timeout: 20_000 }).toBe(0)
        await sleep(2 * SECOND)
        await listen()
        facts["stopped"] = { ...(await screenOf()), said: [...said] }
        said.clear()

        if (from === "the past chats") {
          await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
          facts["listed"] = await page.locator(".ai-chat__row").allInnerTexts()
          await page.locator(".ai-chat__row").first().click({ timeout: 10_000 })
        }
        await page.locator(".ai-chat__input").fill("Continue", { timeout: 10_000 })
        await page.locator(".ai-chat__input").press("Enter")
        await expect.poll(() => sizes().wentOn, { timeout: 20_000 }).toBeGreaterThan(0)
        await sleep(2 * SECOND)
        const first = agentPids(home!)
        facts["wentOn"] = await screenOf()
        await page.screenshot({ path: info.outputPath("went-on.png") })

        // A task that did not go on with its chat is stopped still: its row offers to start it.
        const start = page.locator(`.taskchute-view-root .task-item[data-task-path="${TASK}"] .play-stop-button:not(.stop)`).last()
        facts["startIsOffered"] = await start.count()
        const at = Date.now()
        await attempt(facts, "pressed", () => start.click({ timeout: 5_000 }))
        const seen: Record<string, unknown>[] = []
        for (const second of [0.5, 1, 2, 4, 7, 10]) {
          await sleep(Math.max(0, at + second * SECOND - Date.now()))
          await listen()
          const living = agentPids(home!)
          seen.push({ atMs: Date.now() - at, living: living.length, ofWentOn: living.filter((pid) => first.includes(pid)).length, sizes: sizes() })
        }
        facts["afterStart"] = seen
        facts["said"] = [...said]
        facts["screen"] = await screenOf()
        facts["sessions"] = agent.received().map(({ method }) => method).filter((method) => method === "session/new" || method === "session/load")
        await page.screenshot({ path: info.outputPath("after-start.png") })

        await attempt(facts, "stoppedAgain", () => page.locator(`.taskchute-view-root .task-item[data-task-path="${TASK}"] .play-stop-button.stop`).first().click({ timeout: 5_000 }))
        await sleep(5 * SECOND)
        const left = agentPids(home!)
        facts["afterStop"] = { ...(await screenOf()), ofWentOn: left.filter((pid) => first.includes(pid)).length }
      } catch (error) {
        facts["stoppedBy"] = String(error).replace(/\s+/g, " ").slice(0, 300)
        await page.screenshot({ path: info.outputPath("stopped-by.png") }).catch(() => undefined)
      } finally {
        fact(facts)
      }
    })
  }

  test("Facts: an older chat of a task goes on while the task runs", async ({ obsidian, home }, info) => {
    test.setTimeout(150_000)
    const { page, vaultDir } = obsidian
    const facts: Record<string, unknown> = { how: "stop, start again, go on with the older chat" }
    const ownNote = path.join(vaultDir, "written-by-the-chat-that-went-on.md")
    const sizes = () => ({ wentOn: fs.existsSync(ownNote) ? fs.statSync(ownNote).size : 0, started: sizeOfNote(vaultDir) })
    const goesOn = writing(vaultDir).map((step): FakeStep => (typeof step === "object" && "write" in step ? { write: { file: ownNote, text: "y\n" } } : step))
    const rows = page.locator(`.taskchute-view-root .task-item[data-task-path="${TASK}"]`)
    const screenOf = async () => {
      const states: string[] = []
      for (const row of await rows.all()) states.push(await rowState(row))
      return { rows: states, timers: (await readRunningTaskPaths(vaultDir)).length, living: agentPids(home!).length, sizes: sizes() }
    }
    const said = new Set<string>()
    try {
      const agent = writeFakeAgent(home!, { turns: [writing(vaultDir), goesOn] })
      await startTask(page, agent)
      await expect(page.locator(".ai-chat__reply")).toHaveCount(1, { timeout: 20_000 })
      await sleep(3 * SECOND)
      await rows.first().locator(".play-stop-button").click()
      await expect.poll(() => agentPids(home!).length, { timeout: 20_000 }).toBe(0)
      await sleep(2 * SECOND)
      facts["stopped"] = await screenOf()
      await rows.last().locator(".play-stop-button").click()
      await expect.poll(() => agentPids(home!).length, { timeout: 20_000 }).toBe(1)
      await sleep(3 * SECOND)
      const task = agentPids(home!)
      facts["startedAgain"] = await screenOf()

      await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
      const older = page.locator(".ai-chat__row:not([data-run])").first()
      facts["listed"] = await page.locator(".ai-chat__row").allInnerTexts()
      await older.click({ timeout: 10_000 })
      await page.locator(".ai-chat__input").fill("Continue", { timeout: 10_000 })
      const at = Date.now()
      await page.locator(".ai-chat__input").press("Enter")
      const seen: Record<string, unknown>[] = []
      for (const second of [0.5, 1, 2, 4, 7, 10]) {
        await sleep(Math.max(0, at + second * SECOND - Date.now()))
        for (const text of await page.locator(".modal, .notice").allInnerTexts()) said.add(text.replace(/\s+/g, " ").slice(0, 200))
        const living = agentPids(home!)
        seen.push({ atMs: Date.now() - at, living: living.length, ofTask: living.filter((pid) => task.includes(pid)).length, sizes: sizes() })
      }
      facts["afterGoingOn"] = seen
      facts["said"] = [...said]
      facts["screen"] = await screenOf()
      await page.screenshot({ path: info.outputPath("older-chat.png") })
    } catch (error) {
      facts["stoppedBy"] = String(error).replace(/\s+/g, " ").slice(0, 300)
      await page.screenshot({ path: info.outputPath("stopped-by.png") }).catch(() => undefined)
    } finally {
      fact(facts)
    }
  })

  test("Facts: what a person does that reloads the window", async ({ obsidian }) => {
    test.setTimeout(150_000)
    const { page } = obsidian
    const facts: Record<string, unknown> = { how: "what reloads" }
    const dialogs: string[] = []
    answerDialogs(page, dialogs)
    const actions: Record<string, () => Promise<unknown>> = {
      "light and dark": () => page.evaluate(() => (window.app as unknown as { changeTheme(name: string): void }).changeTheme("moonstone")),
      "a theme": () => page.evaluate(() => (window.app as unknown as { customCss: { setTheme(name: string): void } }).customCss.setTheme("")),
      "a setting": () => page.evaluate(() => (window.app.vault as unknown as { setConfig(name: string, value: unknown): void }).setConfig("showLineNumber", true)),
      "a plugin off and on": () =>
        page.evaluate(async (id) => {
          const plugins = window.app.plugins as unknown as { disablePlugin(id: string): Promise<void>; enablePlugin(id: string): Promise<void> }
          await plugins.disablePlugin(id)
          await plugins.enablePlugin(id)
        }, PLUGIN_ID),
      "the command app:reload": () => page.evaluate(() => void window.app.commands.executeCommandById("app:reload")).catch(() => undefined),
    }
    try {
      facts["version"] = await page.evaluate(() => (window as unknown as { require(name: string): { apiVersion?: string } }).require("obsidian")?.apiVersion ?? navigator.userAgent).catch(() => "unknown")
      facts["commands"] = await page.evaluate(() =>
        Object.values((window.app.commands as unknown as { commands: Record<string, { id: string; name: string }> }).commands)
          .filter(({ id, name }) => /reload|relaunch|restart/i.test(`${id} ${name}`))
          .map(({ id, name }) => `${id} = ${name}`),
      )
      const reloaded: Record<string, unknown> = {}
      for (const [name, act] of Object.entries(actions)) {
        await attempt(reloaded, name, async () => {
          await page.evaluate(() => {
            ;(window as unknown as { sameWindow: boolean }).sameWindow = true
          })
          await act()
          await sleep(5 * SECOND)
          const same = await page.evaluate(() => (window as unknown as { sameWindow?: boolean }).sameWindow === true)
          return same ? "not reloaded" : "reloaded"
        })
      }
      facts["reloaded"] = reloaded
    } catch (error) {
      facts["stoppedBy"] = String(error).replace(/\s+/g, " ").slice(0, 300)
    } finally {
      fact({ ...facts, dialogs })
    }
  })

  test("turning the plugin off and on in the middle of a reply never has two AIs", async ({ obsidian, home }) => {
    test.setTimeout(120_000)
    const { page, vaultDir } = obsidian
    const agent = writeFakeAgent(home!, { turns: [writing(vaultDir), [reply("Went on.")]] })
    await startTask(page, agent)
    await expect(page.locator(".ai-chat__reply")).toHaveCount(1, { timeout: 20_000 })
    const pids = agentPids(home!)
    await page.evaluate(async (id) => {
      const plugins = window.app.plugins as unknown as { disablePlugin(id: string): Promise<void>; enablePlugin(id: string): Promise<void> }
      await plugins.disablePlugin(id)
      await plugins.enablePlugin(id)
    }, PLUGIN_ID)
    await enableAiTasks(page, agent.cli)
    await openTaskChute(page)
    // Past the time the runtime of the plugin that was turned off is kept for the next one.
    await sleep(15_000)
    const alive = agentPids(home!)
    const row = await rowState(taskRow(page, TASK))
    fact({ how: "off and on", sameAgent: alive.length === 1 && alive[0] === pids[0], agents: alive.length, row, ledger: ledger(home!, vaultDir) })
    expect(alive.length).toBeLessThanOrEqual(1)
    expect(row, "the task runs as long as its AI does").toBe(alive.length === 1 ? "running" : "idle")
  })
})
