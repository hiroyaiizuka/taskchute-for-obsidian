// LEV-563, CI only: the run ledger written by real Obsidian, read from outside.
// Each scene repeats a number of rounds fixed before the first run, writes what
// it counted to OUT, and then asserts on the counts.
import { type ChildProcess, spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import { createRequire } from "node:module"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { type Browser, type Page, chromium, expect, test } from "@playwright/test"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, writeNodeCli } from "../helpers/aiTask"
import { REPO_ROOT } from "../obsidian/paths"

const OUT = process.env.OUT ?? "."
const ROUNDS = Number(process.env.ROUNDS ?? 20)
const BASE_PLUGIN = process.env.BASE_PLUGIN ?? ""
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const report = (scene: string, data: unknown) => {
  fs.mkdirSync(OUT, { recursive: true })
  fs.appendFileSync(path.join(OUT, `${scene}.jsonl`), `${JSON.stringify(data)}\n`)
  console.log(scene, JSON.stringify(data).slice(0, 1500))
}
const until = async <T>(what: string, read: () => T | Promise<T>, ms = 40_000): Promise<NonNullable<T>> => {
  const deadline = Date.now() + ms
  for (;;) {
    const value = await read()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`)
    await sleep(20)
  }
}
const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return fs.readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1][0] !== "Z"
  } catch {
    return false
  }
}
const summary = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b)
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]
  return { count: sorted.length, min: sorted[0], median: at(0.5), p90: at(0.9), max: sorted.at(-1) }
}

interface Run {
  runId: string
  mode: string
  status: string
  startedAt: string | null
  endedAt: string | null
  log: string | null
}
interface Ledger {
  updatedAt: string
  runs: Run[]
}
interface Manager {
  startRun(file: unknown, options: { mode: string }): Promise<{ id: string }>
  getRun(id: string): { status: string } | undefined
  stopRun(id: string): void
  sendTerminalInput(id: string, data: string): void
  disposeAndWait(): Promise<void>
}
type Plugins = Record<string, { aiTaskManager?: Manager; settings: Record<string, unknown> }>

/** A vault, a home and the AIs of one test; outlives every Obsidian opened on it. */
class Desk {
  readonly home: string
  readonly vault: string
  readonly bin: string
  readonly cli: string
  readonly bodies: Body[] = []

  constructor(readonly dir: string, plugin = REPO_ROOT, logNotes: string[] = []) {
    this.home = path.join(dir, "home")
    this.vault = path.join(dir, "vault")
    this.bin = path.join(dir, "bin")
    for (const made of [this.home, this.vault, this.bin]) fs.mkdirSync(made, { recursive: true })
    this.install(plugin)
    fs.writeFileSync(path.join(this.vault, ".obsidian", "community-plugins.json"), JSON.stringify([PLUGIN_ID]))
    fs.writeFileSync(path.join(this.vault, ".obsidian", "app.json"), JSON.stringify({ nativeMenus: false }))
    fs.mkdirSync(path.join(this.vault, TASK_FOLDER), { recursive: true })
    for (let i = 0; i < 4; i += 1) {
      fs.writeFileSync(
        path.join(this.vault, TASK_FOLDER, `SecretTask${i}.md`),
        `---\ntags:\n  - task\ntaskId: tc-e2e-${i}\nai_task: true\nai_task_host: claude\n---\n\n## Prompt\n\nsecret words\n`,
      )
    }
    const logs = path.join(this.vault, "TaskChute", "AI", "Logs", "2026-12")
    if (logNotes.length > 0) fs.mkdirSync(logs, { recursive: true })
    logNotes.forEach((name, i) =>
      fs.writeFileSync(path.join(logs, name), `---\nrun_id: "seeded-${i}"\nstatus: succeeded\n---\n\n${"line\n".repeat(200)}`))
    // Works until a file says otherwise; its name carries the run it belongs to.
    this.cli = writeNodeCli(this.bin, "claude", [
      `const fs = require("node:fs")`,
      `const run = process.env.TCO_RUN_ID`,
      `fs.writeFileSync(__dirname + "/pid-" + run, String(process.pid))`,
      `console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "s", model: "fake" }))`,
      `if (fs.existsSync(__dirname + "/talks")) setInterval(() => console.log(JSON.stringify({ type: "system", subtype: "status" })), 200)`,
      `setInterval(() => {`,
      `  if (!fs.existsSync(__dirname + "/finish-" + run)) return`,
      `  console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "done", session_id: "s" }))`,
      `  process.exit(0)`,
      `}, 20)`,
    ].join("\n"))
  }

  install(plugin: string): void {
    const target = path.join(this.vault, ".obsidian", "plugins", PLUGIN_ID)
    fs.mkdirSync(target, { recursive: true })
    for (const file of ["main.js", "manifest.json", "styles.css"]) fs.copyFileSync(path.join(plugin, file), path.join(target, file))
  }

  get files() {
    const mark = crypto.createHash("sha256").update(fs.realpathSync.native(this.vault).normalize("NFC"), "utf8").digest("hex").slice(0, 24)
    const folder = path.join(this.home, ".taskchute", "runtime")
    return { folder, ledger: path.join(folder, `${mark}.json`), lock: path.join(folder, `${mark}.lock`) }
  }

  read(): Ledger | null {
    try {
      return JSON.parse(fs.readFileSync(this.files.ledger, "utf8")) as Ledger
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") return null
      throw error
    }
  }

  run(id: string): Run | undefined {
    return this.read()?.runs.find((run) => run.runId === id)
  }

  pid(runId: string): number | null {
    const file = path.join(this.bin, `pid-${runId}`)
    return fs.existsSync(file) ? Number(fs.readFileSync(file, "utf8")) || null : null
  }

  finish(runId: string): void {
    fs.writeFileSync(path.join(this.bin, `finish-${runId}`), "")
  }

  async open(config = "config"): Promise<Body> {
    const body = new Body(this, config)
    this.bodies.push(body)
    await body.open()
    return body
  }

  isBrokerAlive(): boolean {
    const mark = crypto.createHash("sha256").update(`taskchute-plus:${this.vault}`).digest("hex").slice(0, 24)
    const file = path.join(os.tmpdir(), `taskchute-plus-ai-broker-${mark}.json`)
    return fs.existsSync(file) && isAlive((JSON.parse(fs.readFileSync(file, "utf8")) as { pid: number }).pid)
  }

  clear(): Promise<void> {
    for (const body of this.bodies) body.kill()
    if (!fs.existsSync(this.bin)) return Promise.resolve()
    for (const name of fs.readdirSync(this.bin).filter((file) => file.startsWith("pid-"))) {
      const pid = this.pid(name.slice(4))
      if (pid !== null && isAlive(pid)) process.kill(pid, "SIGKILL")
    }
    return Promise.resolve()
  }
}

/** What a crash left of a run, before anything is opened again. */
interface Left {
  /** Its status as the window itself read it from localStorage just before the crash. */
  inWindow: string | null
  /** Its status in a copy of the localStorage files on the disk; null when it is not there. */
  onDisk: string | null
  storeOnDisk: boolean
  brokerAlive: boolean
  aiAlive: boolean
}

interface Store {
  runs?: Array<{ record: { id: string; status: string } }>
}

const STORE_KEY = "taskchute-plus.ai-run-session-state.v1"

/** The session store as the disk has it, read from a copy: opening LevelDB changes its files. */
async function storeOnDisk(configDir: string, copy: string): Promise<Store | null> {
  const from = path.join(configDir, "Local Storage", "leveldb")
  if (!fs.existsSync(from)) return null
  fs.cpSync(from, copy, { recursive: true })
  const { ClassicLevel } = createRequire(path.join(process.env.LEVEL_DIR as string, "x.js"))("classic-level") as {
    ClassicLevel: new (location: string, options: object) => {
      open(): Promise<void>
      close(): Promise<void>
      iterator(): AsyncIterable<[Buffer, Buffer]>
    }
  }
  const db = new ClassicLevel(copy, { keyEncoding: "buffer", valueEncoding: "buffer", createIfMissing: false })
  await db.open()
  try {
    for await (const [key, value] of db.iterator()) {
      if (!key.toString("latin1").endsWith(STORE_KEY)) continue
      // Chromium: one byte for the encoding, then the text.
      return JSON.parse(value.subarray(1).toString(value[0] === 0 ? "utf16le" : "latin1")) as Store
    }
    return null
  } finally {
    await db.close()
  }
}

/** One Obsidian process. */
class Body {
  page!: Page
  private browser?: Browser
  private child?: ChildProcess
  readonly vaultId: string

  constructor(private readonly desk: Desk, private readonly config: string) {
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
    const port = await new Promise<number>((resolve, reject) => {
      const server = net.createServer()
      server.once("error", reject)
      server.listen(0, "127.0.0.1", () => {
        const { port: free } = server.address() as net.AddressInfo
        server.close(() => resolve(free))
      })
    })
    this.port = port
    this.child = spawn(
      process.env.TASKCHUTE_E2E_OBSIDIAN as string,
      ["--use-mock-keychain", "--no-sandbox", `--user-data-dir=${configDir}`, `--remote-debugging-port=${port}`],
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

  port = 0

  async attach(): Promise<void> {
    this.page = await until("the vault window", async () => {
      this.browser ??= await chromium.connectOverCDP(`http://127.0.0.1:${this.port}`).catch(() => undefined)
      for (const page of this.browser?.contexts().flatMap((context) => context.pages()) ?? []) {
        if (await page.evaluate(() => window.app?.workspace?.layoutReady === true).catch(() => false)) return page
      }
      return null
    }, 60_000)
  }

  async letGo(): Promise<void> {
    await this.browser?.close()
    this.browser = undefined
  }

  async loaded(): Promise<void> {
    await this.page.waitForFunction(
      (id) => window.app?.workspace?.layoutReady === true && !!window.app.plugins.plugins[id], PLUGIN_ID, { timeout: 60_000 })
  }

  enable = () => enableAiTasks(this.page, this.desk.cli, "headless")

  /** A big vault is still being indexed when its layout is ready. */
  async knowsTask(task: number): Promise<void> {
    await this.page.waitForFunction((file) => {
      const { metadataCache } = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: { ai_task?: unknown } } | null } }
      return metadataCache.getCache(file)?.frontmatter?.ai_task === true
    }, `${TASK_FOLDER}/SecretTask${task}.md`, { timeout: 60_000 })
  }

  async start(mode: "headless" | "terminal", task: number): Promise<string> {
    await this.knowsTask(task)
    const id = await this.page.evaluate(
      async ([plugin, file, runMode]) => {
        const { aiTaskManager } = (window.app.plugins.plugins as Plugins)[plugin]
        const vault = window.app.vault as unknown as { getAbstractFileByPath(path: string): unknown }
        return (await aiTaskManager!.startRun(vault.getAbstractFileByPath(file), { mode: runMode })).id
      },
      [PLUGIN_ID, `${TASK_FOLDER}/SecretTask${task}.md`, mode] as const,
    )
    await until(`the ${mode} AI runs`, () => this.desk.pid(id))
    return id
  }

  /** The login shell a terminal run lives in outlasts its CLI. */
  async finishTerminal(runId: string): Promise<void> {
    const pid = this.desk.pid(runId)!
    this.desk.finish(runId)
    await until("the CLI is gone", () => !isAlive(pid))
    await this.page.evaluate(
      ([plugin, id]) => (window.app.plugins.plugins as Plugins)[plugin].aiTaskManager!.sendTerminalInput(id, "exit\r"), [PLUGIN_ID, runId] as const)
  }

  status = (runId: string) =>
    this.page.evaluate(([plugin, id]) => (window.app.plugins.plugins as Plugins)[plugin].aiTaskManager?.getRun(id)?.status, [PLUGIN_ID, runId] as const)

  stored = (runId: string) =>
    this.page.evaluate(([id, key]) => {
      const app = window.app as unknown as { loadLocalStorage(key: string): unknown }
      const state = app.loadLocalStorage(key) as { runs?: Array<{ record: { id: string; status: string } }> } | null
      return { isThere: state !== null, runs: state?.runs?.length ?? 0, status: state?.runs?.find(({ record }) => record.id === id)?.record.status ?? null }
    }, [runId, STORE_KEY] as const)

  hasTab = async (runId: string) => {
    await openTaskChute(this.page)
    await sleep(1_500)
    return (await this.page.locator(`.ai-run-pane__tab[data-run-id="${runId}"]`).count()) > 0
  }

  rendererPid = () => this.page.evaluate(() => (window as unknown as { process: { pid: number } }).process.pid)

  switchOff = () =>
    this.page.evaluate(async (plugin) => {
      const { aiTaskManager } = (window.app.plugins.plugins as Plugins)[plugin]
      const began = performance.now()
      await aiTaskManager?.disposeAndWait()
      return performance.now() - began
    }, PLUGIN_ID)

  private crashes = 0

  /** Kills Obsidian and says what is left of these runs. */
  async crash(...runIds: string[]): Promise<Left[]> {
    const inWindow = await Promise.all(runIds.map(async (id) => (await this.stored(id)).status))
    this.kill()
    await sleep(500)
    this.crashes += 1
    const copy = path.join(this.desk.dir, `level-${Date.now()}-${this.crashes}`)
    const state = await storeOnDisk(path.join(this.desk.dir, this.config), copy)
    return runIds.map((id, i) => ({
      inWindow: inWindow[i],
      onDisk: state?.runs?.find(({ record }) => record.id === id)?.record.status ?? null,
      storeOnDisk: state !== null,
      brokerAlive: this.desk.isBrokerAlive(),
      aiAlive: isAlive(this.desk.pid(id)!),
    }))
  }

  /** As the user closes it, not a crash. */
  async close(): Promise<void> {
    const child = this.child!
    const gone = new Promise((resolve) => child.once("exit", resolve))
    // Obsidian asks for a moment to save; Playwright's own answer throws when that is over.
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

/** Reads the ledger all the time, as another program might, and counts what must never be seen. */
class Watcher {
  readonly counts = { reads: 0, broken: 0, emptied: 0, endedWhileAlive: 0, back: 0, stoppedSaving: 0, leaked: 0 }
  readonly said = new Map<string, string[]>()
  readonly updates: Array<{ seen: number; updatedAt: string }> = []
  readonly aliveAtEnd: Array<{ runId: string; mode: string; status: string }> = []
  private known = 0
  private readonly timer: NodeJS.Timeout

  constructor(private readonly desk: Desk) {
    this.timer = setInterval(() => this.look(), 3)
  }

  private look(): void {
    let text: string
    try {
      text = fs.readFileSync(this.desk.files.ledger, "utf8")
    } catch {
      return
    }
    this.counts.reads += 1
    let ledger: Ledger
    try {
      ledger = JSON.parse(text) as Ledger
    } catch {
      this.counts.broken += 1
      return
    }
    if (ledger.runs.length < this.known) this.counts.emptied += 1
    this.known = ledger.runs.length
    if (/SecretTask|secret words/.test(text) || text.includes(this.desk.vault)) this.counts.leaked += 1
    if (this.updates.at(-1)?.updatedAt !== ledger.updatedAt) this.updates.push({ seen: Date.now(), updatedAt: ledger.updatedAt })
    for (const run of ledger.runs) {
      const value = `${run.status}/${run.log}`
      const before = this.said.get(run.runId) ?? []
      if (before.at(-1) === value) continue
      if (before.length > 0 && !before.at(-1)!.endsWith("/null") && run.endedAt === null) this.counts.back += 1
      if (value === "stopped/saving") this.counts.stoppedSaving += 1
      if (run.endedAt !== null && (before.at(-1) ?? "/null").endsWith("/null")) {
        const pid = this.desk.pid(run.runId)
        if (pid !== null && isAlive(pid)) {
          this.counts.endedWhileAlive += 1
          this.aliveAtEnd.push({ runId: run.runId, mode: run.mode, status: value })
        }
      }
      this.said.set(run.runId, [...before, value])
    }
  }

  stop(): void {
    clearInterval(this.timer)
  }
}

const NEVER = { broken: 0, emptied: 0, back: 0, leaked: 0 }
let desk: Desk
test.afterEach(() => desk?.clear())

interface Crashed {
  mode: "terminal" | "headless"
  left: Left
  /** undefined without a ledger (the plugin this is built on). */
  said: string | undefined
  reattached: string | null
  aliveAfter: boolean
}

/** By what there was before the next start, never by how it came out. */
function byWhatWasLeft(all: Crashed[]) {
  const isWhole = ({ left }: Crashed) => left.onDisk !== null && left.brokerAlive && left.aiAlive
  const count = (of: Crashed[]) => ({
    rounds: of.length,
    inWindow: of.filter(({ left }) => left.inWindow !== null).length,
    onDisk: of.filter(({ left }) => left.onDisk !== null).length,
    saidRunning: of.filter(({ said }) => said === "running").length,
    saidInterrupted: of.filter(({ said }) => said === "interrupted").length,
    reattached: of.filter(({ reattached }) => reattached === "running").length,
    aiAliveBeforeNextStart: of.filter(({ left }) => left.aiAlive).length,
    aiAliveAfter: of.filter(({ aliveAfter }) => aliveAfter).length,
  })
  const terminals = all.filter(({ mode }) => mode === "terminal")
  return {
    whole: count(terminals.filter(isWhole)),
    notStored: count(terminals.filter(({ left }) => left.onDisk === null)),
    storedButGone: count(terminals.filter((one) => one.left.onDisk !== null && !isWhole(one))),
    conversations: count(all.filter(({ mode }) => mode === "headless")),
  }
}

function judge({ whole, notStored, conversations }: ReturnType<typeof byWhatWasLeft>): void {
  expect(whole.rounds).toBeGreaterThan(0)
  expect(whole.rounds - whole.saidRunning).toBe(0)
  expect(whole.reattached).toBe(whole.rounds)
  expect(notStored.saidInterrupted).toBe(notStored.rounds)
  expect(conversations.saidInterrupted).toBe(conversations.rounds)
}

test("crash", async () => {

  const info = test.info()
  test.setTimeout(ROUNDS * 120_000)
  desk = new Desk(info.outputPath("desk"))
  const watcher = new Watcher(desk)
  const all: Crashed[] = []
  const wrongEnd: unknown[] = []
  for (let round = 0; round < ROUNDS; round += 1) {
    let body = await desk.open()
    await body.enable()
    const conversation = await body.start("headless", 0)
    const terminal = await body.start("terminal", 1)
    await until("both are in the ledger", () => desk.run(terminal)?.status === "running" && desk.run(conversation)?.status === "running")
    await sleep(10_000)
    const lastAlive = desk.read()!.updatedAt
    const left = await body.crash(conversation, terminal)
    // Killed again somewhere in the restore.
    body = await desk.open()
    void body.enable().catch(() => undefined)
    await sleep(round * 15)
    body.kill()
    body = await desk.open()
    await body.enable()
    await until("the conversation is settled", () => desk.run(conversation)?.endedAt)
    await sleep(1_500)
    for (const [i, id] of [conversation, terminal].entries()) {
      const one: Crashed = {
        mode: i === 0 ? "headless" : "terminal",
        left: left[i],
        said: desk.run(id)?.status,
        reattached: (await body.status(id)) ?? null,
        aliveAfter: isAlive(desk.pid(id)!),
      }
      all.push(one)
      report("crash", { round, ...one, ledger: desk.run(id) })
    }
    const { endedAt, log } = desk.run(conversation)!
    if (endedAt! < lastAlive || log !== "none") wrongEnd.push(desk.run(conversation))
    if (desk.run(terminal)!.status === "running") {
      await body.finishTerminal(terminal)
      await until("the terminal ends", () => desk.run(terminal)?.log === "saved")
    }
    for (const run of [conversation, terminal]) desk.finish(run)
    body.kill()
  }
  watcher.stop()
  const sorted = byWhatWasLeft(all)
  report("crash-summary", { rounds: ROUNDS, ...sorted, wrongEnd: wrongEnd.length, counts: watcher.counts, aliveAtEnd: watcher.aliveAtEnd })
  judge(sorted)
  // Any terminal said to have ended while its AI lived is one the store had not kept.
  expect(watcher.aliveAtEnd.filter(({ mode }) => mode === "terminal")).toHaveLength(sorted.notStored.aiAliveAfter)
  expect(wrongEnd).toEqual([])
  expect(watcher.counts).toMatchObject(NEVER)
  expect(watcher.counts.reads).toBeGreaterThan(10_000)
})

// How soon after its start a crash loses a terminal.
async function crashSoon(scene: string, plugin: string, waits: number[], info: { outputPath(name: string): string }) {
  desk = new Desk(info.outputPath("desk"), plugin)
  const all: Array<Crashed & { seconds: number; hasTab: boolean; aliveAfterAMinute: boolean | null }> = []
  for (const [round, seconds] of waits.entries()) {
    let body = await desk.open()
    await body.enable()
    const id = await body.start("terminal", round % 4)
    await until("it runs", async () => (await body.status(id)) === "running")
    await sleep(seconds * 1_000)
    const [left] = await body.crash(id)
    body = await desk.open()
    await body.enable()
    await sleep(2_000)
    const reattached = (await body.status(id)) ?? null
    const hasTab = await body.hasTab(id)
    const aliveAfter = isAlive(desk.pid(id)!)
    let aliveAfterAMinute: boolean | null = null
    if (left.onDisk === null) {
      await sleep(60_000)
      aliveAfterAMinute = isAlive(desk.pid(id)!)
    }
    all.push({ mode: "terminal", seconds, left, said: desk.run(id)?.status, reattached, hasTab, aliveAfter, aliveAfterAMinute })
    report(scene, { round, ...all.at(-1) })
    if (reattached === "running") await body.finishTerminal(id)
    desk.finish(id)
    await sleep(500)
    body.kill()
  }
  const sorted = byWhatWasLeft(all)
  const early = all.filter(({ seconds }) => seconds <= 4)
  report(`${scene}-summary`, {
    ...sorted,
    upTo4s: {
      rounds: early.length,
      readInWindowButNotOnDisk: early.filter(({ left }) => left.inWindow !== null && left.onDisk === null).length,
      noTab: early.filter(({ hasTab }) => !hasTab).length,
      aiAliveAfterAMinute: early.filter(({ aliveAfterAMinute }) => aliveAfterAMinute).length,
    },
  })
  // Whether the reading of the disk is to be trusted.
  expect(all.filter(({ seconds, left }) => seconds > 5 && left.onDisk === null)).toEqual([])
  return sorted
}

test("soon", async () => {

  const info = test.info()
  test.setTimeout(5_400_000)
  judge(await crashSoon("soon", REPO_ROOT, Array.from({ length: 24 }, (_, i) => Math.floor(i / 2)), info))
})

test("soonbase", async () => {

  const info = test.info()
  test.setTimeout(5_400_000)
  expect(BASE_PLUGIN).not.toBe("")
  await crashSoon("soonbase", BASE_PLUGIN, [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 10, 10, 10, 10, 10], info)
})

// Whether the AI of a conversation outlives a crash, by whether it goes on writing.
test("talks", async () => {
  const info = test.info()
  test.setTimeout(3_600_000)
  desk = new Desk(info.outputPath("desk"))
  for (let round = 0; round < 10; round += 1) {
    const talks = round % 2 === 0
    if (talks) fs.writeFileSync(path.join(desk.bin, "talks"), "")
    else fs.rmSync(path.join(desk.bin, "talks"), { force: true })
    let body = await desk.open()
    await body.enable()
    const id = await body.start("headless", round % 4)
    await until("it is in the ledger", () => desk.run(id)?.status === "running")
    await sleep(10_000)
    const pid = desk.pid(id)!
    const aliveBefore = isAlive(pid)
    body.kill()
    const killed = Date.now()
    while (isAlive(pid) && Date.now() - killed < 60_000) await sleep(10)
    const goneAfterMs = isAlive(pid) ? null : Date.now() - killed
    body = await desk.open()
    await body.enable()
    await until("it is settled", () => desk.run(id)?.endedAt)
    report("talks", { round, talks, aliveBefore, goneAfterMs, ledger: desk.run(id) })
    desk.finish(id)
    await sleep(200)
    body.kill()
  }
})

test("ends", async () => {

  const info = test.info()
  test.setTimeout(ROUNDS * 60_000)
  desk = new Desk(info.outputPath("desk"))
  const watcher = new Watcher(desk)
  const body = await desk.open()
  await body.enable()
  await body.page.evaluate(() => {
    const vault = window.app.vault as unknown as { create(path: string, data: string): Promise<unknown> }
    const create = vault.create.bind(vault)
    vault.create = (file, data) =>
      (window as unknown as { failLogs?: boolean }).failLogs && file.includes("AI/Logs") ? Promise.reject(new Error("no space")) : create(file, data)
  })
  const wrong: unknown[] = []
  for (let round = 0; round < ROUNDS; round += 1) {
    for (const [how, expected] of [["finishes", "succeeded/saved"], ["stopped", "stopped/saved"], ["unsaved", "succeeded/failed"]] as const) {
      const mode = round % 2 === 0 ? "headless" : "terminal"
      await body.page.evaluate((fail) => Object.assign(window, { failLogs: fail }), how === "unsaved")
      const id = await body.start(mode, round % 4)
      await until("it runs", () => desk.run(id)?.status === "running")
      if (how === "stopped") await body.page.evaluate(([plugin, run]) => (window.app.plugins.plugins as Plugins)[plugin].aiTaskManager!.stopRun(run), [PLUGIN_ID, id] as const)
      else if (mode === "terminal") await body.finishTerminal(id)
      else desk.finish(id)
      await until("its log is settled", () => desk.run(id)?.log && desk.run(id)?.log !== "saving")
      const said = watcher.said.get(id)
      const { status, log, endedAt } = desk.run(id)!
      report("ends", { round, mode, how, said, endedAt })
      if (`${status}/${log}` !== expected || endedAt === null) wrong.push({ mode, how, said })
    }
  }
  // Nothing is running: the file is left alone.
  const { mtimeMs } = fs.statSync(desk.files.ledger)
  await sleep(65_000)
  const idleWrites = fs.statSync(desk.files.ledger).mtimeMs === mtimeMs ? 0 : 1
  watcher.stop()
  report("ends-summary", { rounds: ROUNDS * 3, wrong: wrong.length, idleWrites, counts: watcher.counts })
  expect(wrong).toEqual([])
  expect(idleWrites).toBe(0)
  expect(watcher.counts).toMatchObject({ ...NEVER, endedWhileAlive: 0 })
})

test("unwritable", async () => {

  const info = test.info()
  test.setTimeout(ROUNDS * 90_000)
  desk = new Desk(info.outputPath("desk"))
  const body = await desk.open()
  await body.enable()
  const wrong: unknown[] = []
  const took: number[] = []
  for (let round = 0; round < ROUNDS; round += 1) {
    await until("the ledger is open", () => fs.existsSync(desk.files.lock))
    fs.chmodSync(desk.files.folder, 0o500)
    const id = await body.start("headless", round % 4)
    const told = await until("the user is told", async () =>
      (await body.page.locator(".notice").allTextContents()).filter((text) => text.includes("could not be written")).length)
    const missing = desk.run(id) === undefined
    fs.chmodSync(desk.files.folder, 0o700)
    const began = Date.now()
    await until("it is written after all", () => desk.run(id)?.status === "running")
    took.push(Date.now() - began)
    desk.finish(id)
    await until("the log is saved", () => desk.run(id)?.log === "saved")
    report("unwritable", { round, told, missing, caughtUpMs: took.at(-1) })
    if (told !== 1 || !missing) wrong.push({ round, told, missing })
    await body.page.reload()
    await body.loaded()
    await body.enable()
  }
  report("unwritable-summary", { rounds: ROUNDS, wrong: wrong.length, caughtUpMs: summary(took) })
  expect(wrong).toEqual([])
  expect(Math.max(...took)).toBeLessThan(31_000)
})

test("late", async () => {

  const info = test.info()
  test.setTimeout(ROUNDS * 60_000)
  desk = new Desk(info.outputPath("desk"), REPO_ROOT, noteNames(1, 1))
  const body = await desk.open()
  await body.enable()
  const watcher = new Watcher(desk)
  const wrong: unknown[] = []
  const took: number[] = []
  for (let round = 0; round < ROUNDS; round += 1) {
    const before = await body.start("headless", 0)
    await until("it is in the ledger", () => desk.run(before)?.status === "running")
    await body.page.reload()
    await body.loaded()
    await body.page.evaluate(() => {
      const vault = window.app.vault as unknown as { read(file: { path: string }): Promise<string> }
      const read = vault.read.bind(vault)
      let slowed = false
      vault.read = async (file) => {
        // The first note only: there is one more of them every round.
        const isFirst = !slowed && file.path.includes("AI/Logs")
        slowed ||= isFirst
        if (isFirst) await new Promise((resolve) => window.setTimeout(resolve, 6_000))
        return read(file)
      }
    })
    await body.enable()
    const began = Date.now()
    const id = await body.start("headless", 1)
    took.push(Date.now() - began)
    const early = desk.run(id) === undefined
    const told = (await body.page.locator(".notice").allTextContents()).filter((text) => text.includes("was not ready yet")).length
    await until("the ledger is open", () => desk.run(id))
    await sleep(500)
    const result = { round, startMs: took.at(-1), early, told, before: desk.run(before), id: watcher.said.get(id) }
    report("late", result)
    if (!early || told !== 1 || result.before?.status !== "interrupted" || result.id?.join() !== "running/null") wrong.push(result)
    desk.finish(id)
    await until("its log is settled", () => desk.run(id)?.log === "saved")
  }
  watcher.stop()
  report("late-summary", { rounds: ROUNDS, wrong: wrong.length, startMs: summary(took), counts: watcher.counts })
  expect(wrong).toEqual([])
  expect(watcher.counts).toMatchObject({ ...NEVER, endedWhileAlive: 0 })
})

test("saving", async () => {

  const info = test.info()
  test.setTimeout(ROUNDS * 60_000)
  desk = new Desk(info.outputPath("desk"))
  const watcher = new Watcher(desk)
  const wrong: unknown[] = []
  for (let round = 0; round < ROUNDS; round += 1) {
    const isWritten = round % 2 === 1
    let body = await desk.open()
    await body.enable()
    await body.page.evaluate((written) => {
      const vault = window.app.vault as unknown as { create(path: string, data: string): Promise<unknown> }
      const create = vault.create.bind(vault)
      vault.create = async (file, data) => {
        if (!file.includes("AI/Logs")) return create(file, data)
        if (written) await create(file, data)
        return new Promise(() => undefined)
      }
    }, isWritten)
    const id = await body.start("headless", round % 4)
    desk.finish(id)
    const before = await until("the log is being saved", () => (desk.run(id)?.log === "saving" ? desk.run(id) : null))
    await sleep(700)
    body.kill()
    body = await desk.open()
    await body.enable()
    await until("the log is settled", () => desk.run(id)?.log !== "saving")
    const after = desk.run(id)!
    report("saving", { round, isWritten, before, after })
    if (after.log !== (isWritten ? "saved" : "failed") || after.status !== before.status || after.endedAt !== before.endedAt) wrong.push(after)
    body.kill()
  }
  watcher.stop()
  report("saving-summary", { rounds: ROUNDS, wrong: wrong.length, counts: watcher.counts })
  expect(wrong).toEqual([])
  expect(watcher.counts).toMatchObject(NEVER)
})

test("reload", async () => {

  const info = test.info()
  test.setTimeout(ROUNDS * 60_000)
  desk = new Desk(info.outputPath("desk"))
  const watcher = new Watcher(desk)
  const body = await desk.open()
  await body.enable()
  const wrong: unknown[] = []
  const took: number[] = []
  let pidKept = 0
  for (let round = 0; round < ROUNDS; round += 1) {
    const conversation = await body.start("headless", 0)
    const terminal = await body.start("terminal", 1)
    await until("both are in the ledger", () => desk.run(terminal)?.status === "running" && desk.run(conversation)?.status === "running")
    const pid = await body.rendererPid()
    await body.page.reload()
    await body.loaded()
    pidKept += (await body.rendererPid()) === pid ? 1 : 0
    const began = Date.now()
    await body.enable()
    await until("the conversation is settled", () => desk.run(conversation)?.endedAt)
    took.push(Date.now() - began)
    await sleep(500)
    const [c, t] = [desk.run(conversation)!, desk.run(terminal)!]
    report("reload", { round, conversation: watcher.said.get(conversation), terminal: t, managerSays: await body.status(terminal) })
    if (t.status !== "running" || c.log === "saving") wrong.push({ c, t })
    await body.finishTerminal(terminal)
    await until("the terminal ends", () => desk.run(terminal)?.log === "saved")
    if (desk.run(terminal)!.status !== "succeeded") wrong.push(desk.run(terminal))
  }
  watcher.stop()
  report("reload-summary", { rounds: ROUNDS, wrong: wrong.length, pidKept, settledAfterMs: summary(took), counts: watcher.counts })
  expect(wrong).toEqual([])
  expect(watcher.counts).toMatchObject({ ...NEVER, endedWhileAlive: 0, stoppedSaving: 0 })
})

test("two", async () => {

  const info = test.info()
  test.setTimeout(ROUNDS * 150_000)
  const wrong: unknown[] = []
  const took: number[] = []
  const firstWait: number[] = []
  for (let round = 0; round < ROUNDS; round += 1) {
    desk = new Desk(info.outputPath(`desk-${round}`))
    const watcher = new Watcher(desk)
    const first = await desk.open("config-1")
    await first.enable()
    const a = await first.start("headless", 0)
    const second = await desk.open("config-2")
    await second.enable()
    const began = Date.now()
    const b = await second.start("headless", 1)
    firstWait.push(Date.now() - began)
    const notice = await second.page.locator(".notice").allTextContents()
    await sleep(1_000)
    const whileBoth = desk.read()!.runs.map((run) => run.runId)
    const writer = JSON.parse(fs.readFileSync(desk.files.lock, "utf8").trim()) as { pid: number }
    const isFirst = writer.pid === (await first.rendererPid())
    // One that is closing, seen from the one that stays.
    first.kill()
    const gone = Date.now()
    await until("the second one writes", () => desk.run(b))
    took.push(Date.now() - gone)
    const after = desk.read()!.runs
    const result = { round, whileBoth: whileBoth.length, isFirst, notice, after, counts: watcher.counts }
    report("two", result)
    const said = after.map((run) => `${run.runId === a ? "a" : "b"} ${run.status}`).join()
    if (!isFirst || whileBoth.join() !== a || said !== "a interrupted,b running") wrong.push(result)
    if (watcher.counts.broken + watcher.counts.emptied + watcher.counts.back > 0) wrong.push(result)
    watcher.stop()
    await desk.clear()
  }
  report("two-summary", { rounds: ROUNDS, wrong: wrong.length, takenOverAfterMs: summary(took), startInSecondMs: summary(firstWait) })
  expect(wrong).toEqual([])
  expect(Math.max(...took)).toBeLessThan(33_000)
})

test("off", async () => {

  const info = test.info()
  test.setTimeout(ROUNDS * 90_000)
  desk = new Desk(info.outputPath("desk"))
  const watcher = new Watcher(desk)
  const body = await desk.open()
  const wrong: unknown[] = []
  for (let round = 0; round < ROUNDS; round += 1) {
    await body.enable()
    const conversation = await body.start("headless", 0)
    const terminal = await body.start("terminal", 1)
    await until("both are in the ledger", () => desk.run(terminal)?.status === "running")
    const ms = await body.page.evaluate(async (id) => {
      // The setting, as the settings tab changes it.
      const plugin = (window.app.plugins.plugins as Plugins)[id] as unknown as {
        aiTaskManager: Manager
        licenseManager: { isActive: () => boolean; state: unknown; listeners: Set<(state: unknown) => void> }
      }
      const manager = plugin.aiTaskManager
      const began = performance.now()
      plugin.licenseManager.isActive = () => false
      plugin.licenseManager.state = { status: "inactive" }
      for (const listener of plugin.licenseManager.listeners) listener({ status: "inactive" })
      await manager.disposeAndWait().catch(() => undefined)
      return performance.now() - began
    }, PLUGIN_ID)
    await sleep(700)
    const result = { round, ms, conversation: desk.run(conversation), terminal: desk.run(terminal), locked: fs.existsSync(desk.files.lock) }
    report("off", result)
    for (const run of [result.conversation, result.terminal]) if (run?.status !== "interrupted" || run.log !== "none") wrong.push(result)
    if (result.locked) wrong.push(result)
  }
  watcher.stop()
  report("off-summary", { rounds: ROUNDS, wrong: wrong.length, counts: watcher.counts })
  expect(wrong).toEqual([])
  expect(watcher.counts).toMatchObject({ ...NEVER, endedWhileAlive: 0 })
})

test("update", async () => {

  const info = test.info()
  test.setTimeout(600_000)
  desk = new Desk(info.outputPath("desk"), process.env.OLD_PLUGIN)
  let body = await desk.open()
  await body.enable()
  const id = await body.start("headless", 0)
  desk.install(REPO_ROOT)
  await body.page.evaluate(async (plugin) => {
    const plugins = window.app.plugins as unknown as { disablePlugin(id: string): Promise<void>; enablePlugin(id: string): Promise<void> }
    await plugins.disablePlugin(plugin)
    await plugins.enablePlugin(plugin)
  }, PLUGIN_ID)
  await body.loaded()
  await body.enable()
  const stillThere = await body.status(id)
  desk.finish(id)
  await sleep(35_000)
  const afterUpdate = fs.existsSync(desk.files.folder)
  body.kill()
  body = await desk.open()
  await body.enable()
  await until("the ledger is made", () => desk.read())
  report("update-summary", { adopted: stillThere, ledgerBesideTheOldManager: afterUpdate, afterRestart: desk.read() })
  expect(stillThere).toBe("running")
  expect(afterUpdate).toBe(false)
})

test("hidden", async () => {

  const info = test.info()
  const minutes = Number(process.env.MINUTES ?? 15)
  test.setTimeout((minutes + 5) * 60_000)
  desk = new Desk(info.outputPath("desk"))
  const body = await desk.open()
  await body.enable()
  await body.start("terminal", 0)
  await body.page.evaluate(() => {
    // Asked in the window: attaching to it again makes it visible.
    const w = window as unknown as { seen: string[]; require(id: "timers"): { setInterval(callback: () => void, ms: number): unknown } }
    w.seen = []
    w.require("timers").setInterval(() => w.seen.push(document.visibilityState), 10_000)
    window.setTimeout(() => (window as unknown as { electronWindow: { hide(): void } }).electronWindow.hide(), 3_000)
  })
  await body.letGo()
  const watcher = new Watcher(desk)
  await sleep(minutes * 60_000)
  watcher.stop()
  await body.attach()
  const seen = await body.page.evaluate(() => (window as unknown as { seen: string[] }).seen)
  const visibleFor = seen.filter((state) => state !== "hidden").length
  const gaps = watcher.updates.slice(2).map((one, i) => Date.parse(one.updatedAt) - Date.parse(watcher.updates[i + 1].updatedAt))
  report("hidden-summary", { minutes, looked: seen.length, visibleFor, gapMs: summary(gaps), counts: watcher.counts })
  expect(seen.length).toBeGreaterThan(minutes * 5)
  expect(visibleFor).toBe(0)
  expect(gaps.length).toBeGreaterThan(minutes)
  expect(Math.max(...gaps)).toBeLessThan(60_000)
})

const two = (n: number) => String(n).padStart(2, "0")
/** Names of log notes: all started today (every one is opened), or over the last 30 days. */
const noteNames = (count: number, days: number) =>
  Array.from({ length: count }, (_, i) => {
    const d = new Date(Date.now() - (days * 86_400_000 * i) / count)
    return `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}-seeded-${i}.md`
  })

for (const [count, days] of [[0, 1], [2_000, 30], [2_000, 1], [10_000, 30], [10_000, 1]]) {
  test(`logs ${count} over ${days}`, async () => {
    const info = test.info()
    test.setTimeout(1_200_000)
    desk = new Desk(info.outputPath("desk"), REPO_ROOT, noteNames(count, days))
    const body = await desk.open()
    await body.enable()
    const took: number[] = []
    for (let round = 0; round < ROUNDS; round += 1) {
      const id = await body.start("headless", round % 4)
      await until("it is in the ledger", () => desk.run(id)?.status === "running")
      // Without its own note every candidate is read, the longest search there is.
      const text = fs.readFileSync(desk.files.ledger, "utf8")
      await body.page.reload()
      await body.loaded()
      fs.writeFileSync(desk.files.ledger, text.replace(id, `lost-${round}`))
      const began = Date.now()
      await body.enable()
      await until("it is settled", () => desk.run(`lost-${round}`)?.endedAt)
      took.push(Date.now() - began)
    }
    report("logs-summary", { notes: count, days, openMs: summary(took) })
  })
}

interface LongTask {
  start: number
  duration: number
}
type Watched = { tasks: LongTask[]; since: number; hadApp: boolean }

/** Long tasks of the window, watched from before the plugin is loaded. */
const watchLongTasks = () => {
  const w = window as unknown as { watched: Watched; app?: unknown }
  w.watched = { tasks: [], since: performance.now(), hadApp: w.app !== undefined }
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) w.watched.tasks.push({ start: entry.startTime, duration: entry.duration })
  }).observe({ type: "longtask", buffered: true })
}

/** Holds the window for 80 ms on purpose; says when, and whether the watch counted it. */
async function holdOnPurpose(page: Page): Promise<{ from: number; to: number; counted: boolean }> {
  return page.evaluate(
    () =>
      new Promise((resolve) => {
        window.setTimeout(() => {
          const from = performance.now()
          while (performance.now() - from < 80);
          const to = performance.now()
          window.setTimeout(() => {
            const { tasks } = (window as unknown as { watched: Watched }).watched
            resolve({ from, to, counted: tasks.some(({ start, duration }) => start <= from + 1 && start + duration >= to - 1 && duration >= 79) })
          }, 300)
        }, 0)
      }),
  )
}

test("compare", async () => {

  const info = test.info()
  test.setTimeout(6_000_000)
  const now = (page: Page) => page.evaluate(() => performance.now())
  const results: Record<string, Record<"base" | "new", number[]>> = {}
  const discarded = { base: 0, new: 0 }
  const scenes = [
    { name: "0 notes", notes: 0, days: 30, isLeft: false },
    { name: "2000 notes", notes: 2_000, days: 30, isLeft: false },
    // The most the ledger has to do on opening: every note is read for a run left unsettled.
    { name: "2000 notes of today, a run left", notes: 2_000, days: 1, isLeft: true },
  ]
  for (const [index, scene] of scenes.entries()) {
    for (let round = 0; round < ROUNDS * 2; round += 1) {
      // base, new, new, base, ... so that a slow spell of the machine hits both.
      const version = round % 4 === 1 || round % 4 === 2 ? "new" : "base"
      desk = new Desk(info.outputPath(`desk-${index}-${round}`), version === "new" ? REPO_ROOT : BASE_PLUGIN, noteNames(scene.notes, scene.days))
      const body = await desk.open()
      const { page } = body
      if (scene.isLeft) {
        const at = new Date().toISOString()
        fs.mkdirSync(desk.files.folder, { recursive: true })
        const left = { runId: "left", taskId: null, mode: "terminal", status: "running", startedAt: at, endedAt: null, log: null }
        fs.writeFileSync(desk.files.ledger, JSON.stringify({ schemaVersion: 1, updatedAt: at, runs: [left] }))
      }
      await page.addInitScript(watchLongTasks)
      const began = performance.now()
      await page.reload()
      await body.loaded()
      const loadMs = performance.now() - began
      await body.knowsTask(0)
      const marks = [0, await now(page)]
      const before = await holdOnPurpose(page)

      marks.push(await now(page))
      const enabled = performance.now()
      await body.enable()
      const enableMs = performance.now() - enabled
      await sleep(2_500)

      marks.push(await now(page))
      const started = Date.now()
      const id = await body.start("headless", 0)
      const startMs = fs.statSync(path.join(desk.bin, `pid-${id}`)).mtimeMs - started
      await sleep(1_000)

      marks.push(await now(page))
      const offMs = await body.switchOff()
      marks.push(await now(page))
      const after = await holdOnPurpose(page)

      const { tasks, since, hadApp } = await page.evaluate(() => (window as unknown as { watched: Watched }).watched)
      const longest = (from: number, to: number) =>
        Math.max(0, ...tasks.filter(({ start, duration }) => start < to && start + duration > from).map(({ duration }) => duration))
      const isWatched = before.counted && after.counted && !hadApp
      const said = scene.isLeft && version === "new" ? desk.run("left")?.status : undefined
      const measured = {
        loadMs,
        enableMs,
        startMs,
        offMs,
        longestLoad: longest(marks[0], marks[1]),
        longestEnable: longest(marks[2], marks[3]),
        longestStart: longest(marks[3], marks[4]),
        longestOff: longest(marks[4], marks[5]),
      }
      report("compare", { scene: scene.name, round, version, isWatched, before, after, since, hadApp, said, marks, tasks, ...measured })
      if (scene.isLeft && version === "new") expect(said).toBe("interrupted")
      if (isWatched) {
        for (const [name, value] of Object.entries(measured)) {
          ;(results[`${scene.name}: ${name}`] ??= { base: [], new: [] })[version].push(value)
        }
      } else discarded[version] += 1
      body.kill()
      await desk.clear()
      fs.rmSync(desk.dir, { recursive: true, force: true })
    }
  }
  report("compare-summary", { discarded })
  for (const [name, { base, new: ours }] of Object.entries(results)) {
    report("compare-summary", {
      name,
      base: summary(base),
      new: summary(ours),
      medianDiff: summary(ours).median - summary(base).median,
      maxDiff: summary(ours).max! - summary(base).max!,
    })
  }
  for (const { base, new: ours } of Object.values(results)) {
    expect(base.length).toBeGreaterThanOrEqual(ROUNDS * 0.9)
    expect(ours.length).toBeGreaterThanOrEqual(ROUNDS * 0.9)
  }
})

// The terminal AI of the first Obsidian, which goes away for a moment while a second one has the vault open.
for (const scene of ["tworeload", "tworeopen"]) {
  test(scene, async () => {
    const info = test.info()
    test.setTimeout(ROUNDS * 240_000)
    const wrong: unknown[] = []
    const back: number[] = []
    let takenOver = 0
    for (let round = 0; round < ROUNDS; round += 1) {
      desk = new Desk(info.outputPath(`desk-${round}`))
      const watcher = new Watcher(desk)
      const first = await desk.open("config-1")
      await first.enable()
      const ai = await first.start("terminal", 0)
      await until("it is in the ledger", () => desk.run(ai)?.status === "running")
      await sleep(1_500)
      const second = await desk.open("config-2")
      await second.enable()
      const looksFrom = Date.now()
      const secondPid = await second.rendererPid()
      const holder = () => {
        const claims = fs.existsSync(desk.files.lock) ? fs.readFileSync(desk.files.lock, "utf8").trim().split("\n") : []
        return claims.length > 0 ? (JSON.parse(claims.at(-1)!) as { pid: number }).pid : null
      }
      // The second one looks every 30 s: at another moment of the absence every round,
      // and a reload is short enough to miss it, so it starts just before a look.
      const wait = scene === "tworeload" ? 29_700 + (round / ROUNDS) * 250 : (round / ROUNDS) * 30_000
      await sleep(Math.max(0, looksFrom + wait - Date.now()))
      if (scene === "tworeload") {
        await first.page.reload()
        await first.loaded()
      } else {
        await first.close()
        await sleep(40_000)
        await first.open()
      }
      await first.enable()
      const managerSays = await first.status(ai)
      await sleep(35_000)
      const taken = holder() === secondPid
      takenOver += taken ? 1 : 0
      const away = desk.run(ai)
      const aliveThen = isAlive(desk.pid(ai)!)
      // In every other round the AI ends while the second one is still the writer.
      const ends = round % 2 === 1
      if (ends) {
        await first.finishTerminal(ai)
        await until("the first one saw it end", async () => (await first.status(ai)) === "succeeded")
        await sleep(1_000)
      }
      second.kill()
      const gone = Date.now()
      await until("the first one writes again", async () => holder() === (await first.rendererPid()))
      await sleep(500)
      if (taken) back.push(Date.now() - gone)
      const after = desk.run(ai)
      const result = { round, taken, ends, managerSays, away, aliveThen, after, aliveAfter: isAlive(desk.pid(ai)!), counts: watcher.counts }
      report(scene, result)
      const expected = ends ? "succeeded saved" : "running null"
      if (!aliveThen || away?.status !== "running" || `${after?.status} ${after?.log}` !== expected) wrong.push(result)
      const { broken, emptied, back: undone, leaked, endedWhileAlive } = watcher.counts
      if (broken + emptied + undone + leaked + endedWhileAlive > 0) wrong.push(result)
      watcher.stop()
      await desk.clear()
    }
    report(`${scene}-summary`, { rounds: ROUNDS, wrong: wrong.length, takenOver, writesAgainAfterMs: summary(back) })
    expect(wrong).toEqual([])
    expect(takenOver).toBeGreaterThan(0)
  })
}

/** Fails with the step it was at, so a round that hangs says where. */
const within = async <T>(step: string, work: Promise<T>, ms = 90_000): Promise<T> => {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`stuck at: ${step}`)), ms)
  })
  try {
    return await Promise.race([work, late])
  } finally {
    clearTimeout(timer)
  }
}

const offByLicense = (body: Body) =>
  body.page.evaluate(async (id) => {
    const plugin = (window.app.plugins.plugins as Plugins)[id] as unknown as {
      aiTaskManager: Manager
      licenseManager: { isActive: () => boolean; state: unknown; listeners: Set<(state: unknown) => void> }
    }
    const manager = plugin.aiTaskManager
    const began = performance.now()
    plugin.licenseManager.isActive = () => false
    plugin.licenseManager.state = { status: "inactive" }
    for (const listener of plugin.licenseManager.listeners) listener({ status: "inactive" })
    await manager.disposeAndWait().catch(() => undefined)
    return performance.now() - began
  }, PLUGIN_ID)

// The second Obsidian switches AI tasks off and on again just after the first one closed.
// Its off ends the broker, and with it the terminal AI of the first one; the ledger keeps
// that AI running until both are closed (a limitation of the PR). "old" is the plugin before the fix.
for (const scene of ["twooff", "twooffold"]) {
  test(scene, async () => {
    const info = test.info()
    test.setTimeout(ROUNDS * 240_000)
    const plugin = scene.endsWith("old") ? (process.env.PREV_PLUGIN as string) : REPO_ROOT
    const wrong: unknown[] = []
    const stuck: unknown[] = []
    const offMs: number[] = []
    for (let round = 0; round < ROUNDS; round += 1) {
      desk = new Desk(info.outputPath(`desk-${round}`), plugin)
      const watcher = new Watcher(desk)
      const holder = () => {
        const claims = fs.existsSync(desk.files.lock) ? fs.readFileSync(desk.files.lock, "utf8").trim().split("\n") : []
        return claims.length > 0 ? (JSON.parse(claims.at(-1)!) as { pid: number }).pid : null
      }
      try {
        const first = await within("first: open", desk.open("config-1"))
        await within("first: enable", first.enable())
        const ai = await within("first: start", first.start("terminal", 0))
        await until("it is in the ledger", () => desk.run(ai)?.status === "running")
        const second = await within("second: open", desk.open("config-2"))
        await within("second: enable", second.enable())
        const secondPid = await second.rendererPid()
        await sleep(1_500)
        const firstHeld = holder() === (await first.rendererPid())
        await within("first: close", first.close())
        // Every other round the second one writes for the first one before it goes off.
        const writing = round % 2 === 0
        if (writing) await until("the second one writes", () => holder() === secondPid, 40_000)
        const ms = await within("second: off", offByLicense(second))
        offMs.push(ms)
        const aliveWhenOff = isAlive(desk.pid(ai)!)
        await within("second: on", second.enable())
        const writes = await until("the second one writes again", () => holder() === secondPid, 40_000).then(() => true, () => false)
        await sleep(1_000)
        const after = desk.run(ai)
        const aliveAfter = isAlive(desk.pid(ai)!)
        const result = { round, writing, firstHeld, ms, aliveWhenOff, writes, after, aliveAfter, counts: watcher.counts }
        report(scene, result)
        if (!firstHeld || !writes || aliveAfter || `${after?.status} ${after?.log}` !== "running null") wrong.push(result)
        const { broken, emptied, back, leaked, endedWhileAlive } = watcher.counts
        if (broken + emptied + back + leaked + endedWhileAlive > 0) wrong.push(result)
      } catch (error) {
        stuck.push({ round, error: String(error) })
        report(`${scene}-stuck`, { round, error: String(error), counts: watcher.counts })
      }
      watcher.stop()
      await desk.clear()
    }
    report(`${scene}-summary`, { rounds: ROUNDS, wrong: wrong.length, stuck: stuck.length, offMs: summary(offMs) })
    if (!scene.endsWith("old")) expect({ wrong, stuck }).toEqual({ wrong: [], stuck: [] })
  })
}

// The review's case by the one way that does not wait for the last runtime to stop: the
// first Obsidian is open again with its terminal AI, the second one writes, and the second
// one's plugin is off for longer than a reload (10 s) and then on again. Measured once.
for (const scene of ["twoplugin", "twopluginold"]) {
  test(scene, async () => {
    const info = test.info()
    test.setTimeout(ROUNDS * 300_000)
    const plugin = scene.endsWith("old") ? (process.env.PREV_PLUGIN as string) : REPO_ROOT
    const rows: Array<Record<string, unknown>> = []
    for (let round = 0; round < ROUNDS; round += 1) {
      desk = new Desk(info.outputPath(`desk-${round}`), plugin)
      const watcher = new Watcher(desk)
      const holder = () => {
        const claims = fs.existsSync(desk.files.lock) ? fs.readFileSync(desk.files.lock, "utf8").trim().split("\n") : []
        return claims.length > 0 ? (JSON.parse(claims.at(-1)!) as { pid: number }).pid : null
      }
      let step = "start"
      const row: Record<string, unknown> = { round }
      try {
        step = "first: open"
        const first = await within(step, desk.open("config-1"))
        step = "first: enable"
        await within(step, first.enable())
        step = "first: start"
        const ai = await within(step, first.start("terminal", 0))
        await until("it is in the ledger", () => desk.run(ai)?.status === "running")
        step = "second: open"
        const second = await within(step, desk.open("config-2"))
        step = "second: enable"
        await within(step, second.enable())
        const secondPid = await second.rendererPid()
        await sleep(1_500)
        step = "first: close"
        await within(step, first.close())
        step = "second: becomes the writer"
        await until(step, () => holder() === secondPid, 40_000)
        step = "first: open again"
        await within(step, first.open())
        step = "first: enable again"
        await within(step, first.enable())
        step = "first: its terminal is back"
        await until(step, async () => (await first.status(ai)) === "running", 60_000)
        const firstPid = await first.rendererPid()
        step = "second: plugin off"
        await within(step, second.page.evaluate((id) => window.app.plugins.disablePlugin(id), PLUGIN_ID))
        await sleep(12_000)
        row.aliveWhenBack = isAlive(desk.pid(ai)!)
        step = "second: plugin on"
        await within(step, second.page.evaluate((id) => (window.app.plugins as unknown as { enablePlugin(id: string): Promise<boolean> }).enablePlugin(id), PLUGIN_ID))
        await within(step, second.loaded())
        step = "second: AI tasks on"
        row.on = await within(step, second.enable()).then(() => true, (error: unknown) => String(error))
        step = "after"
        await sleep(35_000)
        const writer = holder()
        row.writer = writer === secondPid ? "second" : writer === firstPid ? "first" : String(writer)
        const after = desk.run(ai)
        row.after = `${after?.status} ${after?.log}`
        row.aliveAfter = isAlive(desk.pid(ai)!)
      } catch (error) {
        row.stuck = `${step}: ${String(error)}`
      }
      row.counts = watcher.counts
      report(scene, row)
      rows.push(row)
      watcher.stop()
      await desk.clear()
    }
    const tally = (key: string) => {
      const counted: Record<string, number> = {}
      for (const row of rows) counted[String(row[key])] = (counted[String(row[key])] ?? 0) + 1
      return counted
    }
    const endedWhileAlive = rows.reduce((sum, row) => sum + ((row.counts as { endedWhileAlive: number }).endedWhileAlive ?? 0), 0)
    report(`${scene}-summary`, {
      rounds: ROUNDS,
      aliveWhenBack: tally("aliveWhenBack"),
      on: tally("on"),
      writer: tally("writer"),
      after: tally("after"),
      aliveAfter: tally("aliveAfter"),
      stuck: rows.filter((row) => row.stuck).map((row) => row.stuck),
      endedWhileAlive,
    })
  })
}
