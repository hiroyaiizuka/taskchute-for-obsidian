/**
 * The timer of an AI task goes on when Obsidian closes, as that of any other
 * task does (LEV-540). It ends with ■, with the ■ of the human task it is
 * linked to, or with the × of its chat.
 */
import { Notice } from 'obsidian'
import { TaskChuteViewController } from '@/app/taskchute/TaskChuteViewController'
import { createAiTaskAmbientScheduler } from '@/features/ai-task/AiTaskAmbientRuntime'
import { AiRequestHandler, type AiRequestHost } from '@/features/ai-task/uri/AiRequestHandler'
import { createAiRequestHost } from '@/features/ai-task/uri/aiRequestHost'
import type { AiRunRecord } from '@/features/ai-task/types'
import { changeTaskTimer } from '@/features/core/services/changeTaskTimer'
import type { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { closeChatRun } from '@/features/goal/closeChatRun'
import { resumeChatTask } from '@/features/goal/resumeSessionTask'
import { watchSessionTaskEnds } from '@/features/goal/sessionTaskEnd'
import { VIEW_TYPE_TASKCHUTE, type TaskChutePluginLike, type TaskInstance } from '@/types'
import { flush } from './aiRunTurnsHarness'
import { FakeAcpClient } from './chat/fakeAcpClient'
import { Obsidian, TASKS } from './renamedNoteHarness'

const HOUR = 60
const DAY = 24 * HOUR
const REPORT = `${TASKS}/Report.md`
const WRITE = `${TASKS}/Write.md`
const RENAMED = `${TASKS}/Renamed.md`
const REVIEW = `${TASKS}/Review.md`

let app: Obsidian
/** Of this device: it outlives the window. */
let localStorage: Map<string, unknown>
/** The views on no screen: how many were made, and how many are still there. */
let offScreen: { made: number; open: number }

beforeEach(() => {
  app = new Obsidian('chat')
  localStorage = new Map()
  offScreen = { made: 0, open: 0 }
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  ready()
})

afterEach(() => {
  app.closeViews()
  jest.useRealTimers()
  jest.restoreAllMocks()
})

/** The stand-in for ItemView has none. */
const typed = (view: TaskChuteView) => Object.assign(view, { getViewType: () => VIEW_TYPE_TASKCHUTE })

/** The plugin as main.ts sets it up in a new window. */
function ready(): void {
  const { app: vaultApp } = app.vault
  Object.assign(vaultApp.vault, { getFileByPath: (path: string) => app.vault.files.get(path)?.file ?? null })
  Object.assign(vaultApp.workspace, {
    getLeavesOfType: () => app.views.map((view) => ({ view: typed(view) })),
    getMostRecentLeaf: () => null,
    createLeafInParent: () => {
      const leaf: { view?: TaskChuteView; setViewState(): Promise<void>; detach(): void } = {
        setViewState: async () => {
          const shown = [...app.views]
          leaf.view = typed(await app.openView())
          app.views = shown
          offScreen.made += 1
          offScreen.open += 1
        },
        detach: () => {
          offScreen.open -= 1
          void leaf.view?.onClose()
        },
      }
      return leaf
    },
  })
  Object.assign(app.plugin, {
    licenseManager: { isActive: () => true },
    pathManager: { ...app.plugin.pathManager, getAiLogsPath: () => '', getAiLogsMonthPath: () => '' },
    taskChuteViews: new TaskChuteViewController(app.plugin),
    aiTaskLifecycleActive: true,
  })
  watchSessionTaskEnds(app.plugin)
}

const views = () => (app.plugin as unknown as { taskChuteViews: TaskChuteViewController }).taskChuteViews

/** Obsidian closes, or is killed, and is opened again after so many minutes. */
async function reopen(minutes: number, { killed = false, loseAiRuns = false, showing = new Date() } = {}): Promise<void> {
  app.closeViews()
  if (!killed) app.manager.prepareForRendererReload()
  app.wait(minutes)
  await app.reload({ crash: true, loseAiRuns, view: false })
  ready()
  await app.openView(minutes >= DAY ? new Date() : showing)
  await flush()
}

const daily = () => ({
  isRoutine: true, routine_type: 'daily', routine_interval: 1, routine_enabled: true, routine_start: app.today,
})

async function startReport(more: Record<string, unknown> = {}): Promise<void> {
  app.aiTask('Report', 'tc-report', more)
  await app.openView()
  await app.play(REPORT)
}

/** A human task and the AI linked to it, both timed. */
async function startPair(): Promise<void> {
  app.humanRoutine('Write', 'tc-write')
  app.linkedRoutine('Review', 'tc-review', 'Write')
  await app.openView()
  await app.play(WRITE)
}

async function answered(): Promise<void> {
  app.agents[app.agents.length - 1].say('Here it is.')
  app.agents[app.agents.length - 1].finish()
  await flush()
}

/** A copy of the row with a timer of its own. */
async function timeACopy(path = REPORT): Promise<TaskInstance> {
  const copy = await app.duplicate(path)
  await app.views[0].startInstance(copy)
  await flush()
  return copy
}

/** The start of the row's timer, set to later by hand. */
async function startedLater(minutes: number, path = REPORT): Promise<void> {
  const row = app.row(path)
  const previous = { ...row }
  row.startTime = new Date(row.startTime!.getTime() + minutes * 60_000)
  await app.views[0].saveRunningTasksState(row, previous)
}

/** Yesterday's AI is still at work here, and only the timer of today is made: on another device. */
function startOnlyTodaysTimer(time: string): Promise<void> {
  return app.startElsewhere(REPORT, app.views[0], new Date(`${app.today}T${time}`))
}

const clock = (time: string | number) => new Date(time).toTimeString().slice(0, 5)
const nameOf = (path: string) => path.slice(TASKS.length + 1, -3)
/** The running timers: whose, of which day, since when. */
const timers = () => app.timers().map((timer) => `${nameOf(timer.taskPath)} ${timer.date.slice(8)} ${clock(timer.startTime)}`).sort()
const logged = (day = app.today) => app.log(day).map((entry) => `${nameOf(entry.taskPath)} ${Math.floor(entry.durationSec / 60)}`).sort()
const live = () => app.manager.getRuns().filter((run) => run.status === 'running')

function cutOff(path = REPORT): AiRunRecord {
  const found = app.manager.getRuns().filter((run) => run.status === 'interrupted' && run.taskPath === path)
  expect(found).toHaveLength(1)
  return found[0]
}

/** "Continue" on a cut-off chat, as the chat view does it. */
async function goOn(record = cutOff()): Promise<AiRunRecord | undefined> {
  const runId = await resumeChatTask(app.plugin, {
    host: record.host as never, sessionId: record.sessionId ?? 'session-1', cwd: '/vault', title: record.taskName, taskPath: record.taskPath,
  })
  if (runId) app.manager.releaseRun(record.id)
  await flush()
  return runId ? app.manager.getRun(runId) : undefined
}

async function closeChat(record: AiRunRecord): Promise<void> {
  await closeChatRun(app.plugin, record.id)
  await flush()
}

async function ask(params: Record<string, string>, more: Partial<AiRequestHost> = {}) {
  const handler = new AiRequestHandler({ ...createAiRequestHost(app.plugin, views()), unavailableReason: () => null, ...more })
  const answer = await handler.handle({ requestId: 'request', ...params })
  await flush()
  return answer
}

const scheduler = () => createAiTaskAmbientScheduler({
  ...app.plugin,
  app: Object.assign(Object.create(app.vault.app as object) as object, {
    loadLocalStorage: (key: string) => localStorage.get(key),
    saveLocalStorage: (key: string, value: unknown) => void localStorage.set(key, JSON.parse(JSON.stringify(value))),
  }),
} as unknown as TaskChutePluginLike, views())

describe('Obsidian closes while an AI task is timed', () => {
  test.each([
    ['while it answers, and reloads', false, 0, false],
    ['while it answers, for three hours', false, 180, false],
    ['with the chat left open after the answer, and reloads', true, 0, false],
    ['with the chat left open after the answer, for three hours', true, 180, false],
    ['killed', true, 180, true],
  ])('%s: the timer goes on from its start', async (_when, hasAnswer, minutes, killed) => {
    await startReport()
    if (hasAnswer) await answered()
    app.wait(40)
    await reopen(minutes, { killed })
    expect(timers()).toEqual(['Report 16 09:00'])
    expect(app.states()).toEqual({ Report: 'running' })
    expect(logged()).toEqual([])
    expect(cutOff().status).toBe('interrupted')

    await app.stop(REPORT)
    expect(timers()).toEqual([])
    expect(logged()).toEqual([`Report ${40 + minutes}`])
  })

  test('a linked human task and its AI are both still timed, and the human ■ ends both', async () => {
    await startPair()
    app.wait(40)
    await reopen(60)
    expect(timers()).toEqual(['Review 16 09:00', 'Write 16 09:00'])
    expect(logged()).toEqual([])

    await app.stop(WRITE)
    expect(timers()).toEqual([])
    expect(logged()).toEqual(['Review 100', 'Write 100'])
  })

  test.each([
    ['before', true, false],
    ['before, and its chat gone on with', true, true],
    ['after', false, false],
    ['after, and its chat gone on with', false, true],
  ])('the human task renamed %s: its ■ ends both', async (_when, isBefore, goesOn) => {
    await startPair()
    app.wait(40)
    if (isBefore) await app.vault.rename(WRITE, RENAMED)
    await reopen(20)
    if (!isBefore) await app.vault.rename(WRITE, RENAMED)
    if (goesOn) expect((await goOn(cutOff(REVIEW)))?.status).toBe('running')
    app.wait(10)

    await app.stop(RENAMED)
    expect(timers()).toEqual([])
    expect(logged()).toEqual(['Renamed 70', 'Review 70'])
    expect(live()).toEqual([])
  })

  test('the human task renamed beside older chats of its AI: its ■ ends the AI at work now', async () => {
    await startPair()
    app.wait(10)
    await reopen(10)
    await app.stop(WRITE)
    app.wait(10)
    await app.play(WRITE)
    expect(live()).toHaveLength(1)
    cutOff(REVIEW)
    await app.vault.rename(WRITE, RENAMED)
    app.wait(10)
    await reopen(10)
    await goOn(app.manager.getRuns().filter((run) => run.status === 'interrupted').sort((a, b) => b.startedAt - a.startedAt)[0])
    await app.stop(RENAMED)
    expect(timers()).toEqual([])
    expect(live()).toEqual([])
  })

  test('an older chat saved without its row is not taken for the AI getting ready as the human task is renamed', async () => {
    await startPair()
    live()[0].instanceId = undefined
    app.wait(10)
    await reopen(10)
    await app.stop(WRITE)
    const { vault } = app.vault.app
    const read = vault.cachedRead.bind(vault)
    let goOnReading: () => void = () => undefined
    const held = new Promise<void>((resolve) => (goOnReading = resolve))
    jest.spyOn(vault, 'cachedRead').mockImplementation(async (file) => {
      await held
      return read(file)
    })
    const starting = app.play(WRITE)
    await flush()
    await app.vault.rename(WRITE, RENAMED)
    expect(live()).toEqual([])
    goOnReading()
    await starting
    await flush()
    expect(live()).toHaveLength(1)
    app.wait(10)
    await reopen(10)

    await app.stop(RENAMED)
    expect(timers()).toEqual([])
  })

  test('and so they are when no list was open as they started', async () => {
    app.humanRoutine('Write', 'tc-write')
    app.linkedRoutine('Review', 'tc-review', 'Write')
    const { file } = app.vault.files.get(WRITE)!
    expect(await changeTaskTimer(views(), file, { kind: 'start' })).toBe('changed')
    await flush()
    expect(offScreen).toEqual({ made: 1, open: 0 })
    expect(live()).toHaveLength(1)
    app.wait(40)
    await reopen(20)
    expect(timers()).toEqual(['Review 16 09:00', 'Write 16 09:00'])

    await app.stop(WRITE)
    expect(timers()).toEqual([])
    expect(logged()).toEqual(['Review 60', 'Write 60'])
  })

  test('its chats forgotten, the timer goes on and ■ ends it', async () => {
    await startReport()
    app.wait(40)
    await reopen(20, { killed: true, loseAiRuns: true })
    expect(app.manager.getRuns()).toEqual([])
    expect(app.states()).toEqual({ Report: 'running' })
    await app.stop(REPORT)
    expect(logged()).toEqual(['Report 60'])
  })

  test('opened the next day, the timer stays on the day it began', async () => {
    const [first, date] = [app.today, new Date()]
    await startReport(daily())
    app.wait(40)
    await reopen(DAY)
    expect(app.states()).toEqual({ Report: 'idle' })
    const yesterday = await app.openView(date)
    expect(app.states(yesterday)).toEqual({ Report: 'running' })
    expect(timers()).toEqual(['Report 16 09:00'])

    await app.stop(REPORT, yesterday)
    expect(logged(first)).toEqual([`Report ${DAY + 40}`])
    expect(logged()).toEqual([])
  })

  test('a goal or project session’s timer goes on too, and still ends with its AI', async () => {
    await startReport()
    live()[0].endsWithProcess = true
    app.wait(40)
    await reopen(20)
    expect(timers()).toEqual(['Report 16 09:00'])
    const next = await goOn()
    expect(next?.endsWithProcess).toBe(true)
    app.wait(10)
    app.manager.stopRun(next!.id)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(timers()).toEqual([])
    expect(logged()).toEqual(['Report 70'])
  })
})

describe('AI tasks with a start time', () => {
  const at0830 = () => ({ ...daily(), scheduled_time: '08:30' })

  test('reloaded between two starts, the first is not started again and the others start once', async () => {
    for (const name of ['A', 'B', 'C']) app.aiTask(name, `tc-${name}`, at0830())
    const { vault } = app.vault.app
    const { cachedRead } = vault
    let isStuck = true
    vault.cachedRead = async (file) => (isStuck && file.path.endsWith('/B.md') ? new Promise<string>(() => undefined) : cachedRead(file))
    void scheduler().checkNow(new Date())
    await new Promise((resolve) => setTimeout(resolve, 350))
    expect(timers()).toEqual(['A 16 09:00'])

    isStuck = false
    await reopen(10)
    await scheduler().checkNow(new Date())
    await scheduler().checkNow(new Date())
    await flush()
    expect(timers()).toEqual(['A 16 09:00', 'B 16 09:10', 'C 16 09:10'])
    expect(live().map((run) => nameOf(run.taskPath)).sort()).toEqual(['B', 'C'])
  })

  test('yesterday’s timer left on does not hold back today’s start, unless its chat was gone on with', async () => {
    for (const name of ['A', 'B']) app.aiTask(name, `tc-${name}`, at0830())
    await scheduler().checkNow(new Date())
    app.wait(22 * HOUR)
    await reopen(0)
    expect((await goOn(cutOff(`${TASKS}/B.md`)))?.status).toBe('running')
    app.wait(2 * HOUR)
    await scheduler().checkNow(new Date())
    await flush()
    expect(timers()).toEqual(['A 16 09:00', 'A 17 09:00', 'B 16 09:00'])
  })

  test('Stop during startup keeps yesterday’s resumed chat when the waiting message is removed', async () => {
    app.aiTask('Report', 'tc-report', at0830())
    await app.openView()
    await scheduler().checkNow(new Date())
    await flush()
    app.wait(10)
    await answered()
    await reopen(10)

    jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementationOnce(() => new Promise(() => undefined))
    await goOn()
    const [run] = live()
    const chat = app.manager.getConversation(run.id)!
    chat.send({ text: 'And the rest?', attachments: [] })
    app.wait(22 * HOUR)
    app.closeViews()
    await app.openView()
    chat.stopReply()
    chat.unqueue(chat.queue[0].id)
    await flush()
    expect(chat.queue).toHaveLength(0)

    app.wait(2 * HOUR)
    await scheduler().checkNow(new Date())
    await flush()
    expect(live().map(({ id }) => id)).toEqual([run.id])
    expect(timers()).toEqual(['Report 16 09:00'])
    expect(app.agents.filter(({ stopped }) => !stopped)).toHaveLength(0)
  })

  // LEV-689 starts them in a view on no screen, which closes right after.
  test.each([['reloaded', 0, false], ['closed for three hours', 180, false], ['killed', 180, true]])('%s with no list open: not started again, and × ends the timer', async (_how, minutes, killed) => {
    app.aiTask('Report', 'tc-report', at0830())
    await scheduler().checkNow(new Date())
    expect(offScreen).toEqual({ made: 1, open: 0 })
    expect(live()).toHaveLength(1)
    app.wait(40)
    // What was noted down as started today may be lost with a killed Obsidian.
    if (killed) localStorage.clear()
    await reopen(minutes, { killed })
    app.closeViews()
    await scheduler().checkNow(new Date())
    expect(timers()).toEqual(['Report 16 09:00'])
    expect(live()).toEqual([])

    await closeChat(cutOff())
    expect(timers()).toEqual([])
    expect(logged()).toEqual([`Report ${40 + minutes}`])
    expect(offScreen.open).toBe(0)
  })

  test('a copy of the plugin that goes as it starts one leaves the timer of a cut-off one alone', async () => {
    app.aiTask('Report', 'tc-report', at0830())
    await scheduler().checkNow(new Date())
    app.wait(40)
    await reopen(20)
    app.aiTask('Next', 'tc-next', at0830())
    const { plugin, manager } = app
    const prepareRun = manager.prepareRun.bind(manager)
    const startPreparedRun = jest.spyOn(manager, 'startPreparedRun')
    const saved: string[][] = []
    const goes = () => Object.assign(plugin, { aiTaskLifecycleActive: false })
    jest.spyOn(manager, 'prepareRun').mockImplementationOnce(async (...args) => {
      const prepared = await prepareRun(...args)
      goes()
      return prepared
    })
    await scheduler().checkNow(new Date())
    expect(timers()).toEqual(['Report 16 09:00'])

    // Later still: its timer is in the file by then.
    Object.assign(plugin, { aiTaskLifecycleActive: true })
    app.vault.onWrite = () => queueMicrotask(() => {
      if (timers().length < 2) return
      saved.push(timers())
      goes()
    })
    await scheduler().checkNow(new Date())
    expect(saved[0]).toEqual(['Next 16 10:00', 'Report 16 09:00'])
    expect(timers()).toEqual(['Report 16 09:00'])
    expect(startPreparedRun).not.toHaveBeenCalled()

    app.vault.onWrite = () => undefined
    app.plugin = { ...plugin }
    ready()
    await scheduler().checkNow(new Date())
    await scheduler().checkNow(new Date())
    expect(timers()).toEqual(['Next 16 10:00', 'Report 16 09:00'])
    expect(live().map((run) => nameOf(run.taskPath))).toEqual(['Next'])
  })
})

describe('"Continue" on a chat Obsidian cut off', () => {
  test('goes on with the same timer', async () => {
    await startReport()
    await answered()
    app.wait(40)
    await reopen(180)
    const before = app.timers()
    expect((await goOn())?.status).toBe('running')
    expect(app.timers()).toEqual(before)
    expect(app.agents).toHaveLength(1)
    expect(logged()).toEqual([])

    app.wait(10)
    await app.stop(REPORT)
    expect(logged()).toEqual(['Report 230'])
    expect(live()).toEqual([])
  })

  test('and does so again after another close', async () => {
    await startReport()
    app.wait(40)
    await reopen(20)
    await goOn()
    app.wait(20)
    await reopen(20)
    expect((await goOn())?.status).toBe('running')
    expect(timers()).toEqual(['Report 16 09:00'])
  })

  test('takes its own timer among a copy’s and another day’s', async () => {
    await startReport(daily())
    app.wait(10)
    const copy = await timeACopy()
    app.wait(30)
    await reopen(DAY)
    await app.play(REPORT)
    const [today] = live()
    await closeChat(today)
    const own = cutOff().instanceId
    expect((await goOn())?.instanceId).toBe(own)
    expect(own).not.toBe(copy.instanceId)
    expect(timers()).toEqual(['Report 16 09:00', 'Report 16 09:10'])
  })

  test('and with that of its note renamed since', async () => {
    await startReport()
    app.wait(40)
    await reopen(20)
    await app.vault.rename(REPORT, RENAMED)
    expect((await goOn(cutOff(RENAMED)))?.status).toBe('running')
    expect(timers()).toEqual(['Renamed 16 09:00'])
  })

  test('with its timer stopped before, starts the task again', async () => {
    await startReport()
    app.wait(40)
    await reopen(20)
    await app.stop(REPORT)
    app.wait(60)
    expect((await goOn())?.status).toBe('running')
    expect(timers()).toEqual(['Report 16 11:00'])
    expect(logged()).toEqual(['Report 60'])
  })
})

describe('× on a chat', () => {
  test('Obsidian cut off ends its timer and the chat, and no other timer of the note', async () => {
    const first = app.today
    await startReport(daily())
    app.wait(10)
    await timeACopy()
    app.wait(30)
    await reopen(DAY)
    await app.play(REPORT)
    const old = cutOff()
    await closeChat(old)
    expect(app.manager.getRun(old.id)).toBeUndefined()
    expect(logged(first)).toEqual([`Report ${DAY + 40}`])
    expect(timers()).toEqual(['Report 16 09:10', 'Report 17 09:40'])
    expect(live()).toHaveLength(1)
  })

  test('of a note renamed since ends its timer', async () => {
    await startReport()
    app.wait(40)
    await reopen(20)
    await app.vault.rename(REPORT, RENAMED)
    await closeChat(cutOff(RENAMED))
    expect(timers()).toEqual([])
    expect(logged()).toEqual(['Renamed 60'])
  })

  test('of a note another device renamed, its timer too, while Obsidian was closed ends both', async () => {
    await startReport()
    app.wait(40)
    app.vault.renameOutside(REPORT, RENAMED)
    app.vault.put('TaskChute/Log/running-task.json', JSON.stringify(app.timers().map((timer) => ({ ...timer, taskPath: RENAMED, taskTitle: 'Renamed' }))))
    await reopen(20)
    expect(timers()).toEqual(['Renamed 16 09:00'])
    await closeChat(app.manager.getRuns()[0])
    expect(timers()).toEqual([])
    expect(logged()).toEqual(['Renamed 60'])
    expect(app.manager.getRuns()).toEqual([])
  })

  test('of an AI whose human task was renamed since ends both', async () => {
    await startPair()
    app.wait(40)
    await reopen(20)
    await app.vault.rename(WRITE, RENAMED)
    await closeChat(cutOff(REVIEW))
    expect(timers()).toEqual([])
    expect(logged()).toEqual(['Renamed 60', 'Review 60'])
  })

  test('of yesterday gone on with leaves today’s timer', async () => {
    const first = app.today
    await startReport(daily())
    app.wait(40)
    await reopen(DAY)
    const next = await goOn()
    await startOnlyTodaysTimer('09:40')
    expect(timers()).toEqual(['Report 16 09:00', 'Report 17 09:40'])
    app.wait(10)
    await closeChat(next!)
    expect(timers()).toEqual(['Report 17 09:40'])
    expect(logged(first)).toEqual([`Report ${DAY + 50}`])
    expect(logged()).toEqual([])
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(live()).toEqual([])
  })

  test('whose timer cannot be saved as stopped keeps the chat, and a second × ends both', async () => {
    await startReport()
    app.wait(40)
    await reopen(20)
    const { adapter } = app.vault
    const { write } = adapter
    adapter.write = async (path: string, text: string) => {
      if (path.endsWith('running-task.json')) throw new Error('EBUSY')
      return write(path, text)
    }
    await closeChat(cutOff())
    expect(timers()).toEqual(['Report 16 09:00'])

    adapter.write = write
    await closeChat(cutOff())
    expect(timers()).toEqual([])
    expect(logged()).toEqual(['Report 60'])
    expect(app.manager.getRuns()).toEqual([])
  })

  test('gone on with ends its own timer only', async () => {
    await startReport()
    app.wait(40)
    await reopen(20)
    const next = await goOn()
    await timeACopy()
    app.wait(10)
    await closeChat(next!)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(logged()).toEqual(['Report 70'])
    expect(timers()).toEqual(['Report 16 10:00'])
    expect(live()).toEqual([])
  })

  test('of an AI linked to a human task ends both', async () => {
    app.humanTask('Write', 'tc-write')
    app.linkedRoutine('Report', 'tc-report', 'Write')
    await app.openView()
    await app.play(WRITE)
    app.wait(40)
    await reopen(20)
    await closeChat(cutOff())
    expect(timers()).toEqual([])
    expect(logged()).toEqual(['Report 60', 'Write 60'])
  })

  test('whose timer a later run took over leaves that run alone', async () => {
    await startReport()
    app.wait(40)
    await reopen(20)
    const old = cutOff()
    const runId = await resumeChatTask(app.plugin, {
      host: 'claude', sessionId: 'session-1', cwd: '/vault', title: 'Report', taskPath: REPORT,
    })
    await flush()
    await closeChat(old)
    expect(app.manager.getRun(old.id)).toBeUndefined()
    expect(live().map((run) => run.id)).toEqual([runId])
    expect(timers()).toEqual(['Report 16 09:00'])
  })

  test('gone on with elsewhere, its human task renamed since, does not part the two', async () => {
    await startPair()
    app.wait(40)
    await reopen(20)
    const old = cutOff(REVIEW)
    await resumeChatTask(app.plugin, { host: 'claude', sessionId: 'session-1', cwd: '/vault', title: 'Review', taskPath: REVIEW })
    await flush()
    await app.vault.rename(WRITE, RENAMED)
    await closeChat(old)
    expect(timers()).toEqual(['Renamed 16 09:00', 'Review 16 09:00'])
    await app.stop(RENAMED)
    expect(timers()).toEqual([])
    expect(live()).toEqual([])
  })
})

describe('asked from outside after Obsidian closed', () => {
  test('a stop that names the run ends its timer and no other', async () => {
    await startReport()
    app.wait(10)
    await timeACopy()
    app.wait(30)
    await reopen(20)
    const { id } = cutOff()
    expect(await ask({ op: 'stop-timer', taskId: 'tc-report', runId: id })).toMatchObject({ ok: true, runs: [{ runId: id }], timers: [{}] })
    expect(timers()).toEqual(['Report 16 09:10'])
    expect(logged()).toEqual(['Report 60'])
    expect(await ask({ op: 'stop-timer', taskId: 'tc-report', runId: id })).toMatchObject({ ok: false, reason: 'run_replaced' })
    expect(timers()).toEqual(['Report 16 09:10'])
  })

  test('a stop that names a run whose timer a later run took over is refused', async () => {
    await startReport()
    app.wait(40)
    await reopen(20)
    const { id } = cutOff()
    await resumeChatTask(app.plugin, { host: 'claude', sessionId: 'session-1', cwd: '/vault', title: 'Report', taskPath: REPORT })
    await flush()
    expect(await ask({ op: 'stop-timer', taskId: 'tc-report', runId: id })).toMatchObject({ ok: false, reason: 'run_replaced' })
    expect(timers()).toEqual(['Report 16 09:00'])
  })

  test('a stop on its way when the chat is gone on with leaves the timer', async () => {
    await startReport()
    app.wait(40)
    await reopen(20)
    const host = createAiRequestHost(app.plugin, views())
    const { id } = cutOff()
    const answer = await ask({ op: 'stop-timer', taskId: 'tc-report', runId: id }, {
      stopTaskTimers: async (...args) => {
        await goOn()
        return host.stopTaskTimers(...args)
      },
    })
    expect(answer).toMatchObject({ ok: false, reason: 'run_replaced' })
    expect(timers()).toEqual(['Report 16 09:00'])
    expect(live()).toHaveLength(1)
  })

  test('a start is refused while today’s timer is on', async () => {
    await startReport(daily())
    await reopen(20)
    expect(await ask({ op: 'start-ai', taskId: 'tc-report' })).toMatchObject({ ok: true, reason: 'already_running', runs: [] })
    expect(timers()).toEqual(['Report 16 09:00'])
    expect(live()).toEqual([])
  })

  test.each([['a routine', daily], ['a task of one day', () => ({})]])('a start of %s goes ahead with only another day’s timer on', async (_kind, more) => {
    await startReport(more())
    await reopen(DAY)
    expect(await ask({ op: 'start-ai', taskId: 'tc-report' })).toMatchObject({ ok: true, runs: [{ status: 'running' }] })
    expect(timers()).toEqual(['Report 16 09:00', 'Report 17 09:00'])
  })

  test('a start is refused while another day’s AI is at work', async () => {
    await startReport(daily())
    app.wait(DAY)
    app.closeViews()
    await app.openView()
    expect(await ask({ op: 'start-ai', taskId: 'tc-report' })).toMatchObject({ ok: true, reason: 'already_running', runs: [{ status: 'running' }] })
    expect(timers()).toEqual(['Report 16 09:00'])
    expect(app.agents).toHaveLength(1)
  })
})

describe('the timer of a chat Obsidian cut off is told from others of its row', () => {
  const ways = {
    '×': closeChat,
    'a stop from outside': async ({ id }: AiRunRecord) => void await ask({ op: 'stop-timer', taskId: 'tc-report', runId: id }),
  }
  const ending = Object.entries(ways)

  /** The same row, timed again, with nothing at work. */
  async function timeAgain(): Promise<void> {
    await app.reset(REPORT)
    app.wait(10)
    await app.play(REPORT)
    await ask({ op: 'stop-ai', taskId: 'tc-report' })
    await new Promise((resolve) => setTimeout(resolve, 50))
  }

  /** The same row, stopped here and timed on another device; the vault brings its timer. */
  async function timeElsewhere(): Promise<void> {
    const [timer] = app.timers()
    await app.stop(REPORT)
    app.wait(10)
    app.vault.put('TaskChute/Log/running-task.json', JSON.stringify([{ ...timer, startTime: new Date().toISOString() }]))
    await app.views[0].reloadTasksAndRestore()
  }

  const later = [['timed again', timeAgain], ['timed on another device', timeElsewhere]] as const

  describe.each(later)('%s', (_what, timeLater) => {
    beforeEach(async () => {
      await startReport()
      app.wait(40)
      await reopen(20)
      const { instanceId } = cutOff()
      await timeLater()
      expect(app.timers().map((timer) => timer.instanceId)).toEqual([instanceId])
      expect(timers()).toEqual(['Report 16 10:10'])
      expect(live()).toEqual([])
      app.wait(5)
    })

    test.each(ending)('%s leaves it, and ■ ends it', async (_way, end) => {
      const old = cutOff()
      const before = logged()
      await end(old)
      expect(timers()).toEqual(['Report 16 10:10'])
      expect(logged()).toEqual(before)
      if (end === closeChat) expect(app.manager.getRun(old.id)).toBeUndefined()
      await app.stop(REPORT)
      expect(timers()).toEqual([])
      expect(logged()).toContain('Report 5')
    })

    test('"Continue" does not take it', async () => {
      expect(await goOn()).toBeUndefined()
      expect(timers()).toEqual(['Report 16 10:10'])
      expect(live()).toEqual([])
    })

    test.each(ending)('%s leaves it when nothing says when the chat was cut off', async (_way, end) => {
      const old = cutOff()
      old.endedAt = undefined
      await end(old)
      expect(timers()).toEqual(['Report 16 10:10'])
    })
  })

  describe('its start set to later, before Obsidian was opened again', () => {
    beforeEach(async () => {
      await startReport()
      app.wait(40)
      await reopen(20)
      await startedLater(50)
      expect(timers()).toEqual(['Report 16 09:50'])
      app.wait(10)
    })

    test.each(ending)('%s ends it', async (_way, end) => {
      await end(cutOff())
      expect(timers()).toEqual([])
      expect(logged()).toEqual(['Report 20'])
    })

    test('"Continue" goes on with it', async () => {
      expect((await goOn())?.status).toBe('running')
      expect(timers()).toEqual(['Report 16 09:50'])
    })
  })

  describe('gone on with once, and cut off again', () => {
    /** The chat gone on with, and the one before it. */
    let chats: { last: AiRunRecord; first: AiRunRecord }

    beforeEach(async () => {
      app.humanTask('Write', 'tc-write')
      app.linkedRoutine('Report', 'tc-report', 'Write')
      await app.openView()
      await app.play(WRITE)
      app.wait(40)
      await reopen(20)
      await resumeChatTask(app.plugin, { host: 'claude', sessionId: 'session-1', cwd: '/vault', title: 'Report', taskPath: REPORT })
      await flush()
      app.wait(10)
      await reopen(20)
      const [last, first] = app.manager.getRuns().sort((a, b) => b.startedAt - a.startedAt)
      expect([last.status, first?.status]).toEqual(['interrupted', 'interrupted'])
      chats = { last, first }
      expect(timers()).toEqual(['Report 16 09:00', 'Write 16 09:00'])
    })

    test.each(ending)('%s on the last chat ends both timers', async (_way, end) => {
      await end(chats.last)
      expect(timers()).toEqual([])
      expect(logged()).toEqual(['Report 90', 'Write 90'])
    })

    test.each(ending)('%s on the one before leaves them', async (_way, end) => {
      await end(chats.first)
      expect(timers()).toEqual(['Report 16 09:00', 'Write 16 09:00'])
    })

    test('the human ■ ends both, renamed or not', async () => {
      await app.vault.rename(WRITE, RENAMED)
      await app.stop(RENAMED)
      expect(timers()).toEqual([])
      expect(logged()).toEqual(['Renamed 90', 'Report 90'])
    })

    test('"Continue" goes on with the same timers, and the human ■ ends both', async () => {
      expect((await goOn(chats.last))?.status).toBe('running')
      expect(timers()).toEqual(['Report 16 09:00', 'Write 16 09:00'])
      await app.stop(WRITE)
      expect(timers()).toEqual([])
      expect(live()).toEqual([])
    })
  })
})

describe('a task whose AI does not finish starting (LEV-763)', () => {
  let startsAgain: () => void
  beforeEach(() => {
    const spy = jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementation(() => new Promise(() => undefined))
    startsAgain = () => spy.mockRestore()
  })

  /** A message to its chat once the task was stopped, or "Continue" once Obsidian was opened again, as the chat view does it. */
  async function anew({ taskPath, ...record }: Omit<AiRunRecord, 'taskPath'> & { taskPath?: string }): Promise<string | null | undefined> {
    const runId = await resumeChatTask(app.plugin, {
      host: record.host as never, cwd: '/vault', title: record.taskName, taskPath, firstMessage: 'Do the thing', record,
    })
    if (runId && record.status === 'interrupted') app.manager.releaseRun(record.id)
    await flush()
    return runId
  }
  async function stopRunning(): Promise<void> {
    const row = app.views[0].taskInstances.find((inst) => inst.state === 'running')
    if (!row) throw new Error('No row is timed')
    await app.views[0].stopInstance(row)
    await flush()
  }
  /** The first line of each message, of all the agents there were. */
  const got = () => app.agents.flatMap(({ prompts }) => prompts).map(([block]) => (block.type === 'text' ? block.text : ''))
  const agentsAtWork = () => app.agents.filter(({ stopped }) => !stopped).length

  test('is stopped, and started again from its chat: one timer, one AI, what its note says once', async () => {
    await startReport()
    const [first] = live()
    await app.stop(REPORT)
    expect(agentsAtWork()).toBe(0)
    startsAgain()
    const runId = await anew(first)
    expect(live().map(({ id, taskPath }) => [id, taskPath])).toEqual([[runId, REPORT]])
    expect(timers()).toHaveLength(1)
    expect(agentsAtWork()).toBe(1)
    expect(got()).toEqual([expect.stringContaining('Do the thing')])
    // As many as when it is started again from its row.
    expect(logged()).toHaveLength(1)
  })

  test('is stopped once more while it starts again, and then started', async () => {
    await startReport()
    const [first] = live()
    await app.stop(REPORT)
    await anew(first)
    const [second] = live()
    await stopRunning()
    expect([live(), timers(), agentsAtWork()]).toEqual([[], [], 0])

    startsAgain()
    await anew(second)
    expect([live().length, timers().length, agentsAtWork()]).toEqual([1, 1, 1])
    expect(got()).toHaveLength(1)
  })

  test.each([['its AI answers', 1], ['its AI does not finish starting either', 0]])('runs again already, and %s: it is not started twice, and the person is told why', async (_what, messages) => {
    await startReport()
    const [first] = live()
    await app.stop(REPORT)
    if (messages > 0) startsAgain()
    await timeACopy()
    expect(live()).toHaveLength(1)
    jest.mocked(Notice).mockClear()
    await expect(anew(first)).resolves.toBeNull()
    expect(jest.mocked(Notice).mock.calls).toEqual([['An AI run is already in progress for this task.']])
    expect([live().length, timers().length, agentsAtWork(), got().length]).toEqual([1, 1, 1, messages])
  })

  test('is not mixed up with another one that has no conversation either', async () => {
    app.aiTask('Review', 'tc-review')
    await startReport()
    const [report] = live()
    await app.play(REVIEW)
    await app.stop(REPORT)
    // The other one has no id either: a chat of no task is not taken for it.
    await expect(anew({ ...report, taskPath: undefined })).resolves.toBeUndefined()
    startsAgain()
    const runId = await anew(report)
    expect(app.manager.getRun(runId ?? '')?.taskPath).toBe(REPORT)
    expect(timers().map((timer) => timer.split(' ')[0])).toEqual(['Report', 'Review'])
  })

  test('has another task’s note at its path by now: that one is not started', async () => {
    await startReport()
    const [first] = live()
    await app.stop(REPORT)
    await app.vault.rename(REPORT, RENAMED)
    app.aiTask('Report', 'tc-other')
    startsAgain()
    await expect(anew({ ...first, taskPath: REPORT })).resolves.toBeUndefined()
    expect([live(), timers(), got()]).toEqual([[], [], []])
  })

  test.each([
    ['the same day', 60, () => ({})],
    ['the next day', DAY, () => ({})],
    ['the next day, a routine', DAY, daily],
  ])('is cut off as Obsidian closes, and gone on with %s: the timer that was left goes on, and no other', async (_when, minutes, more) => {
    const first = app.today
    await startReport(more())
    await reopen(minutes)
    const left = cutOff()
    expect(left.sessionId).toBeUndefined()
    expect(timers()).toEqual(['Report 16 09:00'])

    startsAgain()
    const runId = await anew(left)
    expect(live().map(({ id, taskPath }) => [id, taskPath])).toEqual([[runId, REPORT]])
    expect(timers()).toEqual(['Report 16 09:00'])
    expect(agentsAtWork()).toBe(1)
    expect(got()).toEqual([expect.stringContaining('Do the thing')])

    app.wait(10)
    await closeChat(live()[0])
    expect([live(), timers(), agentsAtWork()]).toEqual([[], [], 0])
    expect(logged(first)).toEqual([`Report ${minutes + 10}`])
  })

  test('is cut off as Obsidian closes, and its timer is stopped: its chat starts it with a timer of its own', async () => {
    await startReport()
    await reopen(60)
    const left = cutOff()
    await app.stop(REPORT)
    app.wait(10)
    startsAgain()
    await anew(left)
    expect(timers()).toEqual(['Report 16 10:10'])
    expect([live().length, agentsAtWork(), got().length]).toEqual([1, 1, 1])
  })

  test('is cut off as Obsidian closes: a start from the goals does not take the timer that was left', async () => {
    await startReport()
    await reopen(60)
    startsAgain()
    const { file } = app.vault.files.get(REPORT)!
    const choice = { host: 'claude', modelId: '', effort: 'automatic', mode: 'advance' } as const
    await expect(app.views[0].startPickedAiTask(file, REPORT, 'tc-report', choice)).resolves.toBe('already-running')
    expect(timers()).toEqual(['Report 16 09:00'])
    expect(live()).toEqual([])
  })
})
