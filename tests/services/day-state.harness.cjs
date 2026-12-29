/* global afterEach, document, expect, jest -- Jest supplies these in jsdom outside the default test glob. */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setImmediate } = require('node:timers/promises')
const { LogView } = require('@/features/log/views/LogView')
const { DayStatePersistenceService } = require('@/services/DayStatePersistenceService')
const { TaskChuteView } = require('@/features/core/views/TaskChuteView')
const { DayStateUnreadableError } = require('@/services/dayState/DayStateUnreadableError')
const { NoteVault, createPlugin } = require('@tests/views/taskchute-view/noteEventsHarness')

const month = '2026-05'
const a = month + '-01'
const b = month + '-02'
const oldPath = 'TaskChute/Task/old.md'
const newPath = 'TaskChute/Task/new.md'
const statePath = 'TaskChute/Log/2026-05-state.json'
const deletion = { path: oldPath, deletionType: 'temporary', instanceId: 'first', deletedAt: 10 }
const comment = text => ({ id: text, text, at: 10, updatedAt: 10 })
const day = text => ({
  comments: [comment(text)], deletedInstances: [], duplicatedInstances: [], hiddenRoutines: [],
  orders: {}, slotOverrides: {},
})
const initial = () => ({ days: {
  [a]: { ...day('first'), deletedInstances: [deletion] },
  [b]: day('second'),
}, metadata: { version: '1.0', lastUpdated: '2026-05-01T00:00:00.000Z' } })

let folder
afterEach(() => {
  jest.useRealTimers()
  if (folder) fs.rmSync(folder, { recursive: true, force: true })
  folder = undefined
})

function setup({ immediateWrites = false, traceReads = false } = {}) {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'day-state-'))
  const disk = path.join(folder, '2026-05-state.json')
  const vault = new NoteVault()
  const plugin = createPlugin(vault)
  const api = plugin.app.vault
  const raw = () => fs.readFileSync(disk, 'utf8')
  const read = () => JSON.parse(raw()).days
  const put = data => {
    fs.writeFileSync(disk, JSON.stringify(data))
    vault.write(statePath, raw())
  }
  put(initial())
  vault.note(oldPath, { taskId: 'task-1' })
  const writes = []
  const reads = []
  let unreadable = false
  let failOnce = false
  let wait
  function pause(op, count = 1) {
    const entered = Promise.withResolvers()
    const release = Promise.withResolvers()
    wait = { op, entered, release, count }
    return { at: entered.promise, resume: release.resolve }
  }
  async function checkpoint(op) {
    if (wait?.op !== op) return
    const { entered, release } = wait
    if (--wait.count === 0) {
      wait = undefined
      entered.resolve()
    }
    await release.promise
  }
  const { read: otherRead, modify } = api
  api.read = async file => {
    if (file.path !== statePath) return otherRead(file)
    if (unreadable) throw new Error('temporary read error')
    if (failOnce) {
      failOnce = false
      reads.push({ afterWrites: writes.length, failed: true })
      throw new Error('transient additional read failure')
    }
    const bytes = raw()
    if (traceReads) reads.push({ afterWrites: writes.length, days: JSON.parse(bytes).days })
    await checkpoint('read')
    return bytes
  }
  api.modify = async (file, data) => {
    if (file.path !== statePath) return modify(file, data)
    if (!immediateWrites || wait?.op === 'write') await checkpoint('write')
    writes.push(JSON.parse(data).days)
    fs.writeFileSync(disk, data)
    vault.write(statePath, data)
  }
  const open = () => new TaskChuteView({ containerEl: document.createElement('div') }, plugin)
  return { open, plugin, vault, files: plugin.dayStateService, raw, read, put, writes, reads, pause,
    failReads: value => { unreadable = value }, failNextRead: value => { failOnce = value } }
}

async function readback(h) {
  const final = h.read()
  const fresh = new DayStatePersistenceService(h.plugin)
  const view = new LogView(h.plugin, document.createElement('div'))
  const reread = {}
  const log = {}
  for (const key of [a, b]) {
    reread[key] = await fresh.loadDay(fresh.getDateFromKey(key))
    log[key] = await view.loadDayComments(key)
  }
  return { final, reread, log }
}

async function edit(view, key) {
  const state = await view.getDayState(key)
  state.comments = [...(state.comments ?? []), comment('latest-' + key)]
  await view.persistDayState(key)
}

function preserved(days, renamed = false) {
  expect(days[a].comments).toContainEqual(comment('first'))
  expect(days[b].comments).toContainEqual(comment('second'))
  expect(days[a].deletedInstances).toContainEqual({ ...deletion, path: renamed ? newPath : oldPath })
}

async function background(view) {
  jest.useFakeTimers()
  view.currentDate = new Date(b + 'T12:00:00')
  view.containerEl = document.createElement('div')
  view.containerEl.createDiv()
  view.taskList = view.containerEl.createDiv()
  view.setupUI = view.ensureTimerService = view.setupAccentContrast = view.setupEventListeners = () => {}
  view.navigationController.initializeNavigationEventListeners = () => {}
  // ItemView's stub shadows the prototype. Keep the actual full reload.
  await TaskChuteView.prototype.onOpen.call(view)
}

async function staleSave() {
  const h = setup()
  const first = h.open()
  h.failReads(true)
  const stale = await first.getDayState(a)
  expect(stale.comments ?? []).toEqual([])
  h.failReads(false)
  const second = h.open()
  await background(second)
  await edit(second, b)
  stale.comments = [comment('stale')]
  const result = await first.persistDayState(a).catch(error => error)
  const days = h.read()
  expect(days[b].comments).toContainEqual(comment('latest-' + b))
  if (days[a].comments?.length === 1 && days[a].comments[0].id === 'stale' &&
      days[a].deletedInstances.length === 0 && result === undefined) {
    throw new Error('Lost first comment and temporary deletion to stale save')
  }
  expect(result).toBeInstanceOf(DayStateUnreadableError)
  expect(h.writes).toHaveLength(1)
  preserved(days)
}

async function freshSave() {
  const h = setup()
  const view = h.open()
  h.failReads(true)
  await view.getDayState(a)
  h.failReads(false)
  view.dayStateManager.clear()
  await edit(view, a)
  const days = h.read()
  preserved(days)
  if (h.writes.length === 0) throw new Error('Fresh save never reached the month file')
  expect(days[a].comments).toEqual([comment('first'), comment('latest-' + a)])
}

async function orderedSaves(one, two) {
  const h = setup()
  const first = h.open()
  const second = h.open()
  const wait = h.pause('write')
  const saving = edit(first, one)
  await wait.at
  second.dayStateManager.clear()
  const later = edit(second, two)
  await setImmediate()
  wait.resume()
  await Promise.all([saving, later])
  const days = h.read()
  preserved(days)
  expect(days[two].comments).toContainEqual(comment('latest-' + two))
  if (h.writes[0][one].comments.some(c => c.id === 'latest-' + one) &&
      !days[one].comments.some(c => c.id === 'latest-' + one)) {
    throw new Error('Second write discarded saved day ' + one)
  }
  expect(days[one].comments).toContainEqual(comment('latest-' + one))
}

module.exports = {
  setup, readback, a, b, month, oldPath, newPath, preserved, comment, deletion, initial, edit,
  staleSave, freshSave, orderedSaves, DayStateUnreadableError, setImmediate,
}
