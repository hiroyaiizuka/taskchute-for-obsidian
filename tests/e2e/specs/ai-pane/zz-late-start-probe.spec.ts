import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, aiRuns, enableAiTasks, todayKey } from "../../helpers/aiTask"
import { writeFakeAgent } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"

// A probe, not a test of behaviour: where a due AI task stops when the check
// asked for by "focus" does not start it, and how long it then waits. It takes
// the same steps as start-at-scheduled-time.spec.ts:31 and as the "opening"
// test of leave-nothing-after-background-start.spec.ts, and prints one line
// per run. Nothing in the plugin is changed: its calls are only written down.

test.setTimeout(150_000)

const DUE = `${TASK_FOLDER}/Due one-off.md`
/** A start later than this is the one looked for. The next check by the clock comes after 60 seconds. */
const LATE_MS = 5_000
const GIVE_UP_MS = 130_000

interface Late {
  lines: string[]
  heard: number
  checks: number
  verdict: string
  say(text: string): void
  focus(): void
}
type LateWindow = Window & { late: Late }

/** Writes down what the scheduler does from here on, or from its making if it is not there yet. */
function watchScheduler(page: Page): Promise<void> {
  return page.evaluate(
    ([id, due]) => {
      type Candidate = { identity: string; path: string; dateKey: string }
      interface Scheduler {
        started: boolean
        disposed: boolean
        inFlight: Promise<unknown> | null
        failureBackoff: Map<string, { attempts: number; nextAttemptAt: number }>
        checkNow(now?: Date): Promise<readonly Candidate[]>
        options: {
          focusTarget?: unknown
          stateStore: { isExecuted(identity: string, dateKey: string): boolean }
          findCandidates(now: Date): readonly Candidate[] | Promise<readonly Candidate[]>
          executeCandidates(found: readonly Candidate[], now: Date): Promise<Iterable<string>>
          log?(level: string, ...args: unknown[]): void
        }
      }
      interface Session { view: { runDueAmbientAiTasks(...args: unknown[]): Promise<{ satisfiedPaths: string[]; startedRuns: unknown[]; waiting?: unknown[] }> } }
      interface Plugin {
        settings: { aiTaskEnabled?: boolean }
        aiTaskManager?: unknown
        licenseManager?: { isActive(): boolean }
        pathManager: { getTaskFolderPath(): string }
        aiTaskAmbientScheduler?: Scheduler
        taskChuteViews?: { createBackgroundView(...args: unknown[]): Promise<Session | null> }
      }
      type Cached = { frontmatter?: Record<string, unknown> } | null
      type Listen = (name: string, listener: (file: { path: string }) => void) => unknown
      const app = window.app as unknown as {
        plugins: { plugins: Record<string, Plugin> }
        vault: { getAbstractFileByPath(path: string): { children?: unknown[] } | null; on: Listen }
        metadataCache: { getFileCache(file: unknown): Cached; on: Listen }
        fileManager: { processFrontMatter(file: { path: string }, ...rest: unknown[]): Promise<void> }
      }
      const plugin = app.plugins.plugins[id]
      const lines: string[] = []
      const say = (text: string) => void lines.push(`${performance.now().toFixed(1)} ${text}`)

      /** What the finder looks at, as it is this very moment. */
      const seen = (): string => {
        let folder: string
        try {
          folder = plugin.pathManager.getTaskFolderPath()
        } catch (error) {
          folder = `(${String(error)})`
        }
        const file = app.vault.getAbstractFileByPath(due)
        const cached = file && app.metadataCache.getFileCache(file)
        const fields = cached?.frontmatter
        const note = !file ? "no note" : !cached ? "note not in the index" : !fields ? "note in the index without its fields"
          : `note read (ai_task=${String(fields.ai_task)} day=${String(fields.target_date)} time=${String(fields.scheduled_time)} id=${Object.keys(fields).some((key) => /id$/i.test(key))})`
        return `manager=${!!plugin.aiTaskManager} on=${String(plugin.settings.aiTaskEnabled)} licensed=${String(plugin.licenseManager?.isActive())} folder=${folder} notes=${app.vault.getAbstractFileByPath(folder)?.children?.length ?? "none"}, ${note}`
      }
      const held = (scheduler: Scheduler): string =>
        Array.from(scheduler.failureBackoff, ([, { attempts, nextAttemptAt }]) => `failed ${attempts}x, next in ${nextAttemptAt - Date.now()} ms`).join("; ") || "none"

      const late: Late = {
        lines,
        heard: 0,
        checks: 0,
        verdict: "",
        say,
        focus() {
          const scheduler = plugin.aiTaskAmbientScheduler
          const busy = !!scheduler?.inFlight
          const { heard, checks } = late
          const before = lines.length
          say(`focus sent: started=${String(scheduler?.started)} busy=${busy} held=${scheduler ? held(scheduler) : "-"} shown=${document.visibilityState} focused=${document.hasFocus()}; ${seen()}`)
          window.dispatchEvent(new Event("focus"))
          const said = lines.slice(before + 1).join(" | ")
          late.verdict = !scheduler ? "the scheduler is not made yet"
            : !scheduler.started ? `the scheduler is not started yet (disposed=${scheduler.disposed})`
            : late.heard === heard ? "the event was stopped before it reached the page's listeners"
            : late.checks === checks ? `the scheduler did not hear it (its window is this one: ${scheduler.options.focusTarget === window}, active: ${window === (window as unknown as { activeWindow: Window }).activeWindow})`
            : busy ? "the check joined one already under way"
            : said
        },
      }
      ;(window as unknown as LateWindow).late = late
      window.addEventListener("focus", (event) => {
        late.heard += 1
        say(`focus heard, by the person=${event.isTrusted}`)
      })

      const watch = (scheduler: Scheduler): void => {
        const { options } = scheduler
        say(`watching the scheduler: started=${scheduler.started} disposed=${scheduler.disposed} busy=${!!scheduler.inFlight} held=${held(scheduler)}; ${seen()}`)
        const check = scheduler.checkNow.bind(scheduler)
        scheduler.checkNow = (...args) => {
          late.checks += 1
          const joined = !!scheduler.inFlight
          say(`check${joined ? " joins the one under way" : ""}`)
          const checked = check(...args)
          if (!joined) void checked.then((done) => say(`check ended: marked ${done.length}, held=${held(scheduler)}`))
          return checked
        }
        const find = options.findCandidates.bind(options)
        options.findCandidates = (now) => {
          try {
            const found = find(now)
            if (found instanceof Promise) return found
            const ready = found.map(({ identity, dateKey }) =>
              `${identity.split(":")[0]} done=${options.stateStore.isExecuted(identity, dateKey)} held=${(scheduler.failureBackoff.get(identity)?.nextAttemptAt ?? 0) > now.getTime()}`)
            say(`found ${found.length} [${ready.join(", ")}]; ${seen()}`)
            return found
          } catch (error) {
            say(`finding failed: ${String(error)}; ${seen()}`)
            throw error
          }
        }
        const execute = options.executeCandidates.bind(options)
        options.executeCandidates = async (found, now) => {
          say(`starting ${found.length}`)
          try {
            const started = [...(await execute(found, now))]
            say(`started ${started.length} of ${found.length}`)
            return started
          } catch (error) {
            say(`starting failed: ${String(error)}`)
            throw error
          }
        }
        const log = options.log?.bind(options)
        options.log = (level, ...args) => {
          say(`log ${level}: ${args.map(String).join(" ")}`)
          log?.(level, ...args)
        }
        const views = plugin.taskChuteViews
        if (!views) return say("no view controller")
        const make = views.createBackgroundView.bind(views)
        views.createBackgroundView = async (...args) => {
          say("view asked for")
          const session = await make(...args)
          say(`view ${session ? "made" : "not made"}`)
          if (!session) return session
          const run = session.view.runDueAmbientAiTasks.bind(session.view)
          session.view.runDueAmbientAiTasks = async (...due) => {
            const result = await run(...due)
            say(`view answered: satisfied ${result.satisfiedPaths.length}, started ${result.startedRuns.length}, waiting ${result.waiting?.length ?? 0}`)
            return result
          }
          return session
        }
      }

      let scheduler = plugin.aiTaskAmbientScheduler
      if (scheduler) watch(scheduler)
      else {
        say("the scheduler is not made yet")
        Object.defineProperty(plugin, "aiTaskAmbientScheduler", {
          configurable: true,
          get: () => scheduler,
          set: (made: Scheduler | undefined) => {
            scheduler = made
            if (made) watch(made)
          },
        })
      }

      // The note itself: when it is written and when Obsidian has read it again.
      const write = app.fileManager.processFrontMatter.bind(app.fileManager)
      app.fileManager.processFrontMatter = async (file, ...rest) => {
        if (file.path !== due) return write(file, ...rest)
        say("fields being written")
        await write(file, ...rest)
        say(`fields written; ${seen()}`)
      }
      for (const name of ["create", "modify"]) app.vault.on(name, (file) => file.path === due && say(`vault: ${name}`))
      app.metadataCache.on("changed", (file) => file.path === due && say("index: changed"))
    },
    [PLUGIN_ID, DUE] as const,
  )
}

const note = (day: string): string =>
  [
    "---", "tags:", "  - task", `target_date: "${day}"`, 'scheduled_time: "00:00"', "ai_task: true", "ai_task_host: claude", "---",
    "", "## Prompt", "", "Summarize the notes.", "",
  ].join("\n")

/** As start-at-scheduled-time.spec.ts:31 makes it. */
async function addAtOnce(page: Page): Promise<void> {
  const today = await todayKey(page)
  await page.evaluate(async ([folder, file, data]) => {
    const vault = window.app.vault as unknown as {
      getAbstractFileByPath(path: string): unknown
      createFolder(path: string): Promise<unknown>
      create(path: string, data: string): Promise<unknown>
    }
    if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder).catch(() => undefined)
    await vault.create(file, data)
  }, [TASK_FOLDER, DUE, note(today)] as const)
  await page.waitForFunction((file) => {
    const app = window.app as unknown as { metadataCache: { getCache(p: string): { frontmatter?: unknown } | null } }
    return !!app.metadataCache.getCache(file)?.frontmatter
  }, DUE)
}

/** As leave-nothing-after-background-start.spec.ts makes it. */
const addWithHelper = async (page: Page): Promise<void> => createNotes(page, { [DUE]: note(await todayKey(page)) })

for (const [name, add] of [["at its time", addAtOnce], ["opening", addWithHelper]] as const) {
  test(`where a due AI task stops: ${name}`, async ({ obsidian, home }) => {
    const { page } = obsidian
    // Not waited for, so that the steps after it come as soon as they do in the tests.
    const watching = watchScheduler(page)
    await enableAiTasks(page, writeFakeAgent(home!).cli)
    await watching
    await add(page)

    const waited = await page.evaluate(async ([id, giveUp]) => {
      const { late } = window as unknown as LateWindow
      const { taskChuteViews: views } = window.app.plugins.plugins[id] as {
        taskChuteViews: { createBackgroundView(...args: unknown[]): Promise<unknown> }
      }
      const make = views.createBackgroundView.bind(views)
      const sent = performance.now()
      return new Promise<number>((resolve) => {
        const timer = window.setTimeout(() => resolve(-1), giveUp)
        views.createBackgroundView = (...args) => {
          const made = make(...args)
          window.clearTimeout(timer)
          resolve(Math.round(performance.now() - sent))
          return made
        }
        late.focus()
      })
    }, [PLUGIN_ID, GIVE_UP_MS] as const)

    // How it ends, and that it starts once. One that does not start is told below.
    if (waited >= 0) await expect.poll(async () => (await aiRuns(page)).length).toBeGreaterThan(0).catch(() => undefined)
    await page.waitForTimeout(1_000)
    const runs = (await aiRuns(page)).map((run) => run.taskPath)
    const { verdict, lines } = await page.evaluate(() => {
      const { late } = window as unknown as LateWindow
      return { verdict: late.verdict, lines: late.lines }
    })
    const late = waited < 0 || waited > LATE_MS || runs.length !== 1
    console.log(`[late-start] ${late ? "LATE" : "ok"} | ${name} | waited ${waited} ms | runs ${runs.length} | ${verdict}`)
    if (late) for (const line of lines) console.log(`[late-start]   ${line}`)
    expect(late, verdict).toBe(false)
    expect(runs).toEqual([DUE])
  })
}
