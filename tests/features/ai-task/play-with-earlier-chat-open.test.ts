/**
 * ▶ on today's row of a daily AI task whose chat of an earlier day was left
 * open (LEV-726). The numbers are those of the lines the change is held to.
 */
import { Notice } from 'obsidian'
import { TaskChuteViewController } from '@/app/taskchute/TaskChuteViewController'
import { createAiTaskAmbientScheduler } from '@/features/ai-task/AiTaskAmbientRuntime'
import type { AiRunRecord } from '@/features/ai-task/types'
import type { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { closeChatRun } from '@/features/goal/closeChatRun'
import { resumeChatTask } from '@/features/goal/resumeSessionTask'
import { VIEW_TYPE_AI_CHAT, VIEW_TYPE_TASKCHUTE, type TaskChutePluginLike } from '@/types'
import { setObsidianLanguage } from '@tests/utils/locale'
import { flush } from './aiRunTurnsHarness'
import { Obsidian, TASKS } from './renamedNoteHarness'

const HOUR = 60
const DAY = 24 * HOUR
const REPORT = `${TASKS}/Report.md`
const WRITE = `${TASKS}/Write.md`
const TIMERS = 'TaskChute/Log/running-task.json'
const NOT_STARTED =
  '"Report" was not started. Its chat from an earlier day is still open. If you are done with it, close it with × and press ▶ again.'

let app: Obsidian
let views: TaskChuteViewController
/** The runs whose chat was brought to the front, in order. */
let fronted: string[]

beforeEach(() => {
  app = new Obsidian('chat')
  fronted = []
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  ready()
  app.aiTask('Report', 'tc-report', daily())
})

afterEach(() => {
  setObsidianLanguage('en')
  app.closeViews()
  jest.useRealTimers()
  jest.restoreAllMocks()
})

const daily = () => ({
  isRoutine: true, routine_type: 'daily', routine_interval: 1, routine_enabled: true, routine_start: app.today,
})

function ready(): void {
  const chats = { getViewType: () => VIEW_TYPE_AI_CHAT, openRun: (id: string) => void fronted.push(id) }
  Object.assign(app.vault.app.vault, { getFileByPath: (path: string) => app.vault.files.get(path)?.file ?? null })
  Object.assign(app.vault.app.workspace, {
    getLeavesOfType: (type: string) => type === VIEW_TYPE_AI_CHAT
      ? [{ view: chats }]
      : app.views.map((view) => ({ view: Object.assign(view, { getViewType: () => VIEW_TYPE_TASKCHUTE }) })),
    revealLeaf: async () => undefined,
    getMostRecentLeaf: () => (app.views[0] as unknown as { leaf: unknown }).leaf,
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
  views = new TaskChuteViewController(app.plugin)
  Object.assign(app.plugin, { taskChuteViews: views })
}

const live = () => app.manager.getRuns().filter((run) => run.status === 'running')
const clock = (time: string) => new Date(time).toTimeString().slice(0, 5)
const timers = () => app.timers()
  .map((timer) => `${timer.taskPath.slice(TASKS.length + 1, -3)} ${timer.date.slice(8)} ${clock(timer.startTime)}`).sort()
const notices = () => jest.mocked(Notice).mock.calls.map(([text]) => text as string)
const files = () => Object.fromEntries([...app.vault.files].map(([path, { text }]) => [path, text]))
const prompts = () => app.agents.map((agent) => agent.prompts.length)

function forget(): void {
  jest.mocked(Notice).mockClear()
  fronted.length = 0
}

type Left = 'after the reply' | 'in the middle of a reply' | 'waiting for a permission'

async function startAndLeave(left: Left = 'after the reply', path = REPORT): Promise<AiRunRecord> {
  await app.openView()
  await app.play(path)
  const [agent] = app.agents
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
  return live()[0]
}

async function nextDay(): Promise<void> {
  app.wait(DAY)
  app.closeViews()
  await app.openView()
  forget()
}

async function close(run: AiRunRecord): Promise<void> {
  await closeChatRun(app.plugin, run.id)
  await new Promise((resolve) => setTimeout(resolve, 50))
}

/** Obsidian closes, and opens on the next day. */
async function reopenNextDay(): Promise<void> {
  app.closeViews()
  app.manager.prepareForRendererReload()
  app.wait(DAY)
  await app.reload({ crash: true, view: false })
  ready()
  await app.openView()
  forget()
}

/** The check of every minute, which keeps what it did today. */
function schedule(): () => Promise<void> {
  const kept = new Map<string, unknown>()
  const scheduler = createAiTaskAmbientScheduler({
    ...app.plugin,
    app: Object.assign(Object.create(app.vault.app as object) as object, {
      loadLocalStorage: (key: string) => kept.get(key) ?? null,
      saveLocalStorage: (key: string, value: unknown) => void kept.set(key, value),
    }),
  } as unknown as TaskChutePluginLike, views)
  return async () => {
    await scheduler.checkNow(new Date())
    await flush()
  }
}

describe('▶ today while the chat of an earlier day is open', () => {
  test.each<[Left]>([['after the reply'], ['in the middle of a reply'], ['waiting for a permission']])(
    '1. left %s: nothing is timed or saved, a notice says so, and that chat comes to the front', async (left) => {
      const earlier = await startAndLeave(left)
      await nextDay()
      const before = { files: files(), prompts: prompts(), row: { ...app.row(REPORT) } }
      await app.play(REPORT)

      expect(timers()).toEqual(['Report 16 09:00'])
      expect(app.states()).toEqual({ Report: 'idle' })
      expect(notices()).toEqual([NOT_STARTED])
      expect(jest.mocked(Notice).mock.calls[0][1]).toBe(10_000)
      expect(fronted).toEqual([earlier.id])
      expect(prompts()).toEqual(before.prompts)
      expect(live().map(({ id }) => id)).toEqual([earlier.id])
      expect(files()).toEqual(before.files)
      expect(app.row(REPORT)).toEqual(before.row)
    })

  test('1. from the list of the day before, still on screen: the same', async () => {
    const earlier = await startAndLeave()
    const copy = await app.duplicate(REPORT)
    app.wait(DAY)
    forget()
    await app.views[0].startInstance(copy)
    await flush()
    expect(timers()).toEqual(['Report 16 09:00'])
    expect(copy.state).toBe('idle')
    expect(notices()).toEqual([NOT_STARTED])
    expect(fronted).toEqual([earlier.id])
  })

  test('1. with the timers unreadable: the same, by the day the AI started', async () => {
    await startAndLeave()
    await nextDay()
    app.vault.files.get(TIMERS)!.text = '{'
    await app.play(REPORT)
    expect(app.states()).toEqual({ Report: 'idle' })
    expect(notices()).toEqual([NOT_STARTED])
  })

  test('1. cut off by a restart and gone on with today: the same, as its timer is of the day before', async () => {
    const { host, sessionId, taskName: title, taskPath } = await startAndLeave()
    await reopenNextDay()
    const [cutOff] = app.manager.getRuns()
    const goneOnWith = await resumeChatTask(app.plugin, { host: host as never, sessionId: sessionId!, cwd: '/vault', title, taskPath })
    app.manager.releaseRun(cutOff.id)
    await flush()
    forget()
    await app.play(REPORT)
    expect(live().map(({ id }) => id)).toEqual([goneOnWith])
    expect(timers()).toEqual(['Report 16 09:00'])
    expect(app.states()).toEqual({ Report: 'idle' })
    expect(notices()).toEqual([NOT_STARTED])
    expect(fronted).toEqual([goneOnWith])
  })

  test('1. in Japanese', async () => {
    await startAndLeave()
    await nextDay()
    setObsidianLanguage('ja')
    await app.play(REPORT)
    expect(notices()).toEqual([
      '「Report」は始めていません。前の日の会話が開いたままです。終わっていたら × で閉じて、もう一度 ▶ を押してください。',
    ])
  })

  test('2. × on that chat, then ▶: the AI of today starts and is sent its prompt once', async () => {
    const earlier = await startAndLeave()
    await nextDay()
    await app.play(REPORT)
    await close(earlier)
    expect(timers()).toEqual([])
    forget()
    await app.play(REPORT)
    expect(timers()).toEqual(['Report 17 09:00'])
    expect(prompts()).toEqual([1, 1])
    expect(live()).toHaveLength(1)
    expect(live()[0].id).not.toBe(earlier.id)
    expect(fronted).toEqual([live()[0].id])
    expect(notices()).not.toContain(NOT_STARTED)
  })
})

describe('what stays as it was', () => {
  test('3. a second row of the same day shares the AI, and is timed', async () => {
    await startAndLeave()
    app.wait(30)
    const copy = await app.duplicate(REPORT)
    forget()
    await app.views[0].startInstance(copy)
    await flush()
    expect(timers()).toEqual(['Report 16 09:00', 'Report 16 09:30'])
    expect(prompts()).toEqual([1])
    expect(notices()).not.toContain(NOT_STARTED)
  })

  test('3. and so it does beside a timer of an earlier day that has the id of today’s row', async () => {
    await startAndLeave()
    const [today] = app.timers()
    app.vault.put(TIMERS, JSON.stringify([
      { ...today, date: '2026-12-15', startTime: new Date(2026, 11, 15, 9).toISOString() }, today,
    ]))
    const copy = await app.duplicate(REPORT)
    forget()
    await app.views[0].startInstance(copy)
    await flush()
    expect(copy.state).toBe('running')
    expect(notices()).not.toContain(NOT_STARTED)
  })

  test('3. `start-ai` answers that it is running, and says and times nothing', async () => {
    await startAndLeave()
    await nextDay()
    expect(await app.views[0].startAiTaskForRequest('tc-report')).toBe('already-running')
    await flush()
    expect(timers()).toEqual(['Report 16 09:00'])
    expect(notices()).toEqual([])
    expect(fronted).toEqual([])
  })

  test('3. the start at a set time passes that day over as before, and says nothing', async () => {
    app.aiTask('Report', 'tc-report', { ...daily(), scheduled_time: '08:30' })
    await startAndLeave()
    await nextDay()
    const check = schedule()
    await check()
    expect(timers()).toEqual(['Report 16 09:00'])
    expect(prompts()).toEqual([1])
    expect(notices()).toEqual([])

    await close(live()[0])
    await check()
    expect(prompts()).toEqual([1])
    expect(timers()).toEqual([])

    app.wait(DAY)
    await check()
    expect(prompts()).toEqual([1, 1])
  })

  test.each(['■', '×'])('3. ended with %s on its day: ▶ starts the AI of today', async (how) => {
    const earlier = await startAndLeave()
    app.wait(HOUR)
    if (how === '■') await app.stop(REPORT)
    else await close(earlier)
    await new Promise((resolve) => setTimeout(resolve, 50))
    await nextDay()
    await app.play(REPORT)
    expect(timers()).toEqual(['Report 17 10:00'])
    expect(prompts()).toEqual([1, 1])
    expect(notices()).not.toContain(NOT_STARTED)
  })

  test('3. Obsidian closed in between: ▶ starts the AI of today', async () => {
    await startAndLeave()
    await reopenNextDay()
    await app.play(REPORT)
    expect(timers()).toEqual(['Report 16 09:00', 'Report 17 09:00'])
    expect(prompts()).toEqual([1])
    expect(notices()).not.toContain(NOT_STARTED)
  })

  test('3. on the list of a later day, ▶ is refused for that', async () => {
    await startAndLeave()
    await nextDay()
    const tomorrow = await app.openView(new Date(2026, 11, 18))
    await app.play(REPORT, tomorrow)
    expect(timers()).toEqual(['Report 16 09:00'])
    expect(notices()).toEqual(['Cannot start a future task.'])
  })
})

describe('the human task an AI is linked to', () => {
  test('4. ▶ times the human task only, and the notice about its AI comes once', async () => {
    app.humanRoutine('Write', 'tc-write')
    app.linkedRoutine('Report', 'tc-report', 'Write')
    const earlier = await startAndLeave('after the reply', WRITE)
    await nextDay()
    await app.play(WRITE)
    expect(timers()).toEqual(['Report 16 09:00', 'Write 16 09:00', 'Write 17 09:00'])
    expect(app.states()).toEqual({ Report: 'idle', Write: 'running' })
    expect(notices().filter((text) => text === NOT_STARTED)).toHaveLength(1)
    expect(fronted).toEqual([earlier.id])
    expect(prompts()).toEqual([1])

    // Told to, the person closes that chat and starts the AI: the pair is one again.
    await close(earlier)
    await app.play(REPORT)
    expect(app.states()).toEqual({ Report: 'running', Write: 'running' })
    expect(prompts()).toEqual([1, 1])
    await app.stop(WRITE)
    expect(app.states()).toEqual({ Report: 'done', Write: 'done' })
  })
})
