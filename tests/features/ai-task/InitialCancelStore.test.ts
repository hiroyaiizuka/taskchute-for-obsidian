import { AiRunSessionStateStore } from '@/features/ai-task/services/AiRunSessionStateStore'
import type { BeforeFirst } from '@/features/ai-task/types'

const oldKey = 'taskchute-plus.258-local47.before'
const trialKey = oldKey + '177'
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

function device() {
  const data = new Map<string, unknown>()
  const bridge = {
    loadLocalStorage: jest.fn((key: string) => data.get(key)),
    saveLocalStorage: jest.fn((key: string, value: unknown) => { data.set(key, copy(value)) }),
  }
  const restart = () => new AiRunSessionStateStore(bridge)
  return { data, bridge, restart, store: restart() }
}

function initial(n = 1): BeforeFirst {
  return {
    owner: { runId: 'run' + n, tabId: 'abcd1234-0000-4000-8000-00000000000' + n, host: 'claude', surface: 'right' },
    unissued: true, revision: 1, draft: 'draft',
    rows: ['A', 'B'].map(id => ({ id, text: 'same\nbody', attempt: 1, evidence: 'notDelivered', intent: 'closed', hasImage: false })),
  }
}

function reserve(entry: BeforeFirst, id: string): BeforeFirst {
  return { ...entry, revision: entry.revision + 1, rows: entry.rows.map(row => row.id !== id ? row :
    { ...row, attempt: row.attempt + 1, evidence: 'unknown', intent: 'unverified' }) }
}

function cancel(entry: BeforeFirst): BeforeFirst {
  return { ...entry, revision: entry.revision + 1, rows: entry.rows.map(row => row.intent !== 'unverified' ? row :
    { ...row, evidence: 'notDelivered', intent: 'cancelled' }) }
}

function pending() {
  const d = device()
  const entry = initial()
  expect(d.store.saveBeforeFirst(entry)).toBe('saved')
  const reserved = reserve(entry, 'A')
  expect(d.store.changeBeforeFirst(entry, reserved)).toBe(true)
  return { ...d, entry, reserved, cancelled: cancel(reserved) }
}

it('cancels only the selected attempt and permits another row after a fresh read', () => {
  const { store, data, restart, entry, reserved, cancelled } = pending()
  expect(store.changeBeforeFirst(reserved, cancelled)).toBe(true)
  expect(data.has(oldKey)).toBe(false)
  expect(data.get(trialKey)).toEqual([cancelled])
  expect(store.changeBeforeFirst(reserved, cancelled)).toBe(false)
  expect(store.changeBeforeFirst(entry, reserved)).toBe(false)
  const again = restart()
  const [value] = again.readBeforeFirst()!
  expect(value).toEqual(cancelled)
  const other = reserve(value, 'B')
  expect(again.changeBeforeFirst(value, other)).toBe(true)
  expect(other.rows[0]).toEqual(cancelled.rows[0])
  expect(other.rows[1].attempt).toBe(2)
  const linked = { ...other, revision: 5, targetRun: 'target' }
  expect(again.changeBeforeFirst(other, linked)).toBe(true)
  expect(again.changeBeforeFirst(linked, cancel(linked))).toBe(false)
  expect(again.changeBeforeFirst(other, cancel(other))).toBe(false)
  expect(restart().readBeforeFirst()).toEqual([linked])
  expect(again.changeBeforeFirst(linked)).toBe(true)
  expect(restart().readBeforeFirst()).toEqual([])
})

it('keeps the attempt on cancellation and increments only on a new reservation', () => {
  const { store, reserved, cancelled } = pending()
  expect(store.changeBeforeFirst(reserved, cancelled)).toBe(true)
  const next = reserve(cancelled, 'A')
  expect(store.changeBeforeFirst(cancelled, next)).toBe(true)
  expect(store.changeBeforeFirst(next, cancel(next))).toBe(true)
  expect(store.readBeforeFirst()![0].rows.map(r => r.attempt)).toEqual([3, 1])
})

it('preserves legacy versions one through three without migrating or unlocking them', () => {
  const { data, store, bridge } = device()
  const old = [initial(2), reserve(initial(3), 'A'), { ...reserve(initial(4), 'B'), revision: 3, targetRun: 'target' }]
  data.set(oldKey, copy(old))
  expect(store.readBeforeFirst()).toEqual(old)
  expect(store.changeBeforeFirst(old[1], cancel(old[1]))).toBe(false)
  expect(store.saveBeforeFirst(old[0])).toBe('saved')
  expect(store.saveBeforeFirst(initial())).toBe('saved')
  expect(data.get(oldKey)).toEqual(old)
  expect(data.get(trialKey)).toEqual([initial()])
  expect(bridge.saveLocalStorage).toHaveBeenCalledTimes(1)
  expect(store.readBeforeFirst()).toEqual([...old, initial()])
})

it('identifies an exact trial copy and fails closed on either unreadable key or duplicate identity', () => {
  const { store, data, reserved, cancelled, bridge } = pending()
  expect(store.isTrialBeforeFirst(copy(reserved))).toBe(true)
  expect(store.isTrialBeforeFirst({ ...reserved, draft: 'other' })).toBe(false)
  const other = initial(2)
  for (const bad of [
    [{}], [reserved], [{ ...other, owner: { ...other.owner, runId: reserved.owner.runId } }],
    [{ ...other, owner: { ...other.owner, tabId: reserved.owner.tabId } }],
  ]) {
    data.set(oldKey, bad)
    expect(store.readBeforeFirst()).toBeUndefined()
    expect(store.isTrialBeforeFirst(reserved)).toBe(false)
    expect(store.changeBeforeFirst(reserved, cancelled)).toBe(false)
    expect(store.saveBeforeFirst(initial(3))).toBe('unavailable')
    expect(data.get(trialKey)).toEqual([reserved])
  }
  data.set(oldKey, [other])
  expect(store.isTrialBeforeFirst(other)).toBe(false)
  bridge.loadLocalStorage.mockImplementationOnce(() => { throw Error('read') })
  expect(store.isTrialBeforeFirst(reserved)).toBe(false)
  data.set(trialKey, [reserved, reserved])
  expect(store.isTrialBeforeFirst(reserved)).toBe(false)
  data.set(trialKey, [null])
  expect(store.readBeforeFirst()).toBeUndefined()
  expect(store.saveBeforeFirst(initial(3))).toBe('unavailable')
  expect(data.get(oldKey)).toEqual([other])
})

it('does not release a persisted reservation on restart or accept a copy as the active attempt', () => {
  const { store, reserved, cancelled, restart } = pending()
  const next = restart()
  const [recovered] = next.readBeforeFirst()!
  expect(recovered).toEqual(reserved)
  expect(next.changeBeforeFirst(recovered, cancelled)).toBe(false)
  expect(next.changeBeforeFirst(reserved, cancelled)).toBe(false)
  expect(store.changeBeforeFirst(copy(reserved), cancelled)).toBe(false)
  expect(store.changeBeforeFirst(reserved)).toBe(false)
  expect(store.readBeforeFirst()).toEqual([reserved])
})

it('does not infer cancellation from a legacy reservation even on the same store', () => {
  const { store, data } = device()
  const entry = initial()
  data.set(oldKey, [entry])
  const original = reserve(entry, 'B')
  expect(store.changeBeforeFirst(entry, original)).toBe(true)
  expect(store.isTrialBeforeFirst(original)).toBe(false)
  expect(store.changeBeforeFirst(original, cancel(original))).toBe(false)
  expect(data.get(oldKey)).toEqual([original])
  expect(data.has(trialKey)).toBe(false)
})

it('keeps issued, task, project, Bot and image rows on their old path', () => {
  const { store, data } = device()
  const entries = [1, 2, 3, 4, 5].map(initial)
  delete entries[0].unissued
  entries[0].owner.sessionId = 'issued'
  entries[1].owner.taskId = 'card'
  entries[1].owner.taskPath = 'card.md'
  entries[2].owner.project = 'project'
  entries[3].owner.surface = 'bot'
  entries[3].owner.bot = 'room'
  entries[3].botId = 'bot'
  entries[4].rows[1].hasImage = true
  for (const entry of entries) {
    expect(store.saveBeforeFirst(entry)).toBe('saved')
    expect(store.isTrialBeforeFirst(entry)).toBe(false)
  }
  expect(data.get(oldKey)).toEqual(entries)
  expect(data.has(trialKey)).toBe(false)
})

it('refuses extra edits, reordering, stale attempts and a second reservation without touching either row', () => {
  const { store, reserved, cancelled, data } = pending()
  const [a, b] = cancelled.rows
  for (const invalid of [
    { ...cancelled, revision: 4 }, { ...cancelled, draft: 'different' },
    { ...cancelled, owner: { ...cancelled.owner, host: 'codex' } },
    { ...cancelled, rows: [b, a] }, { ...cancelled, rows: [a] },
    { ...cancelled, rows: [a, { ...b, text: 'different' }] },
    { ...cancelled, rows: [{ ...a, attempt: 3 }, b] },
    { ...cancelled, rows: [{ ...a, id: 'other' }, b] },
    { ...cancelled, rows: [{ ...a, text: 'different' }, b] },
    { ...cancelled, rows: [{ ...a, hasImage: true }, b] },
    reserve(reserved, 'B'), reserve(reserved, 'A'),
  ]) {
    expect(store.changeBeforeFirst(reserved, invalid)).toBe(false)
    expect(data.get(trialKey)).toEqual([reserved])
  }
  expect(store.changeBeforeFirst(reserved, cancelled)).toBe(true)
  expect(store.changeBeforeFirst(reserved, { ...reserved, revision: 3, targetRun: 'late' })).toBe(false)
  expect(store.readBeforeFirst()).toEqual([cancelled])
})

it('rejects a race on either key between initial read and write, even on an unrelated row', () => {
  for (const key of [oldKey, trialKey]) {
    const { store, bridge, data, reserved, cancelled } = pending()
    const concurrent = initial(2)
    let reads = 0
    bridge.loadLocalStorage.mockImplementation(k => {
      if (k === key && ++reads === 2) data.set(k, key === oldKey ? [concurrent] : [reserved, concurrent])
      return data.get(k)
    })
    bridge.saveLocalStorage.mockClear()
    expect(store.changeBeforeFirst(reserved, cancelled)).toBe(false)
    expect(bridge.saveLocalStorage).not.toHaveBeenCalled()
    expect(store.readBeforeFirst()).toEqual(expect.arrayContaining([reserved, concurrent]))
  }
})

it('retains the original when a write fails and permits a retry of the exact cancellation', () => {
  const { store, reserved, cancelled, bridge, data } = pending()
  bridge.saveLocalStorage.mockImplementationOnce(() => { throw Error('write') })
  expect(store.changeBeforeFirst(reserved, cancelled)).toBe(false)
  expect(data.get(trialKey)).toEqual([reserved])
  expect(store.isTrialBeforeFirst(cancelled)).toBe(false)
  expect(store.changeBeforeFirst(reserved, cancelled)).toBe(true)
  expect(data.get(trialKey)).toEqual([cancelled])
})

it('reports a failed readback without replaying an already written cancellation', () => {
  const { store, reserved, cancelled, bridge } = pending()
  let reads = 0
  const load = bridge.loadLocalStorage.getMockImplementation()!
  bridge.loadLocalStorage.mockImplementation(k => {
    if (k === trialKey && ++reads === 3) throw Error('readback')
    return load(k)
  })
  bridge.saveLocalStorage.mockClear()
  expect(store.changeBeforeFirst(reserved, cancelled)).toBe(false)
  expect(store.isTrialBeforeFirst(reserved)).toBe(false)
  expect(store.isTrialBeforeFirst(cancelled)).toBe(true)
  expect(store.changeBeforeFirst(reserved, cancelled)).toBe(false)
  expect(bridge.saveLocalStorage).toHaveBeenCalledTimes(1)
})

it('checks the complete readback, including unrelated entries and the other storage key', () => {
  const { store, reserved, cancelled, bridge, data } = pending()
  bridge.saveLocalStorage.mockImplementationOnce((key, value) => {
    data.set(key, value)
    data.set(oldKey, [initial(2)])
  })
  expect(store.changeBeforeFirst(reserved, cancelled)).toBe(false)
  expect(store.readBeforeFirst()).toEqual([initial(2), cancelled])
})

it('rejects impossible trial states without normalizing or overwriting them', () => {
  const { data, store } = device()
  const waiting = initial()
  const held = reserve(waiting, 'A')
  for (const invalid of [
    { ...waiting, revision: 0 }, { ...held, revision: 1.5 }, { ...held, revision: Number.MAX_SAFE_INTEGER + 1 },
    { ...waiting, targetRun: 'target' }, { ...held, targetRun: '' },
    { ...held, rows: [{ ...held.rows[0], attempt: 1 }] },
    { ...waiting, rows: [{ ...waiting.rows[0], intent: 'cancelled' }] },
    { ...waiting, rows: [{ ...waiting.rows[0], attempt: 2 }] },
    { ...waiting, rows: [{ ...waiting.rows[0], hasImage: true }] },
    { ...waiting, owner: { ...waiting.owner, project: 'other' } },
    { ...waiting, extra: 'field' }, reserve(held, 'B'),
  ]) {
    data.set(trialKey, [invalid])
    expect(store.readBeforeFirst()).toBeUndefined()
    expect(store.saveBeforeFirst(initial(2))).toBe('unavailable')
    expect(data.get(trialKey)).toEqual([invalid])
  }
})

it('rejects a late link after a failed cancellation write and retries only cancellation', () => {
  const { store, reserved, cancelled, bridge } = pending()
  bridge.saveLocalStorage.mockImplementationOnce(() => { throw Error('offline') })
  expect(store.changeBeforeFirst(reserved, cancelled)).toBe(false)
  expect(store.changeBeforeFirst(reserved, { ...reserved, revision: 3, targetRun: 'late' })).toBe(false)
  expect(store.readBeforeFirst()).toEqual([reserved])
  expect(store.changeBeforeFirst(reserved, cancelled)).toBe(true)
})

it('rejects direct removal of an unlinked legacy reservation', () => {
  const { data, store } = device()
  const old = reserve(initial(), 'A')
  data.set(oldKey, [copy(old)])
  expect(store.changeBeforeFirst(old)).toBe(false)
  expect(data.get(oldKey)).toEqual([old])
})
