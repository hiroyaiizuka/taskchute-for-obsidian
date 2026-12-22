const { AiRunSessionStateStore } = require('@/features/ai-task/services/AiRunSessionStateStore')
const { fixture, flush } = require('./views.cjs')
const observe = require('./observe.cjs')

test.each(['solo', 'linked', 'terminal', 'detached'])('late recovery %s', async mode => {
  const terminal = ['terminal', 'detached'].includes(mode)
  const { app, entries, base: folder, month } = fixture(terminal ? 'terminal' : 'headless')
  const name = '10-' + mode
  const trace = []
  const running = view => view.taskInstances.filter(i => i.state === 'running')
    .map(i => [i.task.path, i.instanceId, i.startTime?.toISOString()]).sort()
  function logs(stage) {
    const list = app.vault.files.has(folder + '/' + month + '-tasks.json') ? entries() : []
    const rows = list.map(r => [r.instanceId, r.startTime, r.taskPath, r.taskTitle, r.durationSec])
    trace.push(['log', stage, rows])
    const seen = new Set()
    for (const [id, start] of rows) {
      if (!id || !start) observe.unreached(name, trace, 'log identity ' + stage)
      const key = JSON.stringify([id, start])
      if (seen.has(key)) observe(name, trace, { duplicate: [id, start], stage }, { duplicate: null, stage })
      seen.add(key)
    }
    return rows
  }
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
  trace.push(['start', old.id, timers()])
  logs('start')
  if (mode === 'detached') {
    jest.spyOn(app.broker, 'attach').mockImplementationOnce(() => { throw new Error('session unavailable') })
  }
  await app.reload({ view: false })
  logs('interrupted')
  const finish = jest.spyOn(app.manager, 'completeInterruptedTaskStateReconciliation')
  const one = await app.openView()
  await flush()
  const prior = app.manager.getRun(old.id)
  trace.push(['reload', saved(), timers(), finish.mock.calls])
  logs('reload')
  if (mode === 'terminal') {
    const two = await app.openView()
    logs('attached')
    await two.reconcileInterruptedAiRunTasks()
    logs('reconciled')
    observe('10-terminal', trace, { state: saved(), disk: timers(), repairs: finish.mock.calls.length },
      { state: [[old.id, 'running']], disk: trace[0][2], repairs: 0 })
    return
  }
  expect(prior.status).toBe('interrupted')
  expect(finish).toHaveBeenCalledWith(old.id)
  app.wait(1)
  const two = await app.openView()
  logs('reopened')
  const base = app.row(ai, two)
  const target = base.state === 'idle' ? base : await two.duplicateInstance(base, true)
  const earliest = Date.now()
  await two.startInstance(target)
  await flush()
  const next = app.manager.getActiveRunForTask(ai)
  const before = timers()
  const log = logs('next')
  const live = running(two)
  trace.push(['next', next?.id, next?.instanceId, earliest, before, live])
  if (!next?.id || next.id === old.id || next.instanceId !== target.instanceId || next.taskPath !== ai) {
    observe.unreached(name, trace, 'next run')
  }
  const ids = new Set([human[1]])
  for (const path of linked ? [ai, partner] : [ai]) {
    const actual = before.filter(t => t[0] === path)
    const active = live.filter(t => t[0] === path)
    const [, id, start] = actual[0] ?? []
    if (actual.length !== 1 || active.length !== 1 || !id || ids.has(id) ||
        active[0][1] !== id || active[0][2] !== start || !(Date.parse(start) >= earliest) ||
        (path === ai && id !== next.instanceId)) {
      observe.unreached(name, trace, path === ai ? 'next AI timer' : 'next partner timer')
    }
    ids.add(id)
  }
  const find = jest.spyOn(two, 'findRunningInstancesForAiRunRecovery')
  await one.reconcileInterruptedAiRunTasks()
  logs('late-one')
  await two.reconcileInterruptedAiRunTasks()
  await flush()
  logs('late-two')
  expect(find.mock.calls.some(([r]) => r.id === old.id)).toBe(true)
  trace.push(['late', next.id, before, find.mock.results.map(r => r.value.map(i => i.instanceId))])
  const fresh = await app.openView()
  const rows = running(fresh)
  const finalLog = logs('fresh')
  observe(name, trace, {
    disk: timers(), rows, log: finalLog, repairs: finish.mock.calls.length, state: saved(),
    personal: timers().find(t => t[0] === person),
  }, {
    disk: before, rows: before, log, repairs: 1, state: [[old.id, 'interrupted'], [next.id, 'running']].sort(),
    personal: human,
  })
})
