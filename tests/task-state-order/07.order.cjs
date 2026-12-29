const { RunningTasksService } = require('@/features/core/services/RunningTasksService')
const { fixture, flush } = require('./views.cjs')
const observe = require('./observe.cjs')

test.each(['copy', 'base', 'natural'])('stop %s then reverse rows', async order => {
  const { app, read, entries } = fixture()
  const path = app.humanTask('Work', 'tc-work')
  const view = await app.openView()
  const base = app.row(path)
  const copy = await app.duplicate(path)
  const idle = await app.duplicate(path)
  const ids = [base, copy, idle].map(i => i.instanceId)
  expect(new Set(ids).size).toBe(3)
  const [stop, keep] = order !== 'base' ? [copy, base] : [base, copy]
  for (const item of [base, copy]) {
    await view.startInstance(item)
    await flush()
    app.wait(1)
  }
  const started = app.timers().map(r => [r.instanceId, r.startTime])
  expect(started.map(r => r[0]).sort()).toEqual(ids.slice(0, 2).sort())
  await view.stopInstance(stop)
  await flush()
  const wanted = started.filter(r => r[0] === keep.instanceId)
  const disk = app.timers().map(r => [r.instanceId, r.startTime])
  const saved = read('-state.json').days[app.today].duplicatedInstances.map(r => r.instanceId).sort()
  const orderSeen = []
  const restore = RunningTasksService.prototype.restoreForDate
  jest.spyOn(RunningTasksService.prototype, 'restoreForDate').mockImplementation(function (args) {
    if (order !== 'natural') args.instances.reverse()
    orderSeen.push(args.instances.map(r => r.instanceId))
    return restore.call(this, args)
  })
  await app.reload()
  expect(orderSeen.length).toBeGreaterThan(0)
  expect(orderSeen[0]).toContain(idle.instanceId)
  const rows = app.views[0].taskInstances.map(i => [i.instanceId, i.state]).sort()
  const log = entries().map(r => r.instanceId)
  const running = app.views[0].taskInstances.filter(i => i.state === 'running')
    .map(i => [i.instanceId, i.startTime.toISOString()])
  observe('07-' + order, { ids, started, orderSeen }, { disk, saved, rows, log, running }, {
    disk: wanted, saved: ids.slice(1).sort(), running: wanted, log: [stop.instanceId],
    rows: [[stop.instanceId, 'done'], [keep.instanceId, 'running'], [idle.instanceId, 'idle']].sort(),
  })
})
