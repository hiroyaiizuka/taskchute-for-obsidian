const { AiTaskAmbientScheduler } = require('@/features/ai-task/services/AiTaskAmbientScheduler')
const { AiTaskAmbientScheduleStateStore } = require('@/features/ai-task/services/AiTaskAmbientScheduleStateStore')
const { fixture, flush } = require('./views.cjs')
const observe = require('./observe.cjs')

test.each(['marked', 'terminal', 'headless', 'failure'])('scheduled %s', async order => {
  const { app } = fixture(order === 'terminal' ? 'terminal' : 'headless')
  const path = app.aiTask('Daily', 'tc-daily', {
    scheduled_time: '08:00', isRoutine: true, routine_type: 'daily', routine_interval: 1,
    routine_enabled: true, routine_start: app.today,
  })
  const identity = 'taskId:tc-daily'
  const today = app.today
  const trace = []
  let state = null
  let calls = 0
  const launches = []
  const store = () => new AiTaskAmbientScheduleStateStore({
    loadLocalStorage: () => JSON.parse(JSON.stringify(state)),
    saveLocalStorage: (_, data) => { state = JSON.parse(JSON.stringify(data)) },
  })
  const marked = () => store().isExecuted(identity, app.today)
  const create = () => new AiTaskAmbientScheduler({
    stateStore: store(), findCandidates: () => [{ path, identity, dateKey: app.today, scheduledTime: '08:00' }],
    executeCandidates: async (_, now) => {
      calls++
      const view = await app.openView(now)
      const count = app.children.length
      const result = await view.runDueAmbientAiTasks([path], now)
      await flush()
      const accepted = app.children.length - count
      const run = app.manager.getActiveRunForTask(path)
      trace.push([app.today, 'view', result.satisfiedPaths, result.startedRuns.length, accepted, run?.id])
      if (accepted) launches.push([app.today, run.id])
      if (calls === 1 && ['terminal', 'headless'].includes(order)) {
        trace.push(['dispose', marked(), app.timers().map(t => t.instanceId)])
        scheduler.dispose()
      }
      return result.satisfiedPaths.includes(path) ? [identity] : []
    },
  })
  let scheduler = create()
  if (order === 'failure') {
    jest.spyOn(app.manager, 'prepareRun').mockRejectedValueOnce(new Error('preflight refused'))
    await scheduler.checkNow()
    expect(launches).toHaveLength(0)
    expect(marked()).toBe(false)
    await scheduler.checkNow()
    expect(calls).toBe(1)
    app.wait(1)
  }
  await scheduler.checkNow()
  expect(launches).toHaveLength(1)
  const first = marked()
  trace.push(['first', first, calls])
  scheduler.dispose()
  await app.reload()
  trace.push(['reload', app.timers().map(t => t.instanceId), app.ais()])
  scheduler = create()
  await scheduler.checkNow()
  const same = marked()
  trace.push(['same', same, calls])
  if (app.manager.getActiveRunForTask(path)) {
    app.children.at(-1).exit(0)
    await flush()
  }
  if (app.row(path).state === 'running') await app.stop(path)
  app.wait(24 * 60)
  await scheduler.checkNow()
  trace.push(['next', marked(), calls, launches])
  scheduler.dispose()
  observe('09-' + order, trace, {
    first, same, next: marked(), days: launches.map(([day]) => day),
  }, { first: ['marked', 'failure'].includes(order), same: true, next: true, days: [today, app.today] })
})
