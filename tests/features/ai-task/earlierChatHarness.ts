/**
 * A daily AI task whose chat is left open over days, for LEV-726 and LEV-706:
 * the vault of renamedNoteHarness with a chat pane, a background view, the
 * check of the start times, and Obsidian closed and opened on another day.
 */
import { Notice } from 'obsidian'
import { TaskChuteViewController } from '@/app/taskchute/TaskChuteViewController'
import { createAiTaskAmbientScheduler } from '@/features/ai-task/AiTaskAmbientRuntime'
import type { ChatConversation } from '@/features/ai-task/chat/ChatConversation'
import type { AiRunRecord } from '@/features/ai-task/types'
import type { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { closeChatRun } from '@/features/goal/closeChatRun'
import { resumeChatTask } from '@/features/goal/resumeSessionTask'
import { VIEW_TYPE_AI_CHAT, VIEW_TYPE_TASKCHUTE, type TaskChutePluginLike } from '@/types'
import { flush } from './aiRunTurnsHarness'
import { Obsidian, TASKS } from './renamedNoteHarness'

export const HOUR = 60
export const DAY = 24 * HOUR
export const REPORT = `${TASKS}/Report.md`
export const TIMERS = 'TaskChute/Log/running-task.json'

export type Left = 'after the reply' | 'in the middle of a reply' | 'waiting for a permission'

const clock = (time: string) => new Date(time).toTimeString().slice(0, 5)
const nameOf = (path: string) => path.slice(TASKS.length + 1, -3)
const settled = () => new Promise((resolve) => setTimeout(resolve, 50))

export class EarlierChat {
  readonly app = new Obsidian('chat')
  views!: TaskChuteViewController
  /** The runs whose chat was brought to the front, in order. */
  readonly fronted: string[] = []
  /** The notices that stay until they are pressed, or hidden. */
  private readonly shown = new Set<{ text: string }>()
  /** What localStorage keeps of the start times. */
  private readonly kept = new Map<string, unknown>()
  private scheduler!: ReturnType<typeof createAiTaskAmbientScheduler>

  constructor() {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    jest.mocked(Notice).mockImplementation((text, duration) => {
      const notice = { text: text as string, hide: () => void this.shown.delete(notice) }
      if (duration === 0) this.shown.add(notice)
      return notice as unknown as Notice
    })
    this.ready()
  }

  end(): void {
    this.app.closeViews()
    jest.useRealTimers()
    jest.restoreAllMocks()
  }

  daily(more: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      isRoutine: true, routine_type: 'daily', routine_interval: 1, routine_enabled: true, routine_start: this.app.today, ...more,
    }
  }

  private ready(): void {
    const { app, fronted } = this
    const chats = { getViewType: () => VIEW_TYPE_AI_CHAT, openRun: (id: string) => void fronted.push(id) }
    Object.assign(app.vault.app.vault, { getFileByPath: (path: string) => app.vault.files.get(path)?.file ?? null })
    Object.assign(app.vault.app.workspace, {
      getLeavesOfType: (type: string) => type === VIEW_TYPE_AI_CHAT
        ? [{ view: chats }]
        : app.views.map((view) => ({ view: Object.assign(view, { getViewType: () => VIEW_TYPE_TASKCHUTE }) })),
      revealLeaf: async () => undefined,
      getMostRecentLeaf: () => (app.views[0] as unknown as { leaf: unknown } | undefined)?.leaf,
      createLeafInParent: () => {
        const leaf: { view?: TaskChuteView; setViewState(): Promise<void>; detach(): void } = {
          setViewState: async () => {
            const shown = [...app.views]
            leaf.view = Object.assign(await app.openView(), { getViewType: () => VIEW_TYPE_TASKCHUTE })
            app.views = shown
          },
          detach: () => void leaf.view?.onClose(),
        }
        return leaf
      },
    })
    Object.assign(app.plugin, {
      licenseManager: { isActive: () => true },
      pathManager: { ...app.plugin.pathManager, getAiLogsPath: () => '', getAiLogsMonthPath: () => '' },
      aiTaskLifecycleActive: true,
    })
    this.views = new TaskChuteViewController(app.plugin)
    Object.assign(app.plugin, { taskChuteViews: this.views })
    this.scheduler = createAiTaskAmbientScheduler({
      ...app.plugin,
      app: Object.assign(Object.create(app.vault.app as object) as object, {
        loadLocalStorage: (key: string) => this.kept.get(key) ?? null,
        saveLocalStorage: (key: string, value: unknown) => void this.kept.set(key, value),
      }),
    } as unknown as TaskChutePluginLike, this.views)
  }

  // --- what is there ---

  live(): AiRunRecord[] {
    return this.app.manager.getRuns().filter((run) => run.status === 'running')
  }

  /** The chat that is open. */
  chat(): ChatConversation {
    return this.app.manager.getConversation(this.live()[0].id)!
  }

  timers(): string[] {
    return this.app.timers()
      .map((timer) => `${nameOf(timer.taskPath)} ${timer.date.slice(8)} ${clock(timer.startTime)}`).sort()
  }

  /** What the log of each day says was done: "Report 16 09:00-09:10". */
  logged(): string[] {
    const stored = [...this.app.vault.files].filter(([path]) => /\/\d{4}-\d\d-tasks\.json$/u.test(path))
    return stored.flatMap(([, { text }]) => {
      const { taskExecutions } = JSON.parse(text) as {
        taskExecutions: Record<string, Array<{ taskPath: string; startTime: string; stopTime: string }>>
      }
      return Object.entries(taskExecutions).flatMap(([day, entries]) => entries.map(({ taskPath, startTime, stopTime }) =>
        `${nameOf(taskPath)} ${day.slice(8)} ${startTime.slice(0, 5)}-${stopTime.slice(0, 5)}`))
    }).sort()
  }

  notices(): string[] {
    return jest.mocked(Notice).mock.calls.map(([text]) => text as string)
  }

  onScreen(): string[] {
    return [...this.shown].map(({ text }) => text).sort()
  }

  /** How many messages each AI was sent. */
  prompts(): number[] {
    return this.app.agents.map((agent) => agent.prompts.length)
  }

  forget(): void {
    jest.mocked(Notice).mockClear()
    this.fronted.length = 0
  }

  // --- what happens ---

  /** The AI at work does what it is left with. */
  async leave(left: Left): Promise<void> {
    const agent = this.app.agents[this.app.agents.length - 1]
    if (left === 'after the reply') {
      agent.say('Here it is.')
      agent.finish()
    } else if (left === 'waiting for a permission') {
      void agent.events.onPermission(
        { sessionId: 's', toolCall: { toolCallId: 't', title: 'Write' }, options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }] },
        new AbortController().signal,
      )
    }
    await flush()
  }

  async startAndLeave(left: Left = 'after the reply', path = REPORT): Promise<AiRunRecord> {
    await this.app.openView()
    await this.app.play(path)
    await this.leave(left)
    return this.live()[0]
  }

  /** The list is opened again on the next day; the AI goes on. */
  async nextDay(minutes = DAY): Promise<void> {
    this.app.wait(minutes)
    this.app.closeViews()
    await this.app.openView()
    this.forget()
  }

  /** Obsidian closes, and opens `minutes` later. */
  async reopen(minutes = DAY): Promise<void> {
    this.app.closeViews()
    this.app.manager.prepareForRendererReload()
    this.app.wait(minutes)
    await this.app.reload({ crash: true, view: false })
    this.ready()
    await this.app.openView()
    this.forget()
  }

  /** × on the chat. */
  async close(run: AiRunRecord): Promise<void> {
    await closeChatRun(this.app.plugin, run.id)
    await settled()
  }

  /** "Go on" in the chat that Obsidian closing cut off. */
  async goOn(): Promise<string> {
    const [cutOff] = this.app.manager.getRuns()
    const { host, sessionId, taskName: title, taskPath } = cutOff
    const run = await resumeChatTask(this.app.plugin, { host: host as never, sessionId: sessionId!, cwd: '/vault', title, taskPath })
    this.app.manager.releaseRun(cutOff.id)
    await flush()
    return run!
  }

  /** The check of every minute, which keeps what it did today. */
  async check(): Promise<void> {
    await this.scheduler.checkNow(new Date())
    await flush()
    await settled()
  }
}
