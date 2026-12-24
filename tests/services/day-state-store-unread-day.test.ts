/**
 * Changes made to a day the store has not read yet are added to the stored
 * day, whatever else touches that day meanwhile (LEV-665).
 */
import { DayStateStoreService } from '@/services/DayStateStoreService'
import type { DayState, DayStateServiceAPI, HiddenRoutine } from '@/types'
import { createPlugin, NoteVault } from '@tests/views/taskchute-view/noteEventsHarness'

const MONTH = 'TaskChute/Log/2026-12-state.json'
const DAY = '2026-12-16'

describe('DayStateStoreService with a day not read yet (LEV-665)', () => {
  let vault: NoteVault
  let service: DayStateServiceAPI
  let store: DayStateStoreService

  beforeEach(() => {
    vault = new NoteVault()
    const day: DayState = {
      duplicatedInstances: [{ instanceId: 'copy', originalPath: 'Exercise.md', timestamp: 1, createdMillis: 1 }],
      deletedInstances: [{ path: 'Stretch.md', instanceId: 'gone', deletionType: 'temporary', deletedAt: 1 }],
      hiddenRoutines: [{ path: 'Diary.md', instanceId: null, hiddenAt: 1 }],
      slotOverrides: { stored: 'none' },
      slotOverridesMeta: { stored: { slotKey: 'none', updatedAt: 1 } },
      orders: { 'stored::none': 100 },
      ordersMeta: { 'stored::none': { order: 100, updatedAt: 1 } },
      comments: [{ id: 'stored', at: 1, text: 'stored', updatedAt: 1 }],
    }
    vault.write(MONTH, JSON.stringify({ days: { [DAY]: day }, metadata: { version: '1.0', lastUpdated: '2026-12-16T00:00:00.000Z' } }))
    service = createPlugin(vault).dayStateService
    store = new DayStateStoreService({
      dayStateService: service,
      getCurrentDateString: () => DAY,
      parseDateString: (key) => new Date(`${key}T00:00:00`),
    })
  })

  const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
  const saved = () => (JSON.parse(vault.files.get(MONTH)?.text ?? '') as { days: Record<string, DayState> }).days[DAY]
  const texts = (day: DayState) => (day.comments ?? []).map(({ text }) => text)
  const hidden = (day: DayState) => day.hiddenRoutines.map((entry: HiddenRoutine) => entry.path)

  test('a comment stays when taking back a copy reads the day first', async () => {
    store.addComment({ text: 'mine' }, DAY)
    await store.mutateSnapshot(DAY, (day) => {
      day.duplicatedInstances = day.duplicatedInstances.filter(({ instanceId }) => instanceId !== 'copy')
    })
    await settle()

    expect(texts(saved())).toEqual(['stored', 'mine'])
    expect(texts(store.getStateFor(DAY))).toEqual(['stored', 'mine'])
    expect(saved().duplicatedInstances).toEqual([])
    expect(hidden(saved())).toEqual(['Diary.md'])
  })

  test('a change waiting for its save is in that save when the day came in hand meanwhile', async () => {
    store.getStateFor(DAY).comments = [{ id: 'mine', at: 2, text: 'mine', updatedAt: 2 }]
    await store.mutateSnapshot(DAY, () => undefined)
    await store.persist(DAY)

    expect(texts(saved())).toEqual(['stored', 'mine'])
  })

  test('copies, slots and orders changed before the day is read are saved next to the stored ones', async () => {
    const day = store.getStateFor(DAY)
    day.duplicatedInstances.push({ instanceId: 'mine', originalPath: 'Walk.md', timestamp: 2, createdMillis: 2 })
    day.slotOverrides.mine = '8:00-12:00'
    day.slotOverridesMeta = { mine: { slotKey: '8:00-12:00', updatedAt: 2 } }
    day.orders['mine::8:00-12:00'] = 200
    day.ordersMeta = { 'mine::8:00-12:00': { order: 200, updatedAt: 2 } }
    await store.persist(DAY)

    expect(saved().duplicatedInstances.map(({ instanceId }) => instanceId)).toEqual(['copy', 'mine'])
    expect(saved()).toMatchObject({
      slotOverrides: { stored: 'none', mine: '8:00-12:00' },
      slotOverridesMeta: { stored: { slotKey: 'none', updatedAt: 1 }, mine: { slotKey: '8:00-12:00', updatedAt: 2 } },
      orders: { 'stored::none': 100, 'mine::8:00-12:00': 200 },
      ordersMeta: { 'stored::none': { order: 100, updatedAt: 1 }, 'mine::8:00-12:00': { order: 200, updatedAt: 2 } },
    })
  })

  test('saving a change to another day leaves the current day current', async () => {
    const current = await store.ensure(DAY)
    store.addComment({ text: 'for the next day' }, '2026-12-17')
    await settle()

    expect(store.getCurrentKey()).toBe(DAY)
    expect(store.getCurrent()).toBe(current)
  })

  test('saves of another day forgotten while it is read leave the current day current', async () => {
    await store.ensure(DAY)
    const load = service.loadDay.bind(service)
    jest.spyOn(service, 'loadDay').mockImplementationOnce(async (date) => {
      await settle()
      return load(date)
    })
    store.addComment({ text: 'first' }, '2026-12-17')
    store.clear('2026-12-17')
    store.addComment({ text: 'second' }, '2026-12-17')
    await settle()
    await settle()

    expect(store.getCurrentKey()).toBe(DAY)
    expect(texts(await store.ensure('2026-12-17'))).toEqual(['first', 'second'])
  })

  test('a routine hidden just before its note is renamed is hidden under the new name', async () => {
    store.setHidden([...store.getHidden(DAY), { path: 'Old.md', instanceId: null, hiddenAt: 2 }], DAY)
    await store.renameTaskPath('Old.md', 'New.md')
    await settle()

    expect(hidden(saved())).toEqual(['Diary.md', 'New.md'])
  })

  test('deletion marks taken before the day was forgotten are not written twice', async () => {
    await store.ensure(DAY)
    const marks = [...store.getDeleted(DAY)]
    store.clear(DAY)
    store.setDeleted([...marks, { path: 'Walk.md', instanceId: 'mine', deletionType: 'temporary', deletedAt: 2 }], DAY)
    await settle()

    expect(saved().deletedInstances.map(({ instanceId }) => instanceId).sort()).toEqual(['gone', 'mine'])
    expect(texts(saved())).toEqual(['stored'])
  })

  test('a day handed out before it was read holds the stored day afterwards, and changes made through it are saved', async () => {
    const early = store.getStateFor(DAY)
    expect(texts(early)).toEqual([])

    expect(await store.ensure(DAY)).toBe(early)
    expect(texts(early)).toEqual(['stored'])
    early.hiddenRoutines.push({ path: 'Walk.md', instanceId: null, hiddenAt: 2 })
    await store.persist(DAY)

    expect(hidden(saved())).toEqual(['Diary.md', 'Walk.md'])
    expect(texts(saved())).toEqual(['stored'])
  })

  test('a day in hand is given without reading the file, also right after a change made before it was read', async () => {
    store.getStateFor(DAY).comments = [{ id: 'mine', at: 2, text: 'mine', updatedAt: 2 }]
    const held = await store.mutateSnapshot(DAY, () => undefined)
    const load = jest.spyOn(service, 'loadDay').mockRejectedValue(new Error('cannot read'))

    expect(await store.ensure(DAY)).toBe(held)
    expect(await store.ensure(DAY)).toBe(held)
    expect(texts(held)).toEqual(['stored', 'mine'])
    expect(load).not.toHaveBeenCalled()
  })

  test('a change waits through a failed read and is added once the day is read', async () => {
    store.getStateFor(DAY).comments = [{ id: 'mine', at: 2, text: 'mine', updatedAt: 2 }]
    const load = jest.spyOn(service, 'loadDay').mockRejectedValueOnce(new Error('cannot read'))

    await expect(store.persist(DAY)).rejects.toThrow('cannot read')
    expect(texts(saved())).toEqual(['stored'])
    await store.persist(DAY)
    await store.persist(DAY)

    expect(texts(saved())).toEqual(['stored', 'mine'])
    expect(load).toHaveBeenCalledTimes(2)
  })
})
