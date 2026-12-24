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

  test("quitting Obsidian in the middle of a reply ends the AI, and the chat is there again", async ({ obsidian, home }) => {
    test.setTimeout(150_000)
    const { page, vaultDir } = obsidian
    const agent = writeFakeAgent(home!, { turns: [writing(vaultDir), [reply("Went on.")]] })
    await startTask(page, agent)
    await expect(page.locator(".ai-chat__reply")).toHaveCount(1, { timeout: 20_000 })
    const pids = agentPids(home!)
    const group = await groupOf(page)
    await page.evaluate(() => {
      const { remote } = (window as unknown as { require(name: string): { remote: { app: { quit(): void } } } }).require("electron")
      window.setTimeout(() => remote.app.quit(), 0)
    })
    const agentGoneMs = await agentsEnd(home!, pids, vaultDir)
    await groupEnds(group)

    const again = await reopen(path.dirname(vaultDir), home!)
    try {
      const kept = await stored(again.page)
      await enableAiTasks(again.page, agent.cli)
      await openTaskChute(again.page)
      await expect.poll(() => rowState(taskRow(again.page, TASK)), { timeout: 20_000 }).toBe("idle")
      await expect.poll(() => ledger(home!, vaultDir), { timeout: 20_000 }).toEqual(["interrupted/saved"])
      fact({ how: "quit", agentGoneMs, kept, ledger: ledger(home!, vaultDir), log: aiRunLogStatuses(vaultDir) })
      expect(kept.runs).toHaveLength(1)
      expect(kept.threads).toBe(1)
    } finally {
      again.kill()
    }
  })

  test("reloading Obsidian in the middle of a reply ends the AI, and the chat is there again", async ({ obsidian, home }) => {
    test.setTimeout(120_000)
    const { page, vaultDir } = obsidian
    const agent = writeFakeAgent(home!, { turns: [writing(vaultDir), [reply("Went on.")]] })
    await startTask(page, agent)
    await expect(page.locator(".ai-chat__reply")).toHaveCount(1, { timeout: 20_000 })
    const pids = agentPids(home!)
    await page.reload()
    const agentGoneMs = await agentsEnd(home!, pids, vaultDir)
    await isLoaded(page)
    const kept = await stored(page)
    await enableAiTasks(page, agent.cli)
    await openTaskChute(page)
    await expect.poll(() => rowState(taskRow(page, TASK)), { timeout: 20_000 }).toBe("idle")
    await expect.poll(() => ledger(home!, vaultDir), { timeout: 20_000 }).toEqual(["interrupted/saved"])
    fact({ how: "reload", agentGoneMs, kept, ledger: ledger(home!, vaultDir), log: aiRunLogStatuses(vaultDir) })
    expect(kept.runs).toHaveLength(1)
    expect(kept.threads).toBe(1)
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
