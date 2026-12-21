/* global expect, test -- Jest supplies these in jsdom outside the default test glob. */
const {
  setup, a, b, month, oldPath, newPath, preserved, comment, deletion, initial, edit,
  staleSave, freshSave, orderedSaves, DayStateUnreadableError, setImmediate,
} = require('./day-state.harness.cjs')

test('background open cannot release a failed view', staleSave)
test('reload the failed view and persist its latest comment', freshSave)
test.each([[a, b], [b, a]])('save %s while %s reloads', orderedSaves)

test('reuse restores temporary deletion on the refreshed view', async () => {
  const h = setup()
  const first = h.open()
  h.failReads(true)
  await first.getDayState(a)
  h.failReads(false)
  const second = h.open()
  second.dayStateManager.clear()
  await second.getDayState(a)
  await second.taskReuseService.reuseTaskAtDate(oldPath, a, 'none')
  const days = h.read()
  expect(days[a].deletedInstances[0].restoredAt).toBeGreaterThan(10)
  expect(days[a].duplicatedInstances[0].originalPath).toBe(oldPath)
  expect(days[a].comments).toEqual([comment('first')])
  expect(days[b].comments).toEqual([comment('second')])
})

test('rename reads the old month before a pending save lands', async () => {
  const h = setup()
  const first = h.open()
  const second = h.open()
  const writing = h.pause('write')
  const saving = edit(first, b)
  await writing.at
  const wait = h.pause('read')
  const renaming = second.dayStateManager.renameTaskPath(oldPath, newPath)
  await setImmediate()
  writing.resume()
  await saving
  await wait.at
  expect(h.read()[b].comments).toContainEqual(comment('latest-' + b))
  wait.resume()
  await renaming
  const days = h.read()
  preserved(days, true)
  expect(days[b].comments).toContainEqual(comment('latest-' + b))
})

test('failed read cannot write while file stays unreadable', async () => {
  const h = setup()
  const view = h.open()
  h.failReads(true)
  await expect(edit(view, a)).rejects.toBeInstanceOf(DayStateUnreadableError)
  expect(h.writes).toHaveLength(0)
  preserved(h.read())
})

test('reuse cannot save through a stale handle after background reload', async () => {
  const h = setup()
  const first = h.open()
  h.failReads(true)
  await first.getDayState(a)
  h.failReads(false)
  const second = h.open()
  second.dayStateManager.clear()
  await edit(second, b)
  await expect(first.taskReuseService.reuseTaskAtDate(oldPath, a, 'none'))
    .rejects.toBeInstanceOf(DayStateUnreadableError)
  preserved(h.read())
  expect(h.read()[b].comments).toContainEqual(comment('latest-' + b))
})

test('rename during a pending save retains the new path', async () => {
  const h = setup()
  const first = h.open()
  const second = h.open()
  const wait = h.pause('write')
  const saving = edit(first, b)
  await wait.at
  const rename = second.dayStateManager.renameTaskPath(oldPath, newPath)
  await setImmediate()
  wait.resume()
  await Promise.all([saving, rename])
  const days = h.read()
  expect(days[b].comments).toContainEqual(comment('latest-' + b))
  preserved(days, true)
})

function merge(view) {
  view.pendingExternalMergeMonthKeys.add(month)
  view.pendingReloadAfterBarrier = true
  view.reloadTasksAndRestore = async () => undefined
  return view.processBarrierPendingExternalChanges()
}

test.each(['read', 'write'])('merge same month at %s', async op => {
  const h = setup()
  const first = h.open()
  const second = h.open()
  await first.getDayState(a)
  await second.getDayState(b)
  const remote = initial()
  remote.days[b].comments.push(comment('incoming'))
  h.put(remote)
  const wait = h.pause(op)
  const saving = () => edit(first, a)
  const importing = () => merge(second)
  const early = op === 'read' ? importing() : saving()
  await wait.at
  const late = op === 'read' ? saving() : importing()
  await setImmediate()
  wait.resume()
  await Promise.all([early, late])
  const days = h.read()
  preserved(days)
  expect(days[a].comments).toContainEqual(comment('latest-' + a))
  expect(days[b].comments).toContainEqual(comment('incoming'))
})

function backup() {
  const data = initial()
  data.days[b].comments = [comment('restored')]
  return JSON.stringify(data)
}

test.each(['warm', 'cold'])('save after restore starts with %s cache', async mode => {
  const h = setup()
  const first = h.open()
  const second = h.open()
  await first.getDayState(a)
  await second.getDayState(b)
  const wait = h.pause('write')
  const restore = h.files.restoreMonth(month, backup())
  await wait.at
  if (mode === 'cold') second.dayStateManager.clear()
  const saving = edit(first, a)
  await setImmediate()
  wait.resume()
  await Promise.all([restore, saving])
  const days = h.read()
  expect(h.writes[0][b].comments).toEqual([comment('restored')])
  expect(days[a].comments).toContainEqual(comment('latest-' + a))
  expect(days[a].deletedInstances).toContainEqual(deletion)
  expect(days[b].comments).toEqual([comment('restored')])
})

test('restore queued behind a save replaces the whole month', async () => {
  const h = setup()
  const first = h.open()
  const wait = h.pause('write')
  const saving = edit(first, a)
  await wait.at
  const restoring = h.files.restoreMonth(month, backup())
  wait.resume()
  await Promise.all([saving, restoring])
  expect(h.writes[0][a].comments).toContainEqual(comment('latest-' + a))
  const days = h.read()
  expect(days[a].comments).toEqual([comment('first')])
  expect(days[b].comments).toEqual([comment('restored')])
  expect(days[a].deletedInstances).toContainEqual(deletion)
})

require('./day-state.routes.cjs')({ setup, a, b, month, backup, oldPath, newPath, preserved })
