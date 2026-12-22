const { AiRunSessionStateStore } = require('@/features/ai-task/services/AiRunSessionStateStore')
const { fixture, flush } = require('./views.cjs')
const observe = require('./observe.cjs')

test.each(['solo', 'linked', 'terminal', 'detached'])('late recovery %s', async mode => {
  const terminal = ['terminal', 'detached'].includes(mode)
  const { app } = fixture(terminal ? 'terminal' : 'headless')
  const person = app.humanTask('Personal', 'tc-other')
  const linked = mode === 'linked'
  const partner = linked && app.humanTask('Write', 'tc-write')
  const ai = linked ? app.linkedRoutine('Review', 'tc-review', 'Write') : app.aiTask('Review', 'tc-review')
  const timers = () => app.timers().map(t => [t.taskPath, t.instanceId, t.startTime]).sort()
  const saved = () => {
    app.window.deps.sessionState.flush()
    return new AiRunSessionStateStore(app.device.storage()).load().map(({ record }) => [record.id, record.status]).sort()
  }
  await app.openView()
  await app.play(person)
  await app.play(partner || ai)
  const old = app.manager.getActiveRunForTask(ai)
  const human = timers().find(t => t[0] === person)
  expect(human).toBeDefined()
  expect(app.children).toHaveLength(1)
  expect(timers()).toHaveLength(linked ? 3 : 2)
  app.wait(2)
  const trace = [['start', old.id, timers()]]
  if (mode === 'detached') {
    jest.spyOn(app.broker, 'attach').mockImplementationOnce(() => { throw new Error('session unavailable') })
  }
  await app.reload({ view: false })
  const finish = jest.spyOn(app.manager, 'completeInterruptedTaskStateReconciliation')
  const one = await app.openView()
  await flush()
  const prior = app.manager.getRun(old.id)
  trace.push(['reload', saved(), timers(), app.log(), finish.mock.calls])
  if (mode === 'terminal') {
    const two = await app.openView()
    await two.reconcileInterruptedAiRunTasks()
    observe('10-terminal', trace, { state: saved(), disk: timers(), repairs: finish.mock.calls.length },
      { state: [[old.id, 'running']], disk: trace[0][2], repairs: 0 })
    return
  }
  expect(prior.status).toBe('interrupted')
  expect(finish).toHaveBeenCalledWith(old.id)
  app.wait(1)
  const two = await app.openView()
  const base = app.row(ai, two)
  const target = base.state === 'idle' ? base : await two.duplicateInstance(base, true)
  await two.startInstance(target)
  await flush()
  const next = app.manager.getActiveRunForTask(ai)
  expect(next.id).not.toBe(old.id)
  const before = timers()
  const log = app.log()
  expect(before.some(t => t[0] === ai)).toBe(true)
  const find = jest.spyOn(two, 'findRunningInstancesForAiRunRecovery')
  await one.reconcileInterruptedAiRunTasks()
  await two.reconcileInterruptedAiRunTasks()
  await flush()
  expect(find.mock.calls.some(([r]) => r.id === old.id)).toBe(true)
  trace.push(['late', next.id, before, find.mock.results.map(r => r.value.map(i => i.instanceId))])
  const fresh = await app.openView()
  const rows = fresh.taskInstances.filter(i => i.state === 'running')
    .map(i => [i.task.path, i.instanceId, i.startTime.toISOString()]).sort()
  observe('10-' + mode, trace, {
    disk: timers(), rows, log: app.log(), repairs: finish.mock.calls.length, state: saved(),
    personal: timers().find(t => t[0] === person),
  }, {
    disk: before, rows: before, log, repairs: 1, state: [[old.id, 'interrupted'], [next.id, 'running']].sort(),
    personal: human,
  })
})
