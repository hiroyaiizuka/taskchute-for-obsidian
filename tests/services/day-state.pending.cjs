/* global expect, process, test -- Jest supplies these outside the default test glob. */
const { readback, a, b, month, comment, deletion, initial } = require('./day-state.harness.cjs')
const { checkImport, sorted } = require('./day-state.imports.cjs')

// Observe the month entry separately from disk. Deduplication can hide a
// leaked entry, and a replacement must discard it before the next notice.
function pending(files) {
  const months = files.shared?.pendingComments
  if (!months) return 'unsupported'
  return months.has(month) ? Object.fromEntries(months.get(month)) : null
}

async function notifyPeer({ name, h, first, second, before, probe, backup, replace }) {
  const peer = first.dayStateManager.options.dayStateService
  const importer = second.dayStateManager.options.dayStateService
  const held = pending(peer)
  const restore = name === 'pendingRestore'
  const incoming = comment('incoming')
  const one = restore ? backup.days[a].comments : [comment('first'), comment('latest-' + a)]
  const two = restore ? backup.days[b].comments : [comment('second')]
  if (restore) {
    await replace()
  } else if (name === 'pendingPeer') {
    two.push(incoming)
  } else {
    const update = initial()
    const next = name === 'pendingLater' ? comment('later') : {
      ...incoming, updatedAt: 30, ...(name === 'pendingEdit' ? { text: 'edited' } : { deletedAt: 30 }),
    }
    update.days[b].comments.push(next)
    h.put(update)
    two.push(next)
    if (name === 'pendingLater') two.push(incoming)
  }
  const ready = pending(importer)
  const external = h.read()
  const writesBefore = h.writes.length
  const notice = h.reads.length
  await peer.mergeExternalChange(month)
  const notified = h.read()
  const remaining = pending(importer)
  const after = h.writes.length
  const duplicate = h.reads.length
  await importer.mergeExternalChange(month)
  const repeated = pending(peer)
  const reads = h.reads.slice()
  const { final, reread, log } = await readback(h)
  first.dayStateManager.clear()
  const loaded = { [a]: await first.getDayState(a), [b]: await first.getDayState(b) }
  process.stdout.write(JSON.stringify({
    name, before, probe, reads, held, external, ready, writesBefore, notice, notified, remaining, after,
    duplicate, repeated, writes: h.writes, final, reread, log, loaded,
  }) + '\n')

  if (!probe.failures) throw new Error('UNREACHED additional read failure')
  expect(peer).not.toBe(importer)
  expect(reads[0].days).toEqual(before)
  expect(probe.failures).toBe(1)
  expect(reads[probe.start]).toEqual({ failed: true, afterWrites: probe.savedWrites })
  expect(sorted(probe.saved[a].comments)).toEqual(sorted([comment('first'), comment('latest-' + a)]))
  expect(probe.beforeNotification).toBe(probe.savedWrites)
  if (!restore) expect(writesBefore).toBe(probe.savedWrites)
  expect(reads[notice]).toEqual({ days: external, afterWrites: writesBefore })
  expect(reads[duplicate].days).toEqual(notified)
  for (const days of [notified, final, reread, loaded]) {
    expect(sorted(days[a]?.comments)).toEqual(sorted(one))
    expect(sorted(days[b]?.comments)).toEqual(sorted(two))
    expect(days[a]?.deletedInstances).toEqual([deletion])
  }
  expect(sorted(log[a])).toEqual(sorted(one))
  expect(sorted(log[b])).toEqual(sorted(two.filter(item => item.deletedAt === undefined)))
  if (held === 'unsupported') throw new Error('UNREACHED pending comments')
  expect(held).toEqual({ [b]: [incoming] })
  expect(ready).toEqual(restore ? null : held)
  expect(remaining).toBeNull()
  expect(repeated).toBeNull()
}

test.each(['pendingPeer', 'pendingLater', 'pendingEdit', 'pendingDelete', 'pendingRestore'])(
  '%s', name => checkImport(name, notifyPeer),
)
