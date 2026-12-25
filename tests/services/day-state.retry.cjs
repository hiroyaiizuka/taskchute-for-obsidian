/* global expect, process, test -- Jest supplies these outside the default test glob. */
const { setup, readback, a, b, month, comment, deletion, initial, setImmediate } = require('./day-state.harness.cjs')

test.each(['retryClean', 'retryAfterFailure'])('%s', async name => {
  const h = setup()
  const store = h.open().dayStateManager
  const other = h.open().dayStateManager
  const state = await store.ensure(a)
  await other.ensure(b)
  const before = h.read()
  const backup = initial()
  backup.days[a].comments[0].text = 'restored'
  backup.days[b].comments = [comment('backup')]

  const fault = new Error('one failed month write')
  const fail = name === 'retryAfterFailure'
  const submitted = []
  const files = store.options.dayStateService
  const saveDay = files.saveDay.bind(files)
  files.saveDay = (date, day) => {
    submitted.push(JSON.parse(JSON.stringify(day.comments)))
    return saveDay(date, day)
  }
  const attempts = []
  const api = h.plugin.app.vault
  const modify = api.modify
  api.modify = (file, data) => {
    const days = JSON.parse(data).days
    if (days[a].comments[0]?.text === 'edited') {
      attempts.push(days)
      if (fail && attempts.length === 1) return Promise.reject(fault)
    }
    return modify(file, data)
  }

  // Keep the real Store queue and observe its promises directly, including the rejection.
  const submit = (text, updatedAt) => {
    state.comments = [{ ...comment('first'), text, updatedAt }]
    return store.persist(a)
  }
  const first = h.pause('write')
  const earlier = submit('earlier', 20)
  await first.at
  const results = Promise.allSettled([earlier, submit('mid', 30), submit('edited', 40)])
  const restoring = h.files.restoreMonth(month, JSON.stringify(backup)).then(h.read)
  const delayed = h.pause('write')
  first.resume()
  await delayed.at
  await setImmediate()
  delayed.resume()
  const restored = await restoring
  const outcomes = await results
  const status = outcomes.map(result => result.status)
  store.clear()
  other.clear()
  const { final, reread, log } = await readback(h)
  process.stdout.write(JSON.stringify({
    name, before, writes: h.writes, restored, submitted, attempts, status, final, reread, log,
  }) + '\n')

  expect(status).toEqual(['fulfilled', fail ? 'rejected' : 'fulfilled', 'fulfilled'])
  if (fail) expect(outcomes[1].reason).toBe(fault)
  const edited = [{ ...comment('first'), text: 'edited', updatedAt: 40 }]
  expect(submitted).toEqual([[{ ...comment('first'), text: 'earlier', updatedAt: 20 }], edited, edited])
  expect(attempts[0]?.[a].comments).toEqual(edited)
  expect(restored[a].comments).toEqual(backup.days[a].comments)
  expect(restored[a].deletedInstances).toEqual([deletion])
  expect(restored[b].comments).toEqual(backup.days[b].comments)
  for (const days of [final, reread]) {
    expect(days[a]?.comments).toEqual(edited)
    expect(days[a]?.deletedInstances).toEqual([deletion])
    expect(days[b]?.comments).toEqual(backup.days[b].comments)
  }
  expect(log[a]).toEqual(edited)
  expect(log[b]).toEqual(backup.days[b].comments)
})
