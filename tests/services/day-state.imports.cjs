/* global expect, process -- Jest supplies these outside the default test glob. */
const {
  setup, readback, a, b, month, oldPath, newPath, comment, deletion, initial, edit, setImmediate,
} = require('./day-state.harness.cjs')

// The fixture timestamps are identical. Compare the full multiset without a tie-break rule.
function sorted(comments) {
  return comments?.slice().sort((x, y) => x.id.localeCompare(y.id))
}

async function checkImport(name, onFailure = undefined, duringRename = undefined, updates = undefined) {
  const rename = name === 'renamePending' || Boolean(duringRename)
  const restore = name === 'restoreRead' || name === 'restorePending'
  const rereading = onFailure || name === 'rereadClean' || name === 'rereadFailure'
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
  const deliver = (item = comment('incoming')) => {
    input.days[b].comments = [...input.days[b].comments.filter(entry => entry.id !== item.id), item]
    if (updates) input.metadata.lastUpdated = new Date(item.updatedAt).toISOString()
    h.put(input)
    return h.read()
  }
  if (!duringRename || name === 'renamePrior') deliver()
  const before = h.read()
  h.reads.length = 0
  const backup = initial()
  backup.days[a].comments = [comment('restored')]
  backup.days[b].comments = [comment('backup')]
  const replace = () => h.files.restoreMonth(month, JSON.stringify(backup))
  const gate = h.pause(rename || name === 'restorePending' ? 'write' : 'read')
  let external
  let probe
  if (duringRename) {
    external = await duringRename({ h, first, second, gate, deliver, prior: name === 'renamePrior', updates })
  } else if (rename || name === 'restorePending') {
    const changing = rename ? first.dayStateManager.renameTaskPath(oldPath, newPath) : replace()
    await gate.at
    const importing = merge()
    await setImmediate()
    gate.resume()
    await Promise.all([changing, importing])
  } else {
    const importing = merge()
    await gate.at
    if (restore) {
      await replace()
    } else if (rereading) {
      await edit(first, a)
      probe = { saved: h.read(), start: h.reads.length, savedWrites: h.writes.length }
      h.failNextRead(Boolean(onFailure) || name === 'rereadFailure')
    } else {
      await edit(first, a)
      const next = name === 'laterOnly' ? initial() : input
      next.days[b].comments.push(comment('later'))
      h.put(next)
      external = h.read()
    }
    gate.resume()
    await importing
    if (probe) {
      h.failNextRead(false)
      probe.additionalReads = h.reads.length - probe.start
      probe.failures = h.reads.filter(row => row.failed).length
      probe.beforeNotification = h.writes.length
      probe.notification = h.reads.length
    }
    if (onFailure) return onFailure({ name, h, first, second, before, probe, backup, replace })
    if (!restore) await merge()
    if (probe) {
      probe.notificationReads = h.reads.length - probe.notification
      probe.notificationWrites = h.writes.length - probe.beforeNotification
    }
  }

  const reads = h.reads.slice()
  const { final, reread, log } = await readback(h)
  const store = h.open().dayStateManager
  store.clear()
  const loaded = { [a]: await store.ensure(a), [b]: await store.ensure(b) }
  const isHidden = path => store.isHidden({ dateKey: a, instanceId: 'another-task', path })
  const visibility = { oldHidden: isHidden(oldPath), newHidden: isHidden(newPath) }
  process.stdout.write(JSON.stringify({
    name, before, reads, external, probe, writes: h.writes, final, reread, log, loaded, visibility,
  }) + '\n')

  if (updates && !external.reached) throw new Error('UNREACHED rename input on both views')
  const one = restore ? backup.days[a].comments : [comment('first')]
  const two = restore ? backup.days[b].comments : [comment('second'), updates?.at(-1) ?? comment('incoming')]
  if (name === 'appendTwice') two.push(updates[0])
  if (!restore && !rename) {
    one.push(comment('latest-' + a))
    if (!rereading) two.push(comment('later'))
  }
  if (probe) {
    expect(reads[0].days).toEqual(before)
    expect(probe.savedWrites).toBeGreaterThan(0)
    expect(sorted(probe.saved[a].comments)).toEqual(sorted(one))
    expect(probe.notificationReads).toBeGreaterThan(0)
    const next = reads[probe.notification]
    expect(next.days).toBeDefined()
    if (probe.failures) {
      expect(reads[probe.start]).toEqual({ failed: true, afterWrites: probe.savedWrites })
      expect(probe.beforeNotification).toBe(probe.savedWrites)
      expect(next.afterWrites).toBe(probe.savedWrites)
    }
  }
  for (const days of [final, reread, loaded]) {
    expect(sorted(days[a]?.comments)).toEqual(sorted(one))
    expect(sorted(days[b]?.comments)).toEqual(sorted(two))
    expect(days[a]?.deletedInstances).toEqual([{ ...deletion, path: rename ? newPath : oldPath }])
  }
  expect(sorted(log[a])).toEqual(sorted(one))
  expect(sorted(log[b])).toEqual(sorted(two.filter(item => item.deletedAt === undefined)))
  expect(visibility).toEqual({ oldHidden: false, newHidden: rename })
  if (name === 'rereadFailure' && !probe.failures) throw new Error('UNREACHED additional read failure')
  if (probe) expect(probe.failures).toBe(name === 'rereadFailure' ? 1 : 0)
  if (rename) {
    for (const days of [final, reread, loaded]) {
      expect(days[a].hiddenRoutines).toEqual([{ ...hidden, path: newPath }])
    }
  }
}

module.exports = { checkImport, sorted }
