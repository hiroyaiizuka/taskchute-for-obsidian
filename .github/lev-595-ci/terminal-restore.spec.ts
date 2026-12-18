// LEV-595, CI only: does a terminal AI come back when Obsidian is killed soon
// after it started? Each scene runs a number of rounds fixed before the first
// run, writes what it saw to OUT, and asserts on the counts at the end.
import { type ChildProcess, spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { type Browser, type Page, chromium, expect, test } from "@playwright/test"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, writeNodeCli } from "../helpers/aiTask"
import { REPO_ROOT } from "../obsidian/paths"

const OUT = process.env.OUT ?? "."
const PLUGIN = process.env.PLUGIN_DIR || REPO_ROOT
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const report = (scene: string, data: unknown) => {
  fs.mkdirSync(OUT, { recursive: true })
  fs.appendFileSync(path.join(OUT, `${scene}.jsonl`), `${JSON.stringify(data)}\n`)
  console.log(scene, JSON.stringify(data).slice(0, 2000))
}
const until = async <T>(what: string, read: () => T | Promise<T>, ms = 40_000): Promise<NonNullable<T>> => {
  const deadline = Date.now() + ms
  for (;;) {
    const value = await read()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`)
    await sleep(10)
  }
}
const maybe = async <T>(read: () => T | Promise<T>, ms: number): Promise<T | null> => {
  try {
    return await until("", read, ms)
  } catch {
    return null
  }
}
const isAlive = (pid: number | null) => {
  if (pid === null) return false
  try {
    process.kill(pid, 0)
    return fs.readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1][0] !== "Z"
  } catch {
    return false
  }
}
/** `count` times spread evenly from `from` to `to` seconds. */
const spread = (count: number, from: number, to: number) =>
  Array.from({ length: count }, (_, i) => from + ((to - from) * i) / (count - 1))

interface LedgerRun {
  runId: string
  status: string
  endedAt: string | null
  log: string | null
}
interface Manager {
  startRun(file: unknown, options: { mode: string }): Promise<{ id: string }>
  getRun(id: string): { status: string } | undefined
  sendTerminalInput(id: string, data: string): void
  disposeAndWait(): Promise<void>
}
type Plugins = Record<string, { aiTaskManager?: Manager }>

const ATTACHMENTS = /^taskchute-plus-ai-terminals-[0-9a-f]{24}\.json$/

/** The files where the plugin keeps live terminals outside localStorage, and the runs they name. */
function attachmentFiles(): { files: number; runIds: string[] } {
  const names = fs.readdirSync(os.tmpdir()).filter((name) => ATTACHMENTS.test(name))
  const runIds = names.flatMap((name) => {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(os.tmpdir(), name), "utf8")) as { runs?: Array<{ record?: { id?: string } }> }
      return (parsed.runs ?? []).map((run) => run.record?.id ?? "")
    } catch {
      return ["<unreadable>"]
    }
  })
  return { files: names.length, runIds }
}

/** A vault, a home and the fake AIs of one test. */
class Desk {
  readonly home: string
  readonly vault: string
  readonly bin: string
  readonly cli: string
  readonly bodies: Body[] = []

  constructor(readonly dir: string) {
    this.home = path.join(dir, "home")
    this.vault = path.join(dir, "vault")
    this.bin = path.join(dir, "bin")
    for (const made of [this.home, this.vault, this.bin]) fs.mkdirSync(made, { recursive: true })
    const target = path.join(this.vault, ".obsidian", "plugins", PLUGIN_ID)
    fs.mkdirSync(target, { recursive: true })
    for (const file of ["main.js", "manifest.json", "styles.css"]) fs.copyFileSync(path.join(PLUGIN, file), path.join(target, file))
    fs.writeFileSync(path.join(this.vault, ".obsidian", "community-plugins.json"), JSON.stringify([PLUGIN_ID]))
    fs.writeFileSync(path.join(this.vault, ".obsidian", "app.json"), JSON.stringify({ nativeMenus: false }))
    fs.mkdirSync(path.join(this.vault, TASK_FOLDER), { recursive: true })
    for (let i = 0; i < 4; i += 1) {
      fs.writeFileSync(
        path.join(this.vault, TASK_FOLDER, `Task${i}.md`),
        `---\ntags:\n  - task\ntaskId: tc-e2e-${i}\nai_task: true\nai_task_host: claude\n---\n\n## Prompt\n\nwork\n`,
      )
    }
    // Writes its pid at once, every input it reads, and ends when told to by a file.
    this.cli = writeNodeCli(this.bin, "claude", [
      `const fs = require("node:fs")`,
      `const run = process.env.TCO_RUN_ID`,
      `fs.writeFileSync(__dirname + "/pid-" + run, String(process.pid))`,
      `process.stdin.on("data", (data) => fs.appendFileSync(__dirname + "/input-" + run, data))`,
      `setInterval(() => {`,
      `  if (fs.existsSync(__dirname + "/finish-" + run)) process.exit(0)`,
      `}, 20)`,
    ].join("\n"))
  }

  get ledgerPath(): string {
    const mark = crypto.createHash("sha256").update(fs.realpathSync.native(this.vault).normalize("NFC"), "utf8").digest("hex").slice(0, 24)
    return path.join(this.home, ".taskchute", "runtime", `${mark}.json`)
  }

  run(id: string): LedgerRun | undefined {
    try {
      return (JSON.parse(fs.readFileSync(this.ledgerPath, "utf8")) as { runs: LedgerRun[] }).runs.find((run) => run.runId === id)
    } catch {
      return undefined
    }
  }

  pid(runId: string): number | null {
    const file = path.join(this.bin, `pid-${runId}`)
    return fs.existsSync(file) ? Number(fs.readFileSync(file, "utf8")) || null : null
  }

  input(runId: string): string {
    const file = path.join(this.bin, `input-${runId}`)
    return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : ""
  }

  /** Fake AIs alive now, whatever run they belong to. */
  aliveAis(): number {
    return fs.readdirSync(this.bin).filter((name) => name.startsWith("pid-") && isAlive(this.pid(name.slice(4)))).length
  }

  finish(runId: string): void {
    fs.writeFileSync(path.join(this.bin, `finish-${runId}`), "")
  }

  async open(config: string): Promise<Body> {
    const body = new Body(this, config)
    this.bodies.push(body)
    await body.open()
    return body
  }

  clear(): void {
    for (const body of this.bodies) body.kill()
    if (!fs.existsSync(this.bin)) return
    for (const name of fs.readdirSync(this.bin).filter((file) => file.startsWith("pid-"))) {
      const pid = this.pid(name.slice(4))
      if (pid !== null && isAlive(pid)) process.kill(pid, "SIGKILL")
    }
  }
}

/** One Obsidian process with its own user-data-dir. */
class Body {
  page!: Page
  private browser?: Browser
  private child?: ChildProcess
  private port = 0
  readonly vaultId: string

  constructor(private readonly desk: Desk, readonly config: string) {
    this.vaultId = crypto.createHash("sha256").update(config).digest("hex").slice(0, 16)
  }

  async open(): Promise<void> {
    const configDir = path.join(this.desk.dir, this.config)
    if (!fs.existsSync(configDir)) {
      fs.mkdirSync(configDir, { recursive: true })
      fs.writeFileSync(
        path.join(configDir, "obsidian.json"),
        JSON.stringify({ updateDisabled: true, vaults: { [this.vaultId]: { path: this.desk.vault, ts: Date.now(), open: true } } }),
      )
      const asar = process.env.TASKCHUTE_E2E_APP_ASAR
      if (asar) fs.copyFileSync(asar, path.join(configDir, path.basename(asar)))
    }
    this.port = await new Promise<number>((resolve, reject) => {
      const server = net.createServer()
      server.once("error", reject)
      server.listen(0, "127.0.0.1", () => {
        const { port } = server.address() as net.AddressInfo
        server.close(() => resolve(port))
      })
    })
    this.child = spawn(
      process.env.TASKCHUTE_E2E_OBSIDIAN as string,
      ["--use-mock-keychain", "--no-sandbox", `--user-data-dir=${configDir}`, `--remote-debugging-port=${this.port}`],
      {
        detached: true,
        stdio: "ignore",
        env: { ...process.env, LD_LIBRARY_PATH: process.env.TASKCHUTE_E2E_LD_LIBRARY_PATH ?? "", HOME: this.desk.home, USERPROFILE: this.desk.home },
      },
    )
    await this.attach()
    const trusted = await this.page.evaluate((id) => {
      const key = `enable-plugin-${id}`
      const before = localStorage.getItem(key) === "true"
      localStorage.setItem(key, "true")
      localStorage.setItem("language", "en")
      return before
    }, this.vaultId)
    if (!trusted) await this.page.reload()
    await this.loaded()
  }

  async attach(): Promise<void> {
    this.page = await until("the vault window", async () => {
      this.browser ??= await chromium.connectOverCDP(`http://127.0.0.1:${this.port}`).catch(() => undefined)
      for (const page of this.browser?.contexts().flatMap((context) => context.pages()) ?? []) {
        if (await page.evaluate(() => window.app?.workspace?.layoutReady === true).catch(() => false)) return page
      }
      return null
    }, 60_000)
  }

  async loaded(): Promise<void> {
    await this.page.waitForFunction(
      (id) => window.app?.workspace?.layoutReady === true && !!window.app.plugins.plugins[id], PLUGIN_ID, { timeout: 60_000 })
  }

  enable = () => enableAiTasks(this.page, this.desk.cli, "terminal")

  async knowsTask(task: number): Promise<void> {
    await this.page.waitForFunction((file) => {
      const { metadataCache } = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: { ai_task?: unknown } } | null } }
      return metadataCache.getCache(file)?.frontmatter?.ai_task === true
    }, `${TASK_FOLDER}/Task${task}.md`, { timeout: 60_000 })
  }

  /** Starts a terminal run; resolves with its id and when its AI process was first seen. */
  async start(task: number): Promise<{ id: string; calledAt: number; aiSeenAt: number }> {
    await this.knowsTask(task)
    const calledAt = Date.now()
    const id = await this.page.evaluate(
      async ([plugin, file]) => {
        const { aiTaskManager } = (window.app.plugins.plugins as Plugins)[plugin]
        const vault = window.app.vault as unknown as { getAbstractFileByPath(path: string): unknown }
        return (await aiTaskManager!.startRun(vault.getAbstractFileByPath(file), { mode: "terminal" })).id
      },
      [PLUGIN_ID, `${TASK_FOLDER}/Task${task}.md`] as const,
    )
    await until("the AI runs", () => this.desk.pid(id))
    return { id, calledAt, aiSeenAt: Date.now() }
  }

  /** What starting the same task again says: the error's name, or "started". */
  startAgain = (task: number) =>
    this.page.evaluate(
      async ([plugin, file]) => {
        const { aiTaskManager } = (window.app.plugins.plugins as Plugins)[plugin]
        const vault = window.app.vault as unknown as { getAbstractFileByPath(path: string): unknown }
        try {
          await aiTaskManager!.startRun(vault.getAbstractFileByPath(file), { mode: "terminal" })
          return "started"
        } catch (error) {
          return (error as Error).name || (error as Error).message
        }
      },
      [PLUGIN_ID, `${TASK_FOLDER}/Task${task}.md`] as const,
    )

  status = (runId: string) =>
    this.page.evaluate(
      ([plugin, id]) => (window.app.plugins.plugins as Plugins)[plugin].aiTaskManager?.getRun(id)?.status ?? null,
      [PLUGIN_ID, runId] as const,
    )

  send = (runId: string, data: string) =>
    this.page.evaluate(
      ([plugin, id, text]) => (window.app.plugins.plugins as Plugins)[plugin].aiTaskManager!.sendTerminalInput(id, text),
      [PLUGIN_ID, runId, data] as const,
    )

  async tabs(runId: string): Promise<number> {
    await openTaskChute(this.page)
    await sleep(1_000)
    return this.page.locator(`.ai-run-pane__tab[data-run-id="${runId}"]`).count()
  }

  /** As the settings tab switches AI tasks off. */
  switchOff = () =>
    this.page.evaluate(async (id) => {
      const plugin = (window.app.plugins.plugins as Plugins)[id] as unknown as {
        aiTaskManager: Manager
        licenseManager: { isActive: () => boolean; state: unknown; listeners: Set<(state: unknown) => void> }
      }
      const manager = plugin.aiTaskManager
      plugin.licenseManager.isActive = () => false
      plugin.licenseManager.state = { status: "inactive" }
      for (const listener of plugin.licenseManager.listeners) listener({ status: "inactive" })
      await manager.disposeAndWait().catch(() => undefined)
    }, PLUGIN_ID)

  /** The login shell a terminal run lives in outlasts its CLI. */
  async finishTerminal(runId: string): Promise<void> {
    const pid = this.desk.pid(runId)
    this.desk.finish(runId)
    await until("the CLI is gone", () => !isAlive(pid))
    await this.send(runId, "exit\r")
  }

  /** As the user closes it, not a crash. */
  async close(): Promise<void> {
    const child = this.child!
    const gone = new Promise((resolve) => child.once("exit", resolve))
    this.page.on("dialog", (dialog) => void dialog.accept().catch(() => undefined))
    await this.page.evaluate(() => window.setTimeout(() => window.close(), 0))
    await Promise.race([gone, sleep(15_000).then(() => Promise.reject(new Error("Obsidian did not close")))])
    this.browser = undefined
    this.child = undefined
  }

  kill(): void {
    try {
      if (this.child?.pid !== undefined) process.kill(-this.child.pid, "SIGKILL")
    } catch {
      // Already gone.
    }
    this.child = undefined
  }
}

/** What the reopened Obsidian made of a run that was alive before. */
interface Back {
  status: string | null
  tabs: number
  ledger: string | null
  aiAlive: boolean
  samePid: boolean
  inputReached: boolean
  startAgain: string
  aliveAis: number
}

async function lookAfterReopen(desk: Desk, body: Body, id: string, task: number, pid: number | null, round: number): Promise<Back> {
  const status = (await maybe(async () => ((await body.status(id)) === "running" ? "running" : null), 15_000)) ?? (await body.status(id))
  const tabs = await body.tabs(id)
  let inputReached = false
  if (status === "running") {
    const marker = `ping-${round}-${Date.now()}`
    await body.send(id, `${marker}\r`)
    inputReached = (await maybe(() => desk.input(id).includes(marker), 10_000)) === true
  }
  const startAgain = await body.startAgain(task)
  await sleep(1_500)
  return {
    status,
    tabs,
    ledger: desk.run(id)?.status ?? null,
    aiAlive: isAlive(pid),
    samePid: pid !== null && desk.pid(id) === pid,
    inputReached,
    startAgain,
    aliveAis: desk.aliveAis(),
  }
}

/** Ends this round's AIs, restored or not, so the next round starts with none. */
async function endRound(desk: Desk, body: Body, id: string, back: { status: string | null }): Promise<void> {
  if (back.status === "running") {
    await body.finishTerminal(id).catch(() => undefined)
    await maybe(() => desk.run(id)?.endedAt, 30_000)
  }
  desk.finish(id)
  for (const name of fs.readdirSync(desk.bin).filter((file) => file.startsWith("pid-"))) {
    const pid = desk.pid(name.slice(4))
    if (pid !== null && isAlive(pid)) process.kill(pid, "SIGKILL")
  }
  await sleep(500)
  body.kill()
}

const isRestored = (back: Back) =>
  back.status === "running" && back.tabs === 1 && back.ledger === "running" && back.samePid && back.aiAlive && back.inputReached &&
  back.startAgain !== "started" && back.aliveAis === 1

let desk: Desk
test.afterEach(() => desk?.clear())

/** Kill Obsidian `seconds` after the AI was seen, open it again, and look. Even rounds use a profile never used before. */
async function crashAfter(scene: string, waits: number[]) {
  desk = new Desk(test.info().outputPath("desk"))
  const rows: Array<Record<string, unknown> & { back: Back }> = []
  for (const [round, seconds] of waits.entries()) {
    const config = round % 2 === 0 ? `fresh-${round}` : "reused"
    const task = round % 4
    let body = await desk.open(config)
    await body.enable()
    const { id, calledAt, aiSeenAt } = await body.start(task)
    await sleep(Math.max(0, aiSeenAt + seconds * 1_000 - Date.now()))
    const filesAtCrash = attachmentFiles()
    const crashedAt = Date.now()
    body.kill()
    const pid = desk.pid(id)
    await sleep(500)
    body = await desk.open(config)
    await body.enable()
    const back = await lookAfterReopen(desk, body, id, task, pid, round)
    const row = {
      round,
      profile: round % 2 === 0 ? "fresh" : "reused",
      seconds: Number(seconds.toFixed(3)),
      msFromStartCall: crashedAt - calledAt,
      msFromAiSeen: crashedAt - aiSeenAt,
      attachmentFileNamedRun: filesAtCrash.runIds.includes(id),
      back,
      restored: isRestored(back),
    }
    rows.push(row)
    report(scene, row)
    await endRound(desk, body, id, back)
  }
  const failed = rows.filter((row) => !row.restored)
  report(`${scene}-summary`, {
    plugin: PLUGIN === REPO_ROOT ? "this commit" : PLUGIN,
    rounds: rows.length,
    restored: rows.length - failed.length,
    notRestored: failed.length,
    noTab: rows.filter(({ back }) => back.tabs === 0).length,
    twoTabs: rows.filter(({ back }) => back.tabs > 1).length,
    ledgerNotRunning: rows.filter(({ back }) => back.ledger !== "running").length,
    inputLost: rows.filter(({ back }) => !back.inputReached).length,
    startedTwice: rows.filter(({ back }) => back.startAgain === "started" || back.aliveAis > 1).length,
    aiAliveButNotRestored: failed.filter(({ back }) => back.aiAlive).length,
    failedAt: failed.map((row) => ({ round: row.round, profile: row.profile, seconds: row.seconds, status: row.back.status, ledger: row.back.ledger })),
  })
  return failed
}

test("soon", async () => {
  test.setTimeout(5_400_000)
  expect(await crashAfter("soon", spread(24, 0, 4))).toEqual([])
})

test("late", async () => {
  test.setTimeout(5_400_000)
  expect(await crashAfter("late", spread(20, 5, 10))).toEqual([])
})

/**
 * Something ends the window without a crash (or ends the run first) `seconds`
 * after the AI was seen; then Obsidian is opened again. Nothing may come back
 * twice, nothing alive may be left behind, and nothing ended may come back as
 * running.
 */
async function endsThen(scene: string, end: (body: Body, id: string) => Promise<Body>) {
  desk = new Desk(test.info().outputPath("desk"))
  const rows: Array<Record<string, unknown>> = []
  const wrong: Array<Record<string, unknown>> = []
  for (const [round, seconds] of spread(20, 0, 4).entries()) {
    const config = round % 2 === 0 ? `fresh-${round}` : "reused"
    const task = round % 4
    let body = await desk.open(config)
    await body.enable()
    const { id, aiSeenAt } = await body.start(task)
    const pid = desk.pid(id)
    await sleep(Math.max(0, aiSeenAt + seconds * 1_000 - Date.now()))
    body = await end(body, id)
    const aiAliveBeforeLook = isAlive(pid)
    const filesBetween = attachmentFiles()
    const ledgerBetween = desk.run(id)?.status ?? null
    const status = (await maybe(async () => ((await body.status(id)) === "running" ? "running" : null), aiAliveBeforeLook ? 15_000 : 3_000)) ?? (await body.status(id))
    const tabs = await body.tabs(id)
    await sleep(1_000)
    const row = {
      round,
      seconds: Number(seconds.toFixed(3)),
      aiAliveBeforeLook,
      ledgerBetween,
      attachmentFileNamedRunBetween: filesBetween.runIds.includes(id),
      status,
      tabs,
      ledger: desk.run(id)?.status ?? null,
      aiAlive: isAlive(pid),
      aliveAis: desk.aliveAis(),
    }
    const problems = [
      tabs > 1 && "two tabs",
      row.aliveAis > 1 && "two AIs",
      row.aiAlive && status !== "running" && "alive but not restored",
      row.aiAlive && row.ledger !== "running" && "ended while alive",
      !row.aiAlive && status === "running" && "restored though ended",
      !row.aiAlive && row.ledger === "running" && "ledger running though ended",
    ].filter(Boolean)
    rows.push({ ...row, problems })
    if (problems.length > 0) wrong.push({ ...row, problems })
    report(scene, { ...row, problems })
    await endRound(desk, body, id, { status })
  }
  report(`${scene}-summary`, {
    rounds: rows.length,
    wrong: wrong.length,
    aiAliveAfter: rows.filter((row) => row.aiAlive).length,
    restoredRunning: rows.filter((row) => row.status === "running").length,
    attachmentFileNamedEndedRun: rows.filter((row) => !row.aiAliveBeforeLook && row.attachmentFileNamedRunBetween).length,
  })
  return wrong
}

test("close", async () => {
  test.setTimeout(5_400_000)
  const wrong = await endsThen("close", async (body) => {
    await body.close()
    const { config } = body
    const again = await desk.open(config)
    await again.enable()
    return again
  })
  expect(wrong).toEqual([])
})

test("reload", async () => {
  test.setTimeout(5_400_000)
  const wrong = await endsThen("reload", async (body) => {
    await body.page.reload()
    await body.loaded()
    await body.enable()
    return body
  })
  expect(wrong).toEqual([])
})

// AI tasks switched off, then Obsidian killed before localStorage reached the disk.
test("off", async () => {
  test.setTimeout(5_400_000)
  const wrong = await endsThen("off", async (body) => {
    await body.switchOff()
    await sleep(300)
    body.kill()
    const { config } = body
    await sleep(500)
    const again = await desk.open(config)
    await again.enable()
    return again
  })
  expect(wrong).toEqual([])
})

// The AI ended and the ledger said so; Obsidian killed right after.
test("ended", async () => {
  test.setTimeout(5_400_000)
  const wrong = await endsThen("ended", async (body, id) => {
    await body.finishTerminal(id)
    await until("the ledger says it ended", () => desk.run(id)?.endedAt, 30_000)
    body.kill()
    const { config } = body
    await sleep(500)
    const again = await desk.open(config)
    await again.enable()
    return again
  })
  expect(wrong).toEqual([])
})
