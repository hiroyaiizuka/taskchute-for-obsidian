import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { PLUGIN_ID, enableAiTasks } from "./aiTask"
import { makeBot } from "./bots"
import type { FakeAgent } from "./fakeAgent"
import { NoonClock } from "./noonClock"

/** When the schedule is due, in minutes after noon: no schedule of a new Bot is near. */
export const DUE = 30
export const TASK_NAME = "Tidy up"
export const TASK_PROMPT = "Tidy up the notes of the course."

interface Bots {
  store: {
    loaded: boolean
    bots: { id: string }[]
    addJob(bot: unknown, job: Record<string, unknown>): Promise<{ id: string }>
  }
  runner: {
    isTicking: boolean
    machineId: string | null
    taskState(botId: string, jobId: string): { status: "running" | "waiting" } | null
  }
}

/** A Bot with one schedule that does the work, seen once a minute before its time. */
export class BotTask {
  private constructor(
    private readonly page: Page,
    readonly clock: NoonClock,
    readonly botId: string,
    readonly jobId: string,
  ) {}

  static async make(page: Page, agent: FakeAgent, permission: "manual" | "auto"): Promise<BotTask> {
    const clock = new NoonClock()
    await clock.set(page)
    await enableAiTasks(page, agent.cli)
    await makeBot(page)
    const { botId, jobId } = await page.evaluate(
      async ({ id, job }) => {
        const { store } = (window.app.plugins.plugins[id] as { bots: Bots }).bots
        const [bot] = store.bots
        const made = await store.addJob(bot, { ...job, days: [new Date().getDay()] })
        return { botId: bot.id, jobId: made.id }
      },
      {
        id: PLUGIN_ID,
        job: { name: TASK_NAME, prompt: TASK_PROMPT, on: true, times: [`12:${DUE}`], kind: "ai-task", aiHost: "claude", aiPermission: permission },
      },
    )
    const task = new BotTask(page, clock, botId, jobId)
    await task.look()
    await task.lookAt(DUE - 1)
    return task
  }

  /** The clock goes to so many minutes after noon, and the plugin looks for what is due. */
  async lookAt(minutes: number): Promise<"running" | "waiting" | null> {
    await this.clock.set(this.page, { minutes })
    return this.look()
  }

  /**
   * Has the plugin look for what is due, as it does each minute and when the
   * window gets focus. What it starts is at work by the time this returns.
   */
  async look(): Promise<"running" | "waiting" | null> {
    await this.page.evaluate(async (id) => {
      const { store, runner } = (window.app.plugins.plugins[id] as { bots: Bots }).bots
      const until = async (isSo: () => boolean) => {
        while (!isSo()) await new Promise((resolve) => setTimeout(resolve, 20))
      }
      await until(() => store.loaded && runner.machineId !== null && !runner.isTicking)
      window.dispatchEvent(new Event("focus"))
      await until(() => !runner.isTicking)
    }, PLUGIN_ID)
    return this.state()
  }

  /** What the schedule is at; null when it is not at work. */
  async state(): Promise<"running" | "waiting" | null> {
    return this.page.evaluate(
      ({ id, botId, jobId }) => (window.app.plugins.plugins[id] as { bots: Bots }).bots.runner.taskState(botId, jobId)?.status ?? null,
      { id: PLUGIN_ID, botId: this.botId, jobId: this.jobId },
    )
  }
}

/** How each time of the schedule went, as the notes of its runs say. */
export function taskRuns(vaultDir: string): string[] {
  const folder = path.join(vaultDir, "TaskChute/AI/Bots/Course site/runs")
  if (!fs.existsSync(folder)) return []
  return fs.readdirSync(folder).map((file) => /^status: (.+)$/m.exec(fs.readFileSync(path.join(folder, file), "utf8"))?.[1] ?? "")
}

/** How many chats were begun with the agent. */
export const chatsBegun = (agent: FakeAgent): number => agent.received().filter(({ method }) => method === "session/new").length

/** The permission mode the agent was in as it got each message. */
export const modesOfMessages = (agent: FakeAgent): unknown[] =>
  agent.received().flatMap(({ method, params }) => (method === "prompt-mode" ? [params.mode] : []))
