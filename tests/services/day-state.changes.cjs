/* global test -- Jest supplies this outside the default test glob. */
const { checkImport } = require('./day-state.imports.cjs')
const { notifyDuringRename } = require('./day-state.notify.cjs')

test.each(['editSingle', 'deleteSingle', 'editTwice', 'deleteTwice', 'appendTwice'])('%s', async name => {
  const now = Date.UTC(2026, 4, 2, 8)
  const initial = { id: 'incoming', text: 'incoming', at: now - 1000, updatedAt: now - 1000 }
  const latest = name === 'appendTwice'
    ? { id: 'later', text: 'later', at: now, updatedAt: now }
    : { ...initial, updatedAt: now, ...(name.startsWith('edit') ? { text: 'edited' } : { deletedAt: now }) }
  const updates = name.endsWith('Twice') ? [initial, latest] : [latest]
  await checkImport(name, undefined, notifyDuringRename, updates)
})
