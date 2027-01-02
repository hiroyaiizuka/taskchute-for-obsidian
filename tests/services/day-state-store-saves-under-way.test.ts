/**
 * A day dropped from memory and read anew while it is being saved (LEV-863).
 */
import { DayStatePersistenceService } from '@/services/DayStatePersistenceService'
import { DayStateStoreService } from '@/services/DayStateStoreService'
import type { DayState } from '@/types'
import { createPlugin, NoteVault } from '@tests/views/taskchute-view/noteEventsHarness'
import type { TFile } from 'obsidian'

const DAY = '2026-12-16'
const PATH = 'TaskChute/Log/2026-12-state.json'

describe('A day read while it is saved', () => {
  let vault: NoteVault
  let store: DayStateStoreService
  let save: () => Promise<void>

  const saved = () => (JSON.parse(vault.files.get(PATH)?.text ?? '') as { days: Record<string, DayState> }).days[DAY]
  const slots = (day: DayState) => Object.keys(day.slotOverrides)
  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

  beforeEach(async () => {
    jest.useFakeTimers({ now: new Date(2026, 11, 16, 9, 0, 0) })
    vault = new NoteVault()
    vault.write(PATH, JSON.stringify({ days: {}, metadata: { version: '1.0', lastUpdated: '2026-12-01T00:00:00.000Z' } }))
    save = async () => undefined
    const files = vault.app.vault
    const modify = files.modify.bind(files)
    files.modify = async (file: TFile, text: string) => {
      await save()
      await modify(file, text)
    }
    const service = new DayStatePersistenceService(createPlugin(vault))
    store = new DayStateStoreService({
      dayStateService: service,
      getCurrentDateString: () => DAY,
      parseDateString: (key) => service.getDateFromKey(key),
      getLogDataPath: () => 'TaskChute/Log',
    })
    await store.ensure(DAY)
  })

  afterEach(() => void jest.useRealTimers())

  const choose = (task: string) => {
    store.getStateFor(DAY).slotOverrides[task] = 'none'
    return store.persist(DAY)
  }

  test('is read at once, with no timer, when nothing is being saved', async () => {
    store.clear()
    const timers = jest.spyOn(window, 'setTimeout')
    await store.ensure(DAY)
    expect(timers).not.toHaveBeenCalled()
  })

  test('is read at once with what is being saved, however long that takes', async () => {
    save = () => wait(60_000)
    void choose('first')
    await jest.advanceTimersByTimeAsync(50)
    store.clear()
    const read = store.ensure(DAY)
    await jest.advanceTimersByTimeAsync(0)
    expect(slots(await read)).toEqual(['first'])

    void choose('second')
    await jest.advanceTimersByTimeAsync(120_000)
    expect(slots(saved())).toEqual(['first', 'second'])
  })

  test('is not waited for by a change made while it is saved behind the barrier', async () => {
    store.beginWriteBarrier()
    await choose('first')
    save = () => wait(400)
    const saving = store.saveHeld()
    await jest.advanceTimersByTimeAsync(50)
    await choose('second')
    await jest.advanceTimersByTimeAsync(1000)
    await saving
    expect([slots(saved()), slots(store.getStateFor(DAY))]).toEqual([['first'], ['first', 'second']])

    const ending = store.endWriteBarrier()
    await jest.advanceTimersByTimeAsync(1000)
    await ending
    expect(slots(saved())).toEqual(['first', 'second'])
  })
})
