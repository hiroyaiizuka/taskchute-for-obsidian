import fs from "node:fs"
import path from "node:path"
import type { CDPSession, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, aiRuns, enableAiTasks, openTaskChute, readRunningTaskPaths, todayKey, writeNodeCli } from "../../helpers/aiTask"
import { createNotes } from "../../helpers/vault"
import { compareText, conversionsCut, during, noteNow, pageNow, progress, startRecording, stopRecording } from "./lev689-recorder"

// LEV-689: what happens to a person typing in a note when the time of an AI task comes.
// Measures and writes a JSON file per scene; it fails only when the scene itself did not happen.

const OUT = process.env.LEV689_OUT ?? "."
const PIECE = process.env.PIECE ?? "local"
const NOTE = "Notes/Draft.md"
const DUE = `${TASK_FOLDER}/Morning summary.md`
const PLAIN = `${TASK_FOLDER}/Write the outline.md`
const HAS_CHAT = fs.existsSync(path.resolve(__dirname, "../../helpers/fakeAgent.ts"))
const LINE = 60
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

interface Scene {
  name: string
  width: number
  /** Notes open beside the one being typed in. */
  otherTabs: number
  taskchute: "closed" | "tab" | "split"
  input: "keys" | "ime"
  /** How many times slower the CPU is. */
  slow?: number
}

const OWNER: Scene = { name: "owner", width: 575, otherTabs: 0, taskchute: "closed", input: "keys" }
const SCENES: Scene[] = [
  OWNER,
  { ...OWNER, name: "ime", input: "ime" },
  { ...OWNER, name: "wide", width: 1280 },
  { ...OWNER, name: "tabs", otherTabs: 2 },
  { ...OWNER, name: "taskchute-tab", taskchute: "tab" },
  { ...OWNER, name: "taskchute-split", taskchute: "split" },
  { ...OWNER, name: "busy", slow: 6 },
]

/** An AI that works until it is stopped, and how often it was asked to work. */
async function fakeAi(home: string): Promise<{ cli: string; starts(): number }> {
  if (HAS_CHAT) {
    const { writeFakeAgent } = await import("../../helpers/fakeAgent")
    const agent = writeFakeAgent(home, { turns: [["until-stopped"]] })
    return { cli: agent.cli, starts: () => agent.messages().length }
  }
  // 3.1 runs the CLI itself, in a terminal.
  const log = path.join(home, "starts.log")
  const source = [
    `if (process.argv.includes("--version")) { console.log("2.9.0"); process.exit(0) }`,
    `require("node:fs").appendFileSync(${JSON.stringify(log)}, "start\\n")`,
    `console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "fake", model: "fake" }))`,
    `setTimeout(() => {}, 600000)`,
  ].join("\n")
  const cli = writeNodeCli(path.join(home, "bin"), "claude", source)
  return { cli, starts: () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").length - 1 : 0) }
}

function dueNote(day: string, time: string, taskId = "tc-task-lev689"): string {
  return [
    "---", "tags:", "  - task", `taskId: ${taskId}`, `target_date: "${day}"`, `scheduled_time: "${time}"`,
    "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "Summarize the notes.", "",
  ].join("\n")
}

const plainTask = (day: string) => `---\ntags:\n  - task\ntarget_date: "${day}"\n---\n`

/** 120 lines, with an empty one in the middle to type on. */
const longNote = (name: string) =>
  ["---", "kind: note", "---", "", ...Array.from({ length: 119 }, (_, i) => (i + 4 === LINE ? "" : `${name} line ${i}.`))].join("\n")

async function resizeTo(page: Page, width: number): Promise<number> {
  await page.evaluate((w) => {
    const host = window as unknown as {
      electron?: { remote?: { getCurrentWindow?: () => { setContentSize?: (w: number, h: number) => void } } }
    }
    host.electron?.remote?.getCurrentWindow?.()?.setContentSize?.(w, 800)
  }, width)
  await sleep(700)
  if ((await page.evaluate(() => window.innerWidth)) !== width) await page.setViewportSize({ width, height: 800 })
  await sleep(300)
  return page.evaluate(() => window.innerWidth)
}

/** Opens the screens of the scene and leaves the caret on the empty line in the middle of the note. */
async function openScreens(page: Page, scene: Pick<Scene, "otherTabs" | "taskchute">): Promise<void> {
  await page.evaluate(() => {
    const ws = window.app.workspace as unknown as {
      detachLeavesOfType(type: string): void
      leftSplit: { collapse(): void }
      rightSplit: { collapse(): void; setSize?(width: number): void }
    }
    ws.detachLeavesOfType("taskchute-view")
    ws.rightSplit.setSize?.(895)
    ws.leftSplit.collapse()
    ws.rightSplit.collapse()
  })
  if (scene.taskchute !== "closed") await openTaskChute(page)
  await page.evaluate(
    async ([note, others, taskchute, line]) => {
      interface Leaf {
        openFile(file: unknown, state?: unknown): Promise<void>
        view: { editor: { setCursor(at: unknown): void; scrollIntoView(range: unknown, center: boolean): void; focus(): void } }
      }
      const app = window.app as unknown as {
        vault: { getAbstractFileByPath(p: string): unknown }
        workspace: {
          getLeaf(kind: string | boolean, direction?: string): Leaf
          setActiveLeaf(leaf: Leaf, o: { focus: boolean }): void
        }
      }
      const open = async (file: string, leaf: Leaf) => {
        await leaf.openFile(app.vault.getAbstractFileByPath(file), { active: true })
        return leaf
      }
      const place = { closed: [false], tab: ["tab"], split: ["split", "vertical"] }[taskchute] as [string | boolean, string?]
      const leaf = await open(note, app.workspace.getLeaf(...place))
      for (let i = 1; i <= others; i++) await open(`Notes/Other ${i}.md`, app.workspace.getLeaf("tab"))
      app.workspace.setActiveLeaf(leaf, { focus: true })
      await new Promise((resolve) => setTimeout(resolve, 300))
      const at = { line, ch: 0 }
      leaf.view.editor.setCursor(at)
      leaf.view.editor.scrollIntoView({ from: at, to: at }, true)
      leaf.view.editor.focus()
    },
    [NOTE, scene.otherTabs, scene.taskchute, LINE] as const,
  )
  await sleep(500)
}

/** Types, and keeps what was sent. */
class Typist {
  sent = ""
  /** What it finished each conversion with. */
  commits: string[] = []
  private word = 0
  constructor(
    private readonly page: Page,
    private readonly cdp: CDPSession,
  ) {}

  async keys(): Promise<void> {
    this.word += 1
    for (const ch of `a${String(this.word).padStart(3, "0")} `) {
      await this.page.keyboard.type(ch)
      this.sent += ch
      await sleep(60)
    }
  }

  private async compose(text: string): Promise<void> {
    await this.cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length })
    await sleep(140)
  }

  private async commit(text: string): Promise<void> {
    await this.cdp.send("Input.insertText", { text })
    this.sent += text
    this.commits.push(text)
    await sleep(60)
  }

  async convert(): Promise<void> {
    this.word += 1
    for (const text of ["に", "にほ", "にほん", "にほんご", "日本語"]) await this.compose(text)
    await this.commit(`日本語${String(this.word).padStart(2, "0")}、`)
  }

  /** One conversion that goes on until `over` says so. */
  async convertUntil(over: () => Promise<boolean>): Promise<void> {
    this.word += 1
    const steps = ["き", "きょ", "きょう", "今日", "今日は", "今日はい", "今日はいい", "今日はいいてんき", "今日はいい天気"]
    for (let i = 0; !(await over()); i++) await this.compose(steps[Math.min(i, steps.length - 1 - (i % 2))])
    await this.commit(`今日はいい天気${String(this.word).padStart(2, "0")}、`)
  }
}

async function focusNote(page: Page): Promise<void> {
  await page.evaluate(() => {
    const { note } = (window as unknown as { __lev689: { note: { view: { editor: { focus(): void } } } } }).__lev689
    ;(window.app.workspace as unknown as { setActiveLeaf(leaf: unknown, o: { focus: boolean }): void }).setActiveLeaf(note, { focus: true })
    note.view.editor.focus()
  })
}

/** The person goes back to the note and types on: does it arrive? */
async function typesAfterGoingBack(page: Page): Promise<boolean> {
  const before = await noteNow(page)
  await focusNote(page)
  await page.keyboard.type("Q")
  await sleep(200)
  return (await noteNow(page)).text.length === before.text.length + 1
}

function inserted(before: string, after: string, at: number): { text: string; aroundKept: boolean } {
  const head = before.slice(0, at)
  const tail = before.slice(at)
  const aroundKept = after.startsWith(head) && after.endsWith(tail)
  return { text: aroundKept ? after.slice(at, after.length - tail.length) : "", aroundKept }
}

interface Landing {
  /** From 1, as is the column. */
  line: number
  column: number
  text: string
  was: string
  /** What was in the line before is all there, with the text put in at one place. */
  oldKept: boolean
  /** The text went into the middle of what was there. */
  split: boolean
}

/** Where in the note the typing is now. The typing has no line breaks. */
function landed(before: string, after: string): Landing[] {
  const [was, is] = [before.split("\n"), after.split("\n")]
  if (was.length !== is.length) return [{ line: 0, column: 0, text: "", was: `${was.length} lines became ${is.length}`, oldKept: false, split: false }]
  return is.flatMap((now, i) => {
    const old = was[i]
    if (now === old) return []
    let head = 0
    while (head < old.length && now[head] === old[head]) head += 1
    const tail = old.slice(head)
    const oldKept = now.length >= old.length && now.endsWith(tail)
    return [{ line: i + 1, column: head + 1, text: oldKept ? now.slice(head, now.length - tail.length) : now, was: old, oldKept, split: oldKept && head > 0 && tail.length > 0 }]
  })
}

function save(name: string, data: object): void {
  fs.mkdirSync(OUT, { recursive: true })
  fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify({ piece: PIECE, scene: name, ...data }, null, 1))
}

/** TaskChute views in the layout Obsidian would open with next time. */
async function savedTaskChuteViews(page: Page, vaultDir: string): Promise<number> {
  await page.evaluate(async () => {
    const request = (window.app.workspace as unknown as { requestSaveLayout: { (): void; run(): Promise<void> | void } }).requestSaveLayout
    request()
    await request.run()
  })
  await sleep(500)
  const config = await page.evaluate(() => (window.app.vault as unknown as { configDir: string }).configDir)
  return fs.readFileSync(path.join(vaultDir, config, "workspace.json"), "utf8").split('"taskchute-view"').length - 1
}

/**
 * A time still to come, and when the scheduler looks after it. It looks as the plugin loads and every
 * minute after that, which was 60.27 to 60.65 s into the page in every job of run 1.
 */
async function planStart(page: Page): Promise<{ time: string; tick: number }> {
  const clock = await page.evaluate(() => ({ wall: Date.now(), at: performance.now() }))
  const minuteOf = (at: number) => Math.floor((clock.wall + at - clock.at) / 60_000)
  const due = (at: number) => minuteOf(at - 2_000)
  let tick = 60_450
  while (tick - clock.at < 25_000 || due(tick) <= minuteOf(clock.at + 3_000)) tick += 60_000
  // The minute may turn just as the scheduler looks: the look before must not find the task yet.
  if (due(tick) <= minuteOf(tick - 58_000)) while ((await pageNow(page)) < tick - 58_000) await sleep(100)
  const time = await page.evaluate((wall) => {
    const d = new Date(wall)
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
  }, due(tick) * 60_000)
  return { time, tick }
}

async function setUp(page: Page, home: string) {
  const ai = await fakeAi(home)
  // In 3.1 the third one chooses the terminal, which is what people see; 3.2.0 has no such choice.
  await (enableAiTasks as (page: Page, cli: string, mode: string) => Promise<void>)(page, ai.cli, "terminal")
  const today = await todayKey(page)
  await createNotes(page, {
    [NOTE]: longNote("Draft"),
    "Notes/Other 1.md": longNote("Other"),
    "Notes/Other 2.md": longNote("Another"),
    [PLAIN]: plainTask(today),
  })
  return { ai, today }
}

async function addDueTask(page: Page, today: string): Promise<{ time: string; tick: number }> {
  const plan = await planStart(page)
  await createNotes(page, { [DUE]: dueNote(today, plan.time) })
  return plan
}

test.describe("the time of an AI task comes", () => {
  for (const scene of SCENES) {
    test(`scene ${scene.name}`, async ({ obsidian, home }) => {
      test.setTimeout(240_000)
      const { page, vaultDir, errors } = obsidian
      const width = await resizeTo(page, scene.width)
      const { ai, today } = await setUp(page, home!)
      await openScreens(page, scene)
      const { time, tick } = await addDueTask(page, today)
      await startRecording(page, NOTE, DUE)
      const cdp = await page.context().newCDPSession(page)
      const typist = new Typist(page, cdp)
      if (scene.slow) await cdp.send("Emulation.setCPUThrottlingRate", { rate: scene.slow })
      const before = await noteNow(page)

      const goneBy = async (ms: number) => {
        const now = await progress(page)
        return now.now > tick + 60_000 || (now.closedAt > 0 && now.now > now.closedAt + ms)
      }
      while ((await pageNow(page)) < tick - 12_000) await sleep(100)
      const typedFrom = await pageNow(page)
      if (scene.input === "keys") {
        while (!(await goneBy(5_000))) await typist.keys()
      } else {
        while ((await pageNow(page)) < tick - 7_000) await typist.convert()
        await typist.convertUntil(() => goneBy(1_500))
        for (let i = 0; i < 4; i++) await typist.convert()
      }
      const typedTo = await pageNow(page)
      if (scene.slow) await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 })
      await sleep(800)

      const after = await noteNow(page)
      const arrived = inserted(before.text, after.text, before.cursor)
      const typedElsewhere = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")]
          .filter((el) => /a\d{3}|日本語|今日/.test(el.value))
          .map((el) => `${el.className}: ${el.value.slice(0, 60)}`),
      )
      const activeAfter = await page.evaluate(
        () => (window.app.workspace as unknown as { getMostRecentLeaf(): { view: { getViewType(): string } } | null }).getMostRecentLeaf()?.view.getViewType() ?? "none",
      )
      const rec = await stopRecording(page)
      const typesAfterClick = await typesAfterGoingBack(page)
      await sleep(2_500)
      const first = rec.background[0]
      const check = rec.checks.filter((c) => first && c.t <= first.askedAt).pop()
      const row = rec.moments.find((m) => m.row)
      const ended = rec.composition.filter((c) => c.name === "compositionend")
      const result = {
        width,
        time,
        by: check?.by ?? "none",
        during: during(rec, tick - 8_000, rec.end),
        toOpenMs: first ? Math.round(first.openedAt - first.askedAt) : null,
        openToClosedMs: first ? Math.round(first.closedAt - first.askedAt) : null,
        sent: typist.sent.length,
        ...compareText(typist.sent, arrived.text),
        aroundKept: arrived.aroundKept,
        landed: landed(before.text, after.text),
        endOfTypingArrived: arrived.text.endsWith(typist.sent.slice(-6)),
        cursorAtEnd: after.cursor === before.cursor + arrived.text.length,
        typedElsewhere,
        keysTo: rec.keys.reduce<Record<string, number>>((all, k) => ({ ...all, [k.to]: (all[k.to] ?? 0) + 1 }), {}),
        conversions: {
          asked: typist.commits.length,
          started: rec.composition.filter((c) => c.name === "compositionstart").length,
          ended: ended.length,
          endedWith: ended.map((c) => c.data),
          cut: scene.input === "ime" ? conversionsCut(rec) : 0,
        },
        activeAfter,
        typesAfterClick,
        onDisk: fs.readFileSync(path.join(vaultDir, NOTE), "utf8") === (await noteNow(page)).text,
        aiStarts: ai.starts(),
        runs: await aiRuns(page),
        timers: await readRunningTaskPaths(vaultDir),
        rowShownMs: row && check ? Math.round(row.t - check.t) : null,
        days: [...new Set(rec.moments.map((m) => m.day))],
        savedTaskChuteViews: await savedTaskChuteViews(page, vaultDir),
        listenersLeft: rec.listeners,
        warnings: rec.warnings,
        framesSeen: rec.frames,
        longestFrameMs: Math.round(rec.longestFrame),
        background: rec.background,
        errors: [...errors],
      }
      save(scene.name, { ...result, got: arrived.text, typed: typist.sent, textBefore: before.text, textAfter: after.text, caretBefore: before.cursor, caretAfter: after.cursor, commits: typist.commits, rec })
      console.log(JSON.stringify({ piece: PIECE, scene: scene.name, ...result }))
      // Only that the scene took place: the scheduler's own timer started it while the typing went on.
      expect(rec.background.length, "a background view was asked for").toBeGreaterThan(0)
      expect(result.by, "it was the scheduler's own timer").toBe("timer")
      expect(typist.sent.length, "typing went on").toBeGreaterThan(20)
      expect(first.askedAt, "it came after the typing began").toBeGreaterThan(typedFrom + 1_000)
      expect(first.closedAt, "and before it ended").toBeLessThan(typedTo)
    })
  }

  test("pictures", async ({ obsidian, home }) => {
    test.setTimeout(240_000)
    const { page } = obsidian
    await resizeTo(page, 575)
    const { today } = await setUp(page, home!)
    await openScreens(page, OWNER)
    const { tick } = await addDueTask(page, today)
    await startRecording(page, NOTE, DUE)
    const cdp = await page.context().newCDPSession(page)
    const typist = new Typist(page, cdp)
    const dir = path.join(OUT, "frames")
    fs.mkdirSync(dir, { recursive: true })
    const shots: { file: string; wall: number }[] = []
    const wallAtZero = await page.evaluate(() => Date.now() - performance.now())
    cdp.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
      const file = `${String(shots.length).padStart(4, "0")}.png`
      fs.writeFileSync(path.join(dir, file), Buffer.from(data, "base64"))
      shots.push({ file, wall: (metadata.timestamp ?? 0) * 1000 })
      void cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => undefined)
    })
    while ((await pageNow(page)) < tick - 9_000) await sleep(100)
    await cdp.send("Page.startScreencast", { format: "png", everyNthFrame: 1 })
    for (;;) {
      const now = await progress(page)
      if (now.now > tick + 60_000 || (now.closedAt > 0 && now.now > now.closedAt + 3_000)) break
      await typist.convert()
    }
    await cdp.send("Page.stopScreencast")
    const rec = await stopRecording(page)
    const from = (rec.background[0]?.askedAt ?? 0) - 2_000
    const kept = shots.map((shot) => ({ file: shot.file, t: Math.round(shot.wall - wallAtZero) })).filter((shot) => shot.t >= from)
    const lines = kept.map((shot, i) => {
      const seconds = Math.max(0.02, ((kept[i + 1]?.t ?? shot.t + 1_000) - shot.t) / 1000)
      return `file '${shot.file}'\nduration ${seconds.toFixed(3)}`
    })
    fs.writeFileSync(path.join(dir, "list.txt"), `${lines.join("\n")}\nfile '${kept[kept.length - 1]?.file}'\n`)
    save("pictures", {
      kept,
      moments: rec.moments.map(({ t, note, front, focus, right, tabs }) => ({ t: Math.round(t), note, front, focus, right, tabs })),
      background: rec.background,
    })
    expect(kept.length).toBeGreaterThan(3)
  })
})

/** The background view on its own: made, read and closed, without a start. */
const settle = (page: Page) =>
  page.evaluate(async (id) => {
    interface Session { view: { reloadTasksAndRestore(o: unknown): Promise<void> }; close(): void }
    const plugin = window.app.plugins.plugins[id] as {
      taskChuteViews: { createBackgroundView(methods: string[]): Promise<Session | null> }
    }
    const session = await plugin.taskChuteViews.createBackgroundView(["startAiTaskForRequest", "stopTaskTimersForRequest", "hasRunningTimerOnScreen"])
    await session?.view.reloadTasksAndRestore({ runBoundaryCheck: false, queueIfInProgress: true })
    session?.close()
    return session !== null
  }, PLUGIN_ID)

/** How often the keys go nowhere, and how often to another place of the note. */
for (const width of [575, 1280]) test(`scene repeat-${width}`, async ({ obsidian, home }) => {
  test.setTimeout(240_000)
  const { page, errors } = obsidian
  await resizeTo(page, width)
  await setUp(page, home!)
  await openScreens(page, OWNER)
  await startRecording(page, NOTE, DUE)
  const typist = new Typist(page, await page.context().newCDPSession(page))
  const start = (await noteNow(page)).text
  const rounds: Record<string, unknown>[] = []
  for (let i = 0; i < 24; i++) {
    await page.evaluate(
      ([text, line]) => {
        interface Editor { setValue(v: string): void; setCursor(at: unknown): void; scrollIntoView(range: unknown, center: boolean): void }
        const { note } = (window as unknown as { __lev689: { note: { view: { editor: Editor } } } }).__lev689
        const at = { line, ch: 0 }
        note.view.editor.setValue(text)
        note.view.editor.setCursor(at)
        note.view.editor.scrollIntoView({ from: at, to: at }, true)
      },
      [start, LINE] as const,
    )
    await focusNote(page)
    await sleep(300)
    const before = await noteNow(page)
    const sentBefore = typist.sent.length
    await typist.keys()
    let done = false
    const answer = settle(page).finally(() => {
      done = true
    })
    for (let n = 0; n < 60 && !done; n++) await typist.keys()
    for (let n = 0; n < 2; n++) await typist.keys()
    await sleep(200)
    const { text } = await noteNow(page)
    const arrived = inserted(before.text, text, before.cursor)
    const { lost } = compareText(typist.sent.slice(sentBefore), arrived.text)
    const outcome = !arrived.aroundKept ? "elsewhere" : lost ? "nowhere" : "right"
    const changed = landed(before.text, text)
    rounds.push({ opened: await answer, outcome, sent: typist.sent.length - sentBefore, arrived: text.length - before.text.length, landed: changed })
  }
  const rec = await stopRecording(page)
  const count = (outcome: string) => rounds.filter((round) => round.outcome === outcome).length
  const result = {
    width, rounds, right: count("right"), nowhere: count("nowhere"), elsewhere: count("elsewhere"),
    during: during(rec, rec.start, rec.end), background: rec.background, listenersLeft: rec.listeners, warnings: rec.warnings, errors: [...errors],
  }
  save(`repeat-${width}`, { ...result, rec })
  console.log(JSON.stringify({ piece: PIECE, scene: `repeat-${width}`, ...result, background: undefined }))
  expect(rec.background.length).toBe(rounds.length)
})

/** The window is out of sight when the time comes. */
test("scene away", async ({ obsidian, home }) => {
  test.setTimeout(240_000)
  const { page, vaultDir, errors } = obsidian
  await resizeTo(page, 575)
  const { ai, today } = await setUp(page, home!)
  await openScreens(page, OWNER)
  const { time, tick } = await addDueTask(page, today)
  await startRecording(page, NOTE, DUE)
  const show = (visible: boolean) =>
    page.evaluate((on) => {
      const host = window as unknown as { electron?: { remote?: { getCurrentWindow?: () => { hide(): void; show(): void; isVisible(): boolean } } } }
      const win = host.electron?.remote?.getCurrentWindow?.()
      if (on) win?.show()
      else win?.hide()
      return win?.isVisible() ?? null
    }, visible)
  while ((await pageNow(page)) < tick - 5_000) await sleep(100)
  const windowVisible = await show(false)
  await sleep(1_000)
  const state = await page.evaluate(() => ({ visibility: document.visibilityState, focused: document.hasFocus() }))
  for (let now = await progress(page); now.now < tick + 60_000 && !now.closedAt; now = await progress(page)) await sleep(200)
  await sleep(1_500)
  const whileAway = { aiStarts: ai.starts(), timers: await readRunningTaskPaths(vaultDir) }
  await show(true)
  await sleep(2_500)
  const rec = await stopRecording(page)
  const first = rec.background[0]
  const result = {
    time, windowVisible, ...state, by: rec.checks.filter((c) => first && c.t <= first.askedAt).pop()?.by ?? "none",
    startsAway: whileAway.aiStarts, timersAway: whileAway.timers, startsInAll: ai.starts(), runs: await aiRuns(page),
    openToClosedMs: first ? Math.round(first.closedAt - first.askedAt) : null,
    background: rec.background, warnings: rec.warnings, errors: [...errors],
  }
  save("away", { ...result, rec })
  console.log(JSON.stringify({ piece: PIECE, scene: "away", ...result }))
  expect(windowVisible).toBe(false)
  expect(rec.background.length).toBeGreaterThan(0)
})

/** The note has the keyboard while other programs and other screens ask for a background view. */
test("scene callers", async ({ obsidian, home }) => {
  test.setTimeout(300_000)
  const { page, vaultDir, errors } = obsidian
  await resizeTo(page, 575)
  const { ai, today } = await setUp(page, home!)
  await createNotes(page, {
    [`${TASK_FOLDER}/By link.md`]: dueNote(today, "23:59", "tc-task-lev689-uri"),
    "Goals/Launch.md": "---\nstatus: in-progress\n---\n\n## Success line\n\n30 sign-ups\n",
  })
  await page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    Object.assign(plugin.settings, { goalFeatureEnabled: true, goalsFolder: "Goals", projectsFolder: "Projects" })
  }, PLUGIN_ID)
  await openScreens(page, OWNER)
  await startRecording(page, NOTE, DUE)
  const typist = new Typist(page, await page.context().newCDPSession(page))

  let sequence = 0
  const uri = async (params: Record<string, string>) => {
    sequence += 1
    const requestId = `lev689-${sequence}`
    await page.evaluate((p) => (window as unknown as { OBS_ACT(params: Record<string, string>): void }).OBS_ACT(p), {
      action: "taskchute",
      ...params,
      requestId,
    })
    const file = path.join(vaultDir, "TaskChute", "Logs", "ai-requests", `${requestId}.json`)
    for (let i = 0; i < 200 && !fs.existsSync(file); i++) await sleep(100)
    const { ok, reason } = JSON.parse(fs.readFileSync(file, "utf8")) as { ok: boolean; reason?: string }
    return { ok, reason }
  }
  const change = (kind: string) =>
    page.evaluate(
      async ([id, file, what]) => {
        const app = window.app as unknown as { vault: { getAbstractFileByPath(p: string): unknown } }
        const plugin = window.app.plugins.plugins[id] as {
          taskChuteViews: { changeTaskTimer(file: unknown, change: unknown): Promise<string> }
        }
        return plugin.taskChuteViews.changeTaskTimer(app.vault.getAbstractFileByPath(file), { kind: what })
      },
      [PLUGIN_ID, PLAIN, kind] as const,
    )

  const results: ({ name: string; from: number; to: number } & Record<string, unknown>)[] = []
  const typeWhile = async (name: string, run: () => Promise<unknown>) => {
    await focusNote(page)
    await sleep(300)
    const before = await noteNow(page)
    const sentBefore = typist.sent.length
    const from = await pageNow(page)
    await typist.keys()
    let done = false
    const answer = run()
      .catch((error: unknown) => ({ failed: String(error) }))
      .finally(() => {
        done = true
      })
    for (let i = 0; i < 100 && !done; i++) await typist.keys()
    for (let i = 0; i < 4; i++) await typist.keys()
    await sleep(500)
    const to = await pageNow(page)
    const arrived = inserted(before.text, (await noteNow(page)).text, before.cursor)
    results.push({
      name, from, to, answer: await answer, sent: typist.sent.length - sentBefore,
      ...compareText(typist.sent.slice(sentBefore), arrived.text), aroundKept: arrived.aroundKept,
    })
  }
  await typeWhile("uri: start-ai", () => uri({ op: "start-ai", taskId: "tc-task-lev689-uri" }))
  await typeWhile("uri: stop-ai", () => uri({ op: "stop-ai", taskId: "tc-task-lev689-uri" }))
  await typeWhile("uri: stop-timer", () => uri({ op: "stop-timer", taskId: "tc-task-lev689-uri" }))
  if (HAS_CHAT) {
    await typeWhile("changeTaskTimer: start", () => change("start"))
    await typeWhile("changeTaskTimer: stop", () => change("stop"))
  }
  await typeWhile("uri: settling interrupted runs (the same view, asked for directly)", () => settle(page))

  // A goal's conversation: started by a click on the tree, ended while the person types in the note.
  // In 3.1 the specs that ship with it go through this (group existing-2).
  if (HAS_CHAT) {
  const { startFromAiMenu } = await import("../../helpers/aiLaunchMenu")
  await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-goal-tree`)
  const goal = page.locator('.goal-tree__item[data-goal-path="Goals/Launch.md"] > .goal-tree__row')
  await goal.hover()
  await goal.locator(".goal-tree__ai").click()
  const startsBefore = ai.starts()
  const from = await pageNow(page)
  await startFromAiMenu(page, { mode: "Brainstorm" })
  await expect.poll(() => ai.starts(), { timeout: 30_000 }).toBe(startsBefore + 1)
  await sleep(1_500)
  results.push({ name: "sessionTask: start", from, to: await pageNow(page), answer: await aiRuns(page) })
  const sessionId = await page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as { aiTaskManager: { getRuns(): { taskId?: string; host: string }[] } }
    ;(window.app.workspace as unknown as { rightSplit: { collapse(): void } }).rightSplit.collapse()
    return plugin.aiTaskManager.getRuns().filter((run) => run.host !== "shell")[0]?.taskId ?? ""
  }, PLUGIN_ID)
  await typeWhile("sessionTaskEnd: its run ends", async () => {
    const answer = await uri({ op: "stop-ai", taskId: sessionId })
    await expect.poll(() => readRunningTaskPaths(vaultDir), { timeout: 20_000 }).toEqual([])
    return answer
  })
  }

  const rec = await stopRecording(page)
  const steps = results.map((r) => ({
    ...r,
    during: during(rec, r.from, r.to),
    views: rec.background.filter((b) => b.askedAt >= r.from && b.askedAt <= r.to).length,
  }))
  const result = {
    steps,
    timersLeft: await readRunningTaskPaths(vaultDir),
    savedTaskChuteViews: await savedTaskChuteViews(page, vaultDir),
    listenersLeft: rec.listeners,
    warnings: rec.warnings,
    background: rec.background,
    errors: [...errors],
  }
  save("callers", { ...result, rec })
  console.log(JSON.stringify({ piece: PIECE, scene: "callers", ...result }))
  expect(rec.background.length).toBeGreaterThan(HAS_CHAT ? 4 : 2)
})

/** The plugin is turned off and on again (an update does that) this long after the check that starts the AI. */
for (const after of [80, 90, 100, 110, 120, 130, 140, 150, 160, 170, 180]) {
  for (const round of [1, 2, 3]) {
    const name = `reload-${after}-${round}`
    test(`scene ${name}`, async ({ obsidian, home }) => {
      test.setTimeout(90_000)
      const { page, vaultDir, errors, consoleLines } = obsidian
      const { ai, today } = await setUp(page, home!)
      await createNotes(page, { [DUE]: dueNote(today, "00:00") })
      const startedAt = await page.evaluate(
        async ([id, wait]) => {
          const notices: string[] = []
          ;(window as unknown as { notices: string[] }).notices = notices
          new MutationObserver((changes) => {
            for (const node of changes.flatMap((change) => [...change.addedNodes])) {
              if (node instanceof HTMLElement && node.matches(".notice, .notice-container")) notices.push((node.textContent ?? "").slice(0, 200))
            }
          }).observe(document.body, { childList: true, subtree: true })
          const plugins = window.app.plugins as unknown as { disablePlugin(id: string): Promise<void>; enablePlugin(id: string): Promise<void> }
          const at = Date.now()
          window.dispatchEvent(new Event("focus"))
          await new Promise((resolve) => setTimeout(resolve, wait))
          await plugins.disablePlugin(id)
          await plugins.enablePlugin(id)
          return at
        },
        [PLUGIN_ID, after] as const,
      )
      const backMs = Date.now() - startedAt
      await (enableAiTasks as (page: Page, cli: string, mode: string) => Promise<void>)(page, ai.cli, "terminal")
      const now = async () => ({
        runs: await page.evaluate((id) => {
          interface Run { taskPath: string; status: string; errorMessage?: string }
          const { aiTaskManager } = window.app.plugins.plugins[id] as { aiTaskManager?: { getRuns(): Run[] } }
          return (aiTaskManager?.getRuns() ?? []).map(({ status, errorMessage }) => ({ status, errorMessage }))
        }, PLUGIN_ID),
        aiStarts: ai.starts(),
        timers: (await readRunningTaskPaths(vaultDir)).length,
      })
      let firstStartMs: number | null = null
      while (Date.now() < startedAt + 6_000) {
        if (firstStartMs === null && ai.starts() > 0) firstStartMs = Date.now() - startedAt
        await sleep(20)
      }
      const soon = await now()
      // What the check of the next minutes makes of it.
      for (let i = 0; i < 2; i++) {
        await page.evaluate(() => window.dispatchEvent(new Event("focus")))
        await sleep(2_000)
      }
      const later = await now()
      const result = {
        after, round, backMs, firstStartMs, soon, later,
        notices: await page.evaluate(() => (window as unknown as { notices: string[] }).notices),
        leaseChanged: consoleLines.some((line) => line.includes("lease changed")),
        errors: [...errors],
      }
      errors.splice(0)
      save(name, { ...result, scene: "reload" })
      console.log(JSON.stringify({ piece: PIECE, scene: "reload", ...result }))
    })
  }
}

/** Writing to the AI of one task as another one starts at its time. */
test("scene chat-typing", async ({ obsidian, home }) => {
  test.skip(!HAS_CHAT, "3.1 has a terminal, which the tests of the fix look at")
  test.setTimeout(120_000)
  const { page } = obsidian
  const { ai, today } = await setUp(page, home!)
  await openTaskChute(page)
  const first = `${TASK_FOLDER}/Inbox review.md`
  await createNotes(page, { [first]: dueNote(today, "23:59", "tc-task-lev689-first") })
  await page.locator(`.taskchute-view-root .task-item[data-task-path="${first}"] .play-stop-button`).click()
  await expect(page.locator(".ai-chat__name")).toHaveText("Inbox review")
  const input = page.locator(".ai-chat__input")
  await input.click()

  let typed = ""
  const type = async (word: string) => {
    await page.keyboard.type(word, { delay: 40 })
    typed += word
  }
  await type("before ")
  await createNotes(page, { [DUE]: dueNote(today, "00:00") })
  await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  let during = 0
  for (; during < 100 && (await aiRuns(page)).length < 2; during++) await type(`${during} `)
  for (let i = 0; i < 10; i++) await type(`after${i} `)

  const result = {
    sent: typed.length,
    wordsBeforeTheStart: during,
    inTheChat: await input.inputValue() === typed,
    chat: await page.locator(".ai-chat__name").textContent(),
    focused: await input.evaluate((el) => el === document.activeElement),
    runs: await aiRuns(page),
    aiStarts: ai.starts(),
  }
  save("chat-typing", result)
  console.log(JSON.stringify({ piece: PIECE, scene: "chat-typing", ...result }))
  expect(result).toMatchObject({ inTheChat: true, chat: "Inbox review", focused: true })
  expect(result.runs.map((run) => run.taskPath)).toEqual([first, DUE])
  await expect.poll(() => ai.starts()).toBe(2)
})

/** Writing in a file open beside the AI terminals as an AI task starts at its time. */
test("scene pane-file", async ({ obsidian, home }) => {
  test.skip(HAS_CHAT, "3.2.0 opens no files there")
  test.setTimeout(120_000)
  const { page, errors } = obsidian
  const log = path.join(home!, "typed-to-ai.log")
  const cli = writeNodeCli(path.join(home!, "bin"), "claude", [
    `if (process.argv.includes("--version")) { console.log("2.9.0"); process.exit(0) }`,
    `if (process.stdin.isTTY) process.stdin.setRawMode(true)`,
    `process.stdin.on("data", (keys) => require("node:fs").appendFileSync(${JSON.stringify(log)}, keys))`,
    `console.log("Fake AI ready")`,
    `setTimeout(() => {}, 600000)`,
  ].join("\n"))
  await (enableAiTasks as (page: Page, cli: string, mode: string) => Promise<void>)(page, cli, "terminal")
  const today = await todayKey(page)
  const first = `${TASK_FOLDER}/Inbox review.md`
  await createNotes(page, { "Notes/List.md": "---\nkind: draft\n---\n" })
  await openTaskChute(page)
  await createNotes(page, { [first]: dueNote(today, "00:00", "tc-task-lev689-first") })
  await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await expect(page.locator(".ai-run-pane .xterm")).toBeVisible()
  await page.locator(".ai-run-pane__sidebar-files").click()
  await page.locator(".ai-run-pane__file", { hasText: "Notes" }).click()
  await page.locator(".ai-run-pane__file", { hasText: "List.md" }).click()
  await page.locator(".ai-run-pane__file-edit").click()
  const file = page.locator(".ai-run-pane__file-editor .cm-content")
  await file.click()

  let typed = ""
  const type = async (word: string) => {
    await page.keyboard.type(word, { delay: 40 })
    typed += word
  }
  await type("before ")
  await createNotes(page, { [DUE]: dueNote(today, "00:00") })
  await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  let during = 0
  for (; during < 100 && (await aiRuns(page)).length < 2; during++) await type(`${during} `)
  for (let i = 0; i < 10; i++) await type(`after${i} `)
  await sleep(1_000)

  const inTheFile = (await file.textContent()) ?? ""
  const result = {
    sent: typed.length,
    arrived: inTheFile.length,
    same: inTheFile === typed,
    typedToAi: fs.existsSync(log) ? fs.readFileSync(log, "utf8").length : 0,
    focused: await file.evaluate((el) => el === document.activeElement),
    runs: (await aiRuns(page)).map((run) => run.status),
    errors: [...errors],
  }
  errors.splice(0)
  save("pane-file", result)
  console.log(JSON.stringify({ piece: PIECE, scene: "pane-file", ...result }))
  expect(result.runs).toEqual(["running", "running"])
})

/** A timer changed from another screen in the phone layout, which has no row of tabs. */
test("scene phone", async ({ obsidian }) => {
  test.skip(!HAS_CHAT, "3.1.11 cannot change a timer from another screen")
  test.setTimeout(120_000)
  const { page, vaultDir, errors } = obsidian
  await resizeTo(page, 390)
  await page.evaluate(() => (window.app as unknown as { emulateMobile(on: boolean): void }).emulateMobile(true))
  await page.waitForFunction(() => document.body.classList.contains("is-mobile"))
  await page.waitForFunction((id) => !!(window.app.plugins.plugins[id] as { settings?: unknown } | undefined)?.settings, PLUGIN_ID)
  const today = await todayKey(page)
  await createNotes(page, { [NOTE]: longNote("Draft"), [PLAIN]: plainTask(today) })
  await openScreens(page, OWNER)
  await startRecording(page, NOTE, DUE)
  const from = await pageNow(page)
  const outcomes = await page.evaluate(
    async ([id, file]) => {
      const { taskChuteViews } = window.app.plugins.plugins[id] as {
        taskChuteViews: { changeTaskTimer(file: unknown, change: unknown): Promise<string> }
      }
      const note = (window.app as unknown as { vault: { getAbstractFileByPath(p: string): unknown } }).vault.getAbstractFileByPath(file)
      return [await taskChuteViews.changeTaskTimer(note, { kind: "start" }), await taskChuteViews.changeTaskTimer(note, { kind: "stop" })]
    },
    [PLUGIN_ID, PLAIN] as const,
  )
  await sleep(1_000)
  const rec = await stopRecording(page)
  const result = {
    phone: await page.evaluate(() => document.body.classList.contains("is-phone")),
    outcomes,
    during: during(rec, from, rec.end),
    background: rec.background,
    listenersLeft: rec.listeners,
    timersLeft: await readRunningTaskPaths(vaultDir),
    errors: [...errors],
  }
  save("phone", { ...result, rec })
  console.log(JSON.stringify({ piece: PIECE, scene: "phone", ...result }))
  expect(rec.background.length).toBeGreaterThan(0)
})
