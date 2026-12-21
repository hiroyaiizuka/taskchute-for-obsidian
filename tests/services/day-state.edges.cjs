/* global expect, jest, process, test -- Jest supplies these outside the default test glob. */
const {
  setup, readback, a, b, month, oldPath, newPath, comment, deletion, initial, edit, setImmediate,
} = require('./day-state.harness.cjs')

async function verify(h, name, before, expected, trace) {
  const { final, reread, log } = await readback(h)
  process.stdout.write(JSON.stringify({ name, before, trace, writes: h.writes, final, reread, log }) + '\n')
  for (const days of [final, reread]) {
    expect(days[a]?.comments).toEqual(expected.one)
    expect(days[b]?.comments).toEqual(expected.two)
    expect(days[a]?.deletedInstances).toEqual([{ ...deletion, path: expected.path }])
  }
  expect(log[a]).toEqual(expected.one)
  expect(log[b]).toEqual(expected.two)
}

test.each(['releaseFirst', 'appendFirst'])('%s', async name => {
  const h = setup({ immediateWrites: true })
  const first = h.open().dayStateManager
  const second = h.open().dayStateManager
  await first.ensure(a)
  await second.ensure(b)
  const before = h.read()
  const raw = h.raw()
  const gate = Promise.withResolvers()
  // Return the actual deferred promise. An async wrapper changes the microtask order.
  const read = jest.spyOn(h.plugin.app.vault, 'read').mockReturnValueOnce(gate.promise)
  const save = jest.spyOn(second, 'persist')
  const rename = first.renameTaskPath(oldPath, newPath)
  expect(read).toHaveBeenCalledWith(expect.objectContaining({ path: 'TaskChute/Log/' + month + '-state.json' }))
  if (name === 'releaseFirst') gate.resolve(raw)
  const added = second.addComment({ text: 'added', at: 20 }, b)
  if (name === 'appendFirst') gate.resolve(raw)
  expect(added).toBeTruthy()
  expect(save).toHaveBeenCalledTimes(1)
  await Promise.all([rename, save.mock.results[0].value])
  await verify(h, name, before, {
    one: [comment('first')], two: [comment('second'), added], path: newPath,
  }, { read: before })
})

function merge(view) {
  view.pendingExternalMergeMonthKeys.add(month)
  view.pendingReloadAfterBarrier = true
  view.reloadTasksAndRestore = async () => undefined
  return view.processBarrierPendingExternalChanges()
}

test.each(['read', 'write'])('merge same month at %s', async op => {
  const h = setup({ traceReads: true })
  const first = h.open()
  const second = h.open()
  await first.getDayState(a)
  await second.getDayState(b)
  const remote = initial()
  remote.days[b].comments.push(comment('incoming'))
  h.put(remote)
  const before = h.read()
  h.reads.length = 0
  const wait = h.pause(op)
  const saving = () => edit(first, a)
  const importing = () => merge(second)
  const early = op === 'read' ? importing() : saving()
  await wait.at
  const readsAtPause = h.reads.length
  const late = op === 'read' ? saving() : importing()
  await setImmediate()
  const readsAtRelease = h.reads.length
  wait.resume()
  await Promise.all([early, late])
  await verify(h, 'merge same month at ' + op, before, {
    one: [comment('first'), comment('latest-' + a)],
    two: [comment('second'), comment('incoming')], path: oldPath,
  }, { readsAtPause, readsAtRelease, reads: h.reads.slice() })
})
