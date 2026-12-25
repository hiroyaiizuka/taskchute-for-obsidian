const { vault, row } = require('./timers.cjs')
const observe = require('./observe.cjs')
const without = (writes, timer) => writes.filter(rows => !rows.some(r => String(r) === String(timer)))

test.each(['refresh', 'stale'])('same day %s', async order => {
  const { open, disk, logs, writes } = vault()
  const reopen = () => open([row('A'), row('B')])
  let a = await reopen()
  const b = await reopen()
  await b.start('B', 1)
  const started = [['B', '2026-12-16T09:01:00.000Z']]
  expect(disk()).toEqual(started)
  if (order === 'refresh') a = await reopen()
  const before = a.active()
  expect(before).toEqual(order === 'refresh' ? started : [])
  const seen = writes.length
  await a.start('A', 2)
  const during = disk()
  expect(during.some(([id]) => id === 'A')).toBe(true)
  const stages = await a.stop('A')
  const after = disk()
  const lost = without(writes.slice(seen), started[0])
  const views = [(await reopen()).active(), (await reopen()).active()]
  const log = logs().map(r => [r.instanceId, r.startTime, r.stopTime])
  observe('02-' + order, { started, before, writes }, { during, stages, lost, after, views, log }, {
    stages: [['removed', started], ['logged', started]], lost: [],
    during: [['A', '2026-12-16T09:02:00.000Z'], ...started],
    after: started, views: [started, started], log: [['A', '09:02:00', '09:05:00']],
  })
})

test.each(['visible', 'background', 'external'])('stop only %s', async order => {
  const { open, disk, logs, writes, adapter } = vault()
  const reopen = () => open([row('A'), row('B')])
  let a = await reopen()
  await a.start('A', 1)
  if (order === 'external') {
    const path = 'LOGS/running-task.json'
    const rows = JSON.parse(await adapter.read(path))
    rows.push({ taskTitle: 'B', taskPath: 'B.md', taskId: 'tc-task-B', instanceId: 'B',
      startTime: '2026-12-16T09:02:00.000Z', date: '2026-12-16', isRoutine: false })
    await adapter.write(path, JSON.stringify(rows))
  } else {
    const b = await reopen()
    expect(b.active()).toEqual(disk())
    await b.start('B', 2)
  }
  const retained = [['B', '2026-12-16T09:02:00.000Z']]
  expect(disk()).toEqual([['A', '2026-12-16T09:01:00.000Z'], ...retained])
  if (order === 'visible') a = await reopen()
  const before = a.active()
  expect(before.length).toBe(order === 'visible' ? 2 : 1)
  const seen = writes.length
  const stages = await a.stop('A')
  const lost = without(writes.slice(seen), retained[0])
  const views = [(await reopen()).active(), (await reopen()).active()]
  const log = logs().map(r => [r.instanceId, r.startTime, r.stopTime])
  observe('02-' + order, { before, writes }, { stages, lost, after: disk(), views, log }, {
    stages: [['removed', retained], ['logged', retained]], lost: [],
    after: retained, views: [retained, retained], log: [['A', '09:01:00', '09:05:00']],
  })
})
