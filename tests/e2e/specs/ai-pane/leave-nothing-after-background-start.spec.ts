import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, aiRuns, enableAiTasks, openTaskChute, readRunningTaskPaths, rowState, taskRow, todayKey } from "../../helpers/aiTask"
import { writeCountedClaude } from "../../helpers/countedClaude"
import { createNotes } from "../../helpers/vault"

// LEV-689: the TaskChute view an AI task starts in at its time is on no
// screen, so nobody would see one that was left behind.

const DUE = `${TASK_FOLDER}/Morning summary.md`
const DUE_TOO = `${TASK_FOLDER}/Inbox review.md`
const DUE_NEXT = `${TASK_FOLDER}/Meeting notes.md`

interface Watched {
  views: { isClosingOrClosed: boolean; containerEl: HTMLElement; timerService: unknown }[]
  breakNext: boolean
  left(): { made: number; open: number; listeners: number }
}
type WatchedWindow = Window & { watched: Watched }

/** AI tasks whose time has come: the next check starts them. */
async function addDue(page: Page, ...files: string[]): Promise<void> {
  const today = await todayKey(page)
  const note = [
    "---", "tags:", "  - task", `target_date: "${today}"`, 'scheduled_time: "00:00"', "ai_task: true", "ai_task_host: claude", "---",
    "", "## Prompt", "", "Summarize the notes.", "",
  ].join("\n")
  await createNotes(page, Object.fromEntries(files.map((file) => [file, note])))
}

/** Keeps every TaskChute view Obsidian makes from here on, and counts who listens to it. */
async function watchViews(page: Page): Promise<void> {
  await page.evaluate(() => {
    type Create = (leaf: unknown) => Watched["views"][number]
    type Source = { _: Record<string, unknown[]> }
    const { viewRegistry, ...app } = window.app as unknown as {
      viewRegistry: { getViewCreatorByType(type: string): Create | undefined }
      workspace: Source
      vault: Source
      metadataCache: Source
    }
    const sources = [app.workspace, app.vault, app.metadataCache]
    const listeners = () => sources.flatMap((source) => Object.values(source._)).reduce((sum, list) => sum + list.length, 0)
    const before = listeners()
    const watched: Watched = {
      views: [],
      breakNext: false,
      left: () => ({
        made: watched.views.length,
        open: watched.views.filter((view) => !view.isClosingOrClosed || view.containerEl.isConnected || view.timerService).length,
        listeners: listeners() - before,
      }),
    }
    ;(window as unknown as WatchedWindow).watched = watched
    const creatorOf = viewRegistry.getViewCreatorByType.bind(viewRegistry)
    viewRegistry.getViewCreatorByType = (type) => {
      const create = creatorOf(type)
      if (!create || type !== "taskchute-view") return create
      return (leaf) => {
        const view = create(leaf)
        watched.views.push(view)
        if (watched.breakNext) Object.assign(view, { onOpen: () => Promise.reject(new Error("The view cannot open")) })
        watched.breakNext = false
        return view
      }
    }
  })
}

const check = (page: Page) => page.evaluate(() => void window.dispatchEvent(new Event("focus")))
const startedPaths = async (page: Page) => (await aiRuns(page)).map((run) => run.taskPath).sort()

async function expectNothingLeft(page: Page, made: number): Promise<void> {
  const left = () => page.evaluate(() => (window as unknown as WatchedWindow).watched.left())
  await expect.poll(async () => (await left()).made).toBeGreaterThanOrEqual(made)
  await expect.poll(left).toMatchObject({ open: 0, listeners: 0 })
  // Nothing opens late, either.
  await page.waitForTimeout(1_500)
  expect(await left()).toMatchObject({ open: 0, listeners: 0 })
}

test.describe("Start AI tasks at their time and leave nothing behind", () => {
  test("a task whose AI is not on the computer is not left running", async ({ obsidian, home }) => {
    const { page, vaultDir } = obsidian
    await enableAiTasks(page, path.join(home!, "not-there", "claude"), "terminal")
    await addDue(page, DUE)
    await watchViews(page)

    await check(page)

    await expectNothingLeft(page, 1)
    await expect.poll(() => readRunningTaskPaths(vaultDir)).toEqual([])
    await openTaskChute(page)
    await expect.poll(() => rowState(taskRow(page, DUE))).toBe("idle")
  })

  test("an error as the view opens leaves no view, and the task starts once at most", async ({ obsidian, home }) => {
    const { page } = obsidian
    const claude = writeCountedClaude(home!)
    await enableAiTasks(page, claude.cli, "terminal")
    await addDue(page, DUE)
    await watchViews(page)

    await page.evaluate(() => {
      ;(window as unknown as WatchedWindow).watched.breakNext = true
    })
    await check(page)

    await expectNothingLeft(page, 1)
    await check(page)
    await expectNothingLeft(page, 1)
    expect(claude.starts()).toBeLessThanOrEqual(1)
    // What the broken view logs, and nothing else.
    for (const error of obsidian.errors.splice(0)) {
      expect(error).toMatch(/Failed to open view Error: The view cannot open|Failed to load tasks Error: Task list element not initialised/)
    }
  })

  test("tasks due together and one that comes due meanwhile start once each", async ({ obsidian, home }) => {
    const { page, vaultDir } = obsidian
    const claude = writeCountedClaude(home!)
    await enableAiTasks(page, claude.cli, "terminal")
    await addDue(page, DUE, DUE_TOO)
    await watchViews(page)

    await check(page)
    await check(page)
    await addDue(page, DUE_NEXT)
    await expect(async () => {
      await check(page)
      expect(await startedPaths(page)).toEqual([DUE_TOO, DUE_NEXT, DUE])
    }).toPass({ timeout: 20_000 })

    await expectNothingLeft(page, 2)
    await expect.poll(() => claude.starts()).toBe(3)
    expect(await startedPaths(page)).toEqual([DUE_TOO, DUE_NEXT, DUE])
    expect((await readRunningTaskPaths(vaultDir)).sort()).toEqual([DUE_TOO, DUE_NEXT, DUE])
  })

  test("TaskChute opened meanwhile stays open and shows the task running", async ({ obsidian, home }) => {
    const { page } = obsidian
    await enableAiTasks(page, writeCountedClaude(home!).cli, "terminal")
    await addDue(page, DUE)

    await page.evaluate(
      async ([id, command]) => {
        const { taskChuteViews: views } = window.app.plugins.plugins[id] as {
          taskChuteViews: { createBackgroundView(...args: unknown[]): Promise<unknown> }
        }
        const make = views.createBackgroundView.bind(views)
        await new Promise<void>((resolve) => {
          views.createBackgroundView = (...args) => {
            const made = make(...args)
            resolve()
            return made
          }
          window.dispatchEvent(new Event("focus"))
        })
        window.app.commands.executeCommandById(command)
      },
      [PLUGIN_ID, `${PLUGIN_ID}:open-taskchute-view`] as const,
    )

    await expect.poll(() => startedPaths(page)).toEqual([DUE])
    await page.waitForTimeout(1_000)
    await expect(page.locator(".taskchute-view-root")).toHaveCount(1)
    await expect.poll(() => rowState(taskRow(page, DUE))).toBe("running")
  })

  for (const moment of ["opening", "open", "starting the AI"] as const) {
    test(`the plugin turned off and on while the view is ${moment} starts the task once`, async ({ obsidian, home }) => {
      const { page, vaultDir } = obsidian
      const claude = writeCountedClaude(home!)
      await enableAiTasks(page, claude.cli, "terminal")
      await addDue(page, DUE)
      await watchViews(page)

      await page.evaluate(
        async ([id, when]) => {
          interface Session { view: { runDueAmbientAiTasks(...args: unknown[]): Promise<unknown> } }
          const plugins = window.app.plugins as unknown as {
            plugins: Record<string, { taskChuteViews: { createBackgroundView(...args: unknown[]): Promise<Session | null> } }>
            disablePlugin(id: string): Promise<void>
            enablePlugin(id: string): Promise<void>
          }
          const views = plugins.plugins[id].taskChuteViews
          const make = views.createBackgroundView.bind(views)
          await new Promise<void>((resolve) => {
            const offAndOn = () => void plugins.disablePlugin(id).then(() => plugins.enablePlugin(id)).then(resolve)
            views.createBackgroundView = async (...args) => {
              const making = make(...args)
              if (when === "opening") offAndOn()
              const session = await making
              if (when === "open") offAndOn()
              if (session && when === "starting the AI") {
                const run = session.view.runDueAmbientAiTasks.bind(session.view)
                session.view.runDueAmbientAiTasks = (...due) => {
                  const running = run(...due)
                  offAndOn()
                  return running
                }
              }
              return session
            }
            window.dispatchEvent(new Event("focus"))
          })
        },
        [PLUGIN_ID, moment] as const,
      )
      await enableAiTasks(page, claude.cli, "terminal")
      await expect(async () => {
        await check(page)
        expect(await startedPaths(page)).toEqual([DUE])
      }).toPass({ timeout: 20_000 })

      await expect.poll(() => claude.starts()).toBe(1)
      await expectNothingLeft(page, 1)
      expect(claude.starts()).toBe(1)
      expect(await aiRuns(page)).toEqual([{ taskPath: DUE, status: "running" }])
      expect(await readRunningTaskPaths(vaultDir)).toEqual([DUE])
    })
  }
})
