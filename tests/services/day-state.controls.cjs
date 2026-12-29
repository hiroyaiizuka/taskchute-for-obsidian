/* global expect, process, test -- Jest supplies these in jsdom outside the default test glob. */
const { staleSave, freshSave, orderedSaves, a, b } = require('./day-state.harness.cjs')

const control = process.env.DAY_STATE_CONTROL
if (!['old', 'guard', 'wait', 'suppress'].includes(control)) throw new Error('Unknown control')

if (control === 'old' || control === 'guard') {
  test('detect a stale write replacing both fields', async () => {
    await expect(staleSave()).rejects.toThrow('Lost first comment and temporary deletion to stale save')
  })
}
if (control === 'old' || control === 'wait') {
  test.each([[a, b], [b, a]])('detect loss of %s after saving %s', async (one, two) => {
    await expect(orderedSaves(one, two)).rejects.toThrow('Second write discarded saved day ' + one)
  })
}
if (control === 'suppress') {
  test('detect a fresh save that never writes', async () => {
    await expect(freshSave()).rejects.toThrow('Fresh save never reached the month file')
  })
}
