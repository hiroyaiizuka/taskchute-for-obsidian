/* global expect, process, test -- Jest supplies these outside the default test glob. */
const {
  setup, readback, a, b, month, oldPath, newPath, comment, deletion, initial, edit, setImmediate,
} = require('./day-state.harness.cjs')

test.each(['renamePending', 'laterSync'])('%s', async name => {
  const rename = name === 'renamePending'
  const h = setup({ traceReads: true })
  const input = initial()
  const hidden = { path: oldPath, instanceId: null, hiddenAt: 10 }
  if (rename) input.days[a].hiddenRoutines = [hidden]
  h.put(input)
  const first = h.open()
  const second = h.open()
  await first.getDayState(a)
  await second.getDayState(b)
  const merge = () => second.dayStateManager.options.dayStateService.mergeExternalChange(month)
  input.days[b].comments.push(comment('incoming'))
  h.put(input)
  const before = h.read()
  h.reads.length = 0
  const gate = h.pause(rename ? 'write' : 'read')
  let external
  if (rename) {
    const changing = first.dayStateManager.renameTaskPath(oldPath, newPath)
    await gate.at
    const importing = merge()
    await setImmediate()
    gate.resume()
    await Promise.all([changing, importing])
  } else {
    const importing = merge()
    await gate.at
    await edit(first, a)
    input.days[b].comments.push(comment('later'))
    h.put(input)
    external = h.read()
    gate.resume()
    await importing
    await merge()
  }

  const reads = h.reads.slice()
  const { final, reread, log } = await readback(h)
  const store = h.open().dayStateManager
  store.clear()
  const loaded = { [a]: await store.ensure(a), [b]: await store.ensure(b) }
  const isHidden = path => store.isHidden({ dateKey: a, instanceId: 'another-task', path })
  const visibility = { oldHidden: isHidden(oldPath), newHidden: isHidden(newPath) }
  process.stdout.write(JSON.stringify({
    name, before, reads, external, writes: h.writes, final, reread, log, loaded, visibility,
  }) + '\n')

  const one = [comment('first')]
  if (!rename) one.push(comment('latest-' + a))
  const two = [comment('second'), comment('incoming')]
  if (!rename) two.push(comment('later'))
  for (const days of [final, reread, loaded]) {
    expect(days[a]?.comments).toEqual(one)
    expect(days[b]?.comments).toEqual(two)
    expect(days[a]?.deletedInstances).toEqual([{ ...deletion, path: rename ? newPath : oldPath }])
  }
  expect(log[a]).toEqual(one)
  expect(log[b]).toEqual(two)
  expect(visibility).toEqual({ oldHidden: false, newHidden: rename })
  if (rename) {
    for (const days of [final, reread, loaded]) {
      expect(days[a].hiddenRoutines).toEqual([{ ...hidden, path: newPath }])
    }
  }
})
