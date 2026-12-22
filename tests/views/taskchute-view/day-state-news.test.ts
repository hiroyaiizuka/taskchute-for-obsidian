import { setImmediate as nextTurn } from 'node:timers'
import type { TFile } from 'obsidian'
import { Obsidian } from '@tests/features/ai-task/renamedNoteHarness'
import type { TaskChuteView } from '@/features/core/views/TaskChuteView'
import type { DayState, TaskInstance } from '@/types'

/**
 * What a view keeps and what it takes over when the month file changes: another
 * view saved, or another device's copy arrived. Every write is told to every
 * view, as Obsidian does; the 500 ms a view waits after that are let go by hand.
 */

const TODAY = '2026-12-16'
const YESTERDAY = '2026-12-15'
const PATH = 'TaskChute/Log/2026-12-state.json'
const LATER = '16:00-0:00'

type Internals = {
  setupEventListeners(): void
  taskKeyboardController: { initialize: () => void }
  taskMutationService: { moveInstanceToSlot(inst: TaskInstance, slot: string): Promise<void> }
  dayStateManager: { getStateFor(dateKey: string): DayState; persist(dateKey: string): Promise<void> }
  dayStateFiles: { mergeExternalChange(monthKey: string): Promise<unknown> }
}
const internals = (view: TaskChuteView) => view as unknown as Internals

const day = (text: string): DayState => ({
  hiddenRoutines: [],
  deletedInstances: [],
  duplicatedInstances: [],
  slotOverrides: {},
  orders: {},
  comments: [{ id: text, at: 1000, text, updatedAt: 1000 }],
})

let app: Obsidian
let views: TaskChuteView[]
let listeners: Array<(file: TFile) => void>
let waiting: Map<number, () => void>
let writes: number
let reading: number
let writing: number
let refuseWrites: boolean
let unreadable: boolean

/** Turns of the event loop: files and what is told of them come in between. */
const turns = async (count: number) => {
  for (let i = 0; i < count; i += 1) await new Promise<void>((resolve) => nextTurn(resolve))
}
const saved = () => (JSON.parse(app.vault.files.get(PATH)!.text) as { days: Record<string, DayState> }).days
const textsOf = (state: DayState | null | undefined) => (state?.comments ?? []).map((comment) => comment.text).sort()
const shown = (view: TaskChuteView) => textsOf(view.dayStateManager.snapshot(TODAY))
const tell = () => listeners.forEach((listener) => listener(app.vault.files.get(PATH)!.file))
const letGo = () => {
  const due = [...waiting.values()]
  waiting.clear()
  return due
}
const settle = async () => {
  await turns(20)
  for (let round = 0; round < 8 && waiting.size > 0; round += 1) {
    letGo().forEach((run) => run())
    await turns(25)
  }
}
/** Another device adds a comment to a day of the file. */
const arrive = (dateKey: string) => {
  const days = saved()
  days[dateKey].comments!.push({ id: 'theirs', at: 2000, text: 'theirs', updatedAt: 2000 })
  app.vault.put(PATH, JSON.stringify({ days, metadata: { version: '1.0', lastUpdated: new Date().toISOString() } }))
  tell()
}
const open = async (count: number) => {
  for (let i = 0; i < count; i += 1) {
    const view = await app.openView()
    await view.dayStateManager.ensure(YESTERDAY)
    await view.dayStateManager.ensure()
    internals(view).taskKeyboardController.initialize = jest.fn()
    internals(view).setupEventListeners()
    views.push(view)
  }
  return views
}

beforeEach(() => {
  app = new Obsidian()
  views = []
  listeners = []
  waiting = new Map()
  writes = 0
  reading = 1
  writing = 1
  refuseWrites = false
  unreadable = false
  app.vault.put(PATH, JSON.stringify({ days: { [YESTERDAY]: day('yesterday'), [TODAY]: day('today') }, metadata: { version: '1.0' } }))
  const vault = app.vault.app.vault as unknown as {
    read: (file: TFile) => Promise<string>
    modify: (file: TFile, text: string) => Promise<TFile>
    on: (name: string, listener: (file: TFile) => void) => unknown
  }
  const { read, modify, on } = vault
  vault.read = async (file) => {
    if (file.path !== PATH) return read(file)
    const failed = unreadable
    const text = await read(file)
    await turns(reading)
    if (failed) throw new Error('temporary read failure')
    return text
  }
  vault.modify = async (file, text) => {
    if (file.path !== PATH) return modify(file, text)
    await turns(writing)
    if (refuseWrites) throw new Error('EBUSY')
    const written = await modify(file, text)
    writes += 1
    nextTurn(tell)
    return written
  }
  vault.on = (name, listener) => {
    if (name === 'modify') listeners.push(listener)
    // The harness tells a view of a rename itself.
    return name === 'rename' ? {} : on(name, listener)
  }
  const { setTimeout: start, clearTimeout: stop } = window
  let last = 1_000_000
  jest.spyOn(window, 'setTimeout').mockImplementation(((run: () => void, ms?: number) => {
    if (ms !== 500) return start.call(window, run, ms)
    last += 1
    waiting.set(last, run)
    return last
  }) as typeof window.setTimeout)
  jest.spyOn(window, 'clearTimeout').mockImplementation((id) => {
    if (!waiting.delete(id as number)) stop.call(window, id)
  })
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
})

afterEach(() => {
  app.closeViews()
  jest.useRealTimers()
  jest.restoreAllMocks()
})

describe('a view told that the month file changed', () => {
  it('shows what another view saved, saves beside it, and comes to rest', async () => {
    const [first, second] = await open(2)
    await first.dayStateManager.addCommentTo(TODAY, { text: 'from the first' })
    await settle()
    expect(shown(second)).toEqual(['from the first', 'today'])

    await second.dayStateManager.addCommentTo(TODAY, { text: 'from the second' })
    await settle()

    const all = ['from the first', 'from the second', 'today']
    expect({ file: textsOf(saved()[TODAY]), first: shown(first), second: shown(second), waiting: waiting.size })
      .toEqual({ file: all, first: all, second: all, waiting: 0 })
    expect(writes).toBeLessThanOrEqual(4)
  })

  it.each([0, 1])('keeps two changes in a row and what another device wrote, read between their saves (%s turns in)', async (after) => {
    writing = 4
    const [first, second] = await open(2)
    arrive(TODAY)
    await turns(4)

    const change = async () => {
      await turns(after)
      const one = second.dayStateManager.addCommentTo(TODAY, { text: 'mine' })
      await turns(3)
      await Promise.all([one, second.dayStateManager.addCommentTo(TODAY, { text: 'mine too' })])
    }
    const news = async () => {
      const [firstView, secondView] = letGo()
      firstView()
      await turns(2)
      secondView()
    }
    await Promise.all([change(), news()])
    await settle()

    const all = ['mine', 'mine too', 'theirs', 'today']
    expect({ file: textsOf(saved()[TODAY]), first: shown(first), second: shown(second) }).toEqual({ file: all, first: all, second: all })
  })

  it.each([
    ['another view saves the same day', () => views[1].dayStateManager.addCommentTo(TODAY, { text: 'theirs' })],
    ['another view saves another day', () => views[1].dayStateManager.addCommentTo(YESTERDAY, { text: 'theirs' })],
    ['another device changes the same day', () => Promise.resolve(arrive(TODAY))],
    ['another device changes another day', () => Promise.resolve(arrive(YESTERDAY))],
  ])('keeps the slot a routine row was moved to when %s before the next save', async (_name, other) => {
    const path = 'TaskChute/Task/Routine.md'
    app.vault.note(path, { tags: ['task'], taskId: 'tc-routine', isRoutine: true, routine_type: 'daily', routine_interval: 1, routine_enabled: true, routine_start: '2026-12-01' })
    const [view] = await open(2)
    await internals(view).taskMutationService.moveInstanceToSlot(app.row(path, view), LATER)
    await settle()

    await other()
    await settle()
    await view.dayStateManager.addCommentTo(TODAY, { text: 'next' })
    await settle()

    const { [TODAY]: today, [YESTERDAY]: yesterday } = saved()
    expect({ slots: today.slotOverrides, comments: [...textsOf(today), ...textsOf(yesterday)].sort() })
      .toEqual({ slots: { 'tc-routine': LATER }, comments: ['next', 'theirs', 'today', 'yesterday'] })
  })

  it('keeps a change whose save failed, and takes the news with it once a save works again', async () => {
    const [first, second] = await open(2)
    refuseWrites = true
    const { dayStateManager } = internals(first)
    dayStateManager.getStateFor(TODAY).comments!.push({ id: 'mine', at: 2000, text: 'mine', updatedAt: 2000 })
    await expect(dayStateManager.persist(TODAY)).rejects.toThrow('EBUSY')
    refuseWrites = false

    await second.dayStateManager.addCommentTo(TODAY, { text: 'theirs' })
    await settle()

    const all = ['mine', 'theirs', 'today']
    expect({ file: textsOf(saved()[TODAY]), first: shown(first), second: shown(second) }).toEqual({ file: all, first: all, second: all })
  })

  it.each([7, 8])('does not take a rename for a change of its own, and keeps what another device wrote during it (%s turns in)', async (after) => {
    const [from, to] = ['TaskChute/Task/Old.md', 'TaskChute/Task/New.md']
    app.vault.note(from, { tags: ['task'], taskId: 'tc-old' })
    const hidden = { path: from, instanceId: null, hiddenAt: 1000 }
    app.vault.put(PATH, JSON.stringify({
      days: { [YESTERDAY]: { ...day('yesterday'), hiddenRoutines: [hidden] }, [TODAY]: { ...day('today'), hiddenRoutines: [hidden] } },
      metadata: { version: '1.0' },
    }))
    const [first, second] = await open(2)

    const renamed = app.vault.rename(from, to)
    await turns(after)
    arrive(TODAY)
    await turns(2)
    letGo().forEach((run) => run())
    await renamed
    await settle()

    const all = ['theirs', 'today']
    expect({ file: textsOf(saved()[TODAY]), first: shown(first), second: shown(second), hidden: saved()[TODAY].hiddenRoutines })
      .toEqual({ file: all, first: all, second: all, hidden: [{ ...hidden, path: to }] })
  })
})

describe('a view told that a month it could not read is whole again', () => {
  it.each([0, 1, 4])('saves what is added %s turns after the merge, though its earlier saves still wait', async (after) => {
    reading = 4
    unreadable = true
    const [view] = await open(1)
    const { dayStateFiles, dayStateManager } = internals(view)
    const merge = dayStateFiles.mergeExternalChange.bind(dayStateFiles)
    const merged = new Promise<void>((resolve) => {
      dayStateFiles.mergeExternalChange = async (monthKey) => {
        const result = await merge(monthKey)
        resolve()
        return result
      }
    })
    unreadable = false
    arrive(TODAY)
    await turns(reading)
    const earlier = Array.from({ length: 4 }, (_, i) => {
      dayStateManager.getStateFor(YESTERDAY).orders[`tc-${i}::none`] = i
      return dayStateManager.persist(YESTERDAY).catch(() => undefined)
    })
    while (waiting.size === 0) await turns(1)
    letGo().forEach((run) => run())
    await merged
    await turns(after)

    await view.dayStateManager.addCommentTo(TODAY, { text: 'mine' })
    await Promise.all(earlier)
    await settle()

    expect(textsOf(saved()[TODAY])).toEqual(['mine', 'theirs', 'today'])
  })

  it.each([0, 3])('never saves a day it made from nothing over the stored one (the file is whole after %s turns)', async (lands) => {
    reading = 4
    unreadable = true
    const [view] = await open(1)
    const { dayStateManager } = internals(view)
    const change = (dateKey: string) => {
      dayStateManager.getStateFor(dateKey).orders['tc-mine::none'] = 1
      return dayStateManager.persist(dateKey).catch(() => undefined)
    }
    const saves = [YESTERDAY, YESTERDAY, YESTERDAY, YESTERDAY, TODAY].map(change)
    await turns(lands)
    unreadable = false
    arrive(TODAY)
    while (waiting.size === 0) await turns(1)
    letGo().forEach((run) => run())
    await Promise.all(saves)
    await settle()

    expect(textsOf(saved()[TODAY])).toEqual(['theirs', 'today'])
  })
})
