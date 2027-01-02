import { Notice, type TFile } from 'obsidian'
import type { TaskInstance } from '@/types'
import { Obsidian } from './renamedNoteHarness'
import { flush } from './aiRunTurnsHarness'

/**
 * A note written by hand has no number (taskId). ▶ starts its timer and its chat
 * at once, and either of them can be the one that gives the note its number.
 * There is one number, and the timer, the chat and its copy are all of that note.
 */

let app: Obsidian
let path: string
/** What waits to be written into a note, in the order it was asked for. */
let writes: Array<() => void>
let isHeld: boolean

beforeEach(() => {
  app = new Obsidian('chat')
  path = app.aiTask('Work', undefined)
  writes = []
  isHeld = false
  const { fileManager, metadataCache } = app.plugin.app
  Object.assign(metadataCache, { offref: () => undefined })
  const write = fileManager.processFrontMatter.bind(fileManager)
  fileManager.processFrontMatter = async (...args) => {
    if (isHeld) await new Promise<void>((resolve) => { writes.push(resolve) })
    await write(...args)
  }
})
afterEach(() => {
  app.closeViews()
  jest.useRealTimers()
  jest.restoreAllMocks()
})

const settle = async () => { for (let i = 0; i < 20; i += 1) await flush() }
const text = () => app.vault.files.get(path)?.text ?? ''
const numbers = () => [...text().matchAll(/^taskId: "?([^"\n]+)/gm)].map(([, id]) => id)
const note = () => app.vault.files.get(path)!.file
const chats = () => app.manager.getRuns().map(({ taskPath, taskId }) => [taskPath, taskId])
/** The timer is saved with the number either as its own or as that of its note. */
const timers = () => app.timers().map((timer) => [timer.taskPath, timer.taskId ?? timer.noteId])

/** Lets them be written one after another, the one asked for last first when `isTurned`. */
async function release(isTurned: boolean): Promise<void> {
  while (writes.length) { (isTurned ? writes.pop() : writes.shift())!(); await settle() }
  isHeld = false
  await settle()
}
/** All of the three are of one note with one number, also once Obsidian was opened again. */
async function expectOneNumber(): Promise<void> {
  const [id, ...more] = numbers()
  expect(id).toBeDefined()
  expect(more).toEqual([])
  expect(chats()).toEqual([[path, id]])
  expect(timers()).toEqual([[path, id]])
  const { startTime } = app.timers()[0]
  await app.reload()
  await settle()
  expect(numbers()).toEqual([id])
  expect(app.rows()).toEqual([{ path, state: 'running', since: new Date(startTime).getTime() }])
  expect(app.row(path).task.file).toBe(note())
  expect(timers()).toEqual([[path, id]])
  app.wait(10)
  await app.stop(path)
  expect(app.log()).toEqual([expect.objectContaining({ taskPath: path, durationSec: expect.any(Number) })])
  expect(Math.abs((app.log()[0] as { durationSec: number }).durationSec - 600)).toBeLessThanOrEqual(60)
  expect(app.timers()).toEqual([])
}

test('▶ starts both, and the note gets one number', async () => {
  await app.openView()
  await app.play(path)
  await settle()
  await expectOneNumber()
})

test('the index knows the number only later', async () => {
  const { metadataCache } = app.plugin.app
  const read = metadataCache.getFileCache.bind(metadataCache)
  let isLate = true
  metadataCache.getFileCache = (file: TFile) => {
    const found = read(file)
    return isLate && found?.frontmatter ? { ...found, frontmatter: { ...found.frontmatter, taskId: undefined } } : found
  }
  await app.openView()
  const start = app.play(path)
  await settle()
  isLate = false
  await start
  await settle()
  await expectOneNumber()
})

// ▶ prepares the chat before it starts the timer. A start time typed into the row starts the timer before its chat.
describe.each(['▶', 'a start time typed into the row'])('%s starts both while the note is slow to be written to', (how) => {
  test.each([['the one asked for first', false], ['the one asked for last', true]])('%s is written first', async (_, isTurned) => {
    const view = await app.openView()
    isHeld = true
    const start = how === '▶' ? app.play(path) : app.type(app.row(path), new Date().toTimeString().slice(0, 5))
    await settle()
    expect(writes).toHaveLength(how === '▶' ? 1 : 2)
    await release(isTurned)
    await start
    await settle()
    expect(view.taskInstances.filter(({ state }) => state === 'running')).toHaveLength(1)
    await expectOneNumber()
  })
})

test('the timer has the note, and its number cannot be written: both go on', async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  app.plugin.app.fileManager.processFrontMatter = () => Promise.reject(new Error('EPERM'))
  await app.openView()
  await app.play(path)
  await settle()
  expect(numbers()).toEqual([])
  expect(chats()).toEqual([[path, undefined]])
  expect(timers()).toEqual([[path, undefined]])
  expect(app.rows()).toEqual([expect.objectContaining({ path, state: 'running' })])
})

/** The row on screen was read before ▶ gave its note a number. What is done to it is still done to that note. */
describe('the row was read before its note got the number', () => {
  const RUNNING = 'TaskChute/Log/running-task.json'
  const onlyWarns = () => ['warn', 'error'].forEach((level) => jest.spyOn(console, level as 'warn').mockImplementation(() => undefined))
  const starts: Record<string, () => Promise<string>> = {
    'it runs': async () => {
      await app.play(path)
      return 'running'
    },
    'it was stopped with ■': async () => {
      await app.play(path)
      await settle()
      app.wait(10)
      await app.stop(path)
      return 'done'
    },
    'its timer could not be saved': async () => {
      onlyWarns()
      const { adapter } = app.vault
      const write = adapter.write.bind(adapter)
      adapter.write = (to: string, words: string) => (to === RUNNING ? Promise.reject(new Error('EPERM')) : write(to, words))
      await app.play(path)
      await settle()
      adapter.write = write
      return 'idle'
    },
    'its AI could not start': async () => {
      onlyWarns()
      jest.spyOn(app.manager, 'startPreparedRun').mockRejectedValue(new Error('No AI'))
      await app.play(path)
      return app.row(path).state
    },
  }
  beforeEach(() => jest.mocked(Notice).mockClear())

  async function begin(name: string): Promise<TaskInstance> {
    const view = await app.openView()
    const row = app.row(path)
    const state = await starts[name]()
    await settle()
    expect(numbers()).toHaveLength(1)
    // Nothing read the list again: it is the same row, still without the number.
    expect(app.row(path)).toBe(row)
    expect(row.task.taskId).toBeUndefined()
    expect(row.state).toBe(state)
    expect(view.taskInstances).toHaveLength(1)
    return row
  }

  test.each(Object.keys(starts))('%s: its estimate can be changed', async (name) => {
    const row = await begin(name)
    const save = async (minutes: number) => {
      await (app.views[0] as unknown as { dayForecastController: { save(row: TaskInstance, minutes: number, released: Promise<void>): Promise<void> } })
        .dayForecastController.save(row, minutes, Promise.resolve())
      await settle()
    }
    await save(35)
    expect(app.vault.frontmatter(path)).toMatchObject({ estimatedMinutes: 35, taskId: numbers()[0] })
    await save(0)
    expect(app.vault.frontmatter(path)).not.toHaveProperty('estimatedMinutes')
  })

  test.each(Object.keys(starts))('%s: it can be deleted', async (name) => {
    await begin(name)
    await app.delete(path)
    await settle()
    expect(app.vault.files.has(path)).toBe(false)
    expect(app.rows()).toEqual([])
    expect(app.timers()).toEqual([])
  })

  test('▶ on yesterday starts it today', async () => {
    const yesterday = new Date(Date.now() - 86_400_000)
    const key = [yesterday.getFullYear(), yesterday.getMonth() + 1, yesterday.getDate()].map((n) => String(n).padStart(2, '0')).join('-')
    path = app.aiTask('Yesterday', undefined, { target_date: key })
    await app.openView(yesterday)
    await app.play(path)
    await settle()
    expect(numbers()).toHaveLength(1)
    expect(app.vault.frontmatter(path)).toMatchObject({ target_date: app.today })
    expect(timers()).toEqual([[path, numbers()[0]]])
  })

  test('another note is at its path by then: neither its estimate nor the note is touched', async () => {
    onlyWarns()
    const row = await begin('it runs')
    app.vault.files.delete(path)
    app.vault.note(path, { tags: ['task'], target_date: app.today, taskId: 'another' })
    const was = text()
    await (app.views[0] as unknown as { dayForecastController: { save(row: TaskInstance, minutes: number, released: Promise<void>): Promise<void> } })
      .dayForecastController.save(row, 35, Promise.resolve())
    await settle()
    expect(text()).toBe(was)
  })
})
