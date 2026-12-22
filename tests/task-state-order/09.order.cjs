const { findAiTaskAmbientCandidates } = require('@/features/ai-task/services/AiTaskAmbientCandidateFinder')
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
  const starts = []
  const stages = []
  const expected = []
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
      const result = await view.runDueAmbientAiTasks([path], now)
      await flush()
      starts.push(...result.startedRuns.map(r => [r.runId, r.path, r.instanceId]))
      trace.push([app.today, 'view', result.satisfiedPaths])
      if (calls === 1 && ['terminal', 'headless'].includes(order)) {
        trace.push(['dispose', marked(), app.timers().map(t => t.instanceId)])
        scheduler.dispose()
      }
      return result.satisfiedPaths.includes(path) ? [identity] : []
    },
  })
  let scheduler = create()
  async function check(stage, wanted) {
    const before = app.children.length
    const offset = starts.length
    await scheduler.checkNow()
    const children = app.children.slice(before).map(c => [c.runId, c.env.TCO_TASK_ID])
    const started = starts.slice(offset)
    const run = app.manager.getActiveRunForTask(path)
    const match = Boolean(run?.id && run.instanceId && run.taskPath === path && run.taskId === 'tc-daily')
    trace.push([stage, app.today, children, started, run?.id, run?.instanceId, run?.taskPath])
    launches.push(...children.map(() => app.today))
    stages.push({ stage, children, started, matched: !children.length || match })
    expected.push({ stage, children: wanted ? [[run?.id, 'tc-daily']] : [],
      started: wanted ? [[run?.id, path, run?.instanceId]] : [], matched: true })
  }
  if (order === 'failure') {
    jest.spyOn(app.manager, 'prepareRun').mockRejectedValueOnce(new Error('preflight refused'))
    await check('refused', false)
    expect(marked()).toBe(false)
    await check('backoff', false)
    expect(calls).toBe(1)
    app.wait(1)
  }
  await check('first', true)
  const first = marked()
  trace.push(['first', first, calls])
  scheduler.dispose()
  await app.reload()
  trace.push(['reload', app.timers().map(t => t.instanceId), app.ais()])
  scheduler = create()
  await check('same', false)
  const same = marked()
  trace.push(['same', same, calls])
  if (app.manager.getActiveRunForTask(path)) {
    app.children.at(-1).exit(0)
    await flush()
  }
  if (app.row(path).state === 'running') await app.stop(path)
  app.wait(24 * 60)
  await check('next', true)
  trace.push(['next', marked(), calls, launches])
  scheduler.dispose()
  observe('09-' + order, trace, {
    first, same, next: marked(), days: launches, stages,
  }, { first: ['marked', 'failure'].includes(order), same: true, next: true, days: [today, app.today], stages: expected })
})


test.each(['headless', 'terminal'])('reload during second preflight %s', async mode => {
  const { app } = fixture(mode)
  for (const name of ['One', 'Two']) app.aiTask(name, 'tc-' + name, { scheduled_time: '08:00' })
  const findCandidates = now => findAiTaskAmbientCandidates(app.plugin.app, app.plugin.pathManager.getTaskFolderPath(), now)
  const candidates = findCandidates(new Date())
  expect(candidates).toHaveLength(2)
  const [first, second] = candidates
  const trace = []
  const storage = new Map()
  const store = () => new AiTaskAmbientScheduleStateStore({
    loadLocalStorage: key => storage.get(key) && JSON.parse(storage.get(key)),
    saveLocalStorage: (key, data) => storage.set(key, JSON.stringify(data)),
  })
  const marked = () => store().isExecuted(first.identity, first.dateKey)
  const starts = []
  const create = () => new AiTaskAmbientScheduler({
    stateStore: store(), findCandidates,
    executeCandidates: async (items, now) => {
      const view = await app.openView(now)
      const result = await view.runDueAmbientAiTasks(items.map(c => c.path), now)
      starts.push(...result.startedRuns.map(r => r.path))
      trace.push(['returned', result.satisfiedPaths, result.startedRuns.map(r => r.path)])
      return items.filter(c => result.satisfiedPaths.includes(c.path)).map(c => c.identity)
    },
  })
  let enter, release
  const reached = new Promise(resolve => { enter = resolve })
  const blocked = new Promise(resolve => { release = resolve })
  const prepare = app.manager.prepareRun.bind(app.manager)
  jest.spyOn(app.manager, 'prepareRun').mockImplementation(async (file, ...args) => {
    if (file.path !== second.path) return prepare(file, ...args)
    enter()
    await blocked
    throw new Error('second preparation cancelled')
  })
  const scheduler = create()
  const scan = scheduler.checkNow()
  await Promise.race([reached, scan.then(() => { throw new Error('UNREACHED second preflight') })])
  const old = app.manager.getActiveRunForTask(first.path)
  expect(app.children).toHaveLength(1)
  expect(marked()).toBe(false)
  trace.push(['waiting', second.path, first.path, old.id, app.children.length, marked()])
  scheduler.dispose()
  await app.reload()
  trace.push(['reopened', app.ais(), app.timers().map(t => t.taskPath), marked()])
  release()
  await scan
  expect(marked()).toBe(false)
  const before = app.children.length
  const current = create()
  const results = await current.checkNow()
  expect(results.map(c => c.path).sort()).toEqual([first.path, second.path].sort())
  const next = app.manager.getActiveRunForTask(first.path)
  const other = app.manager.getActiveRunForTask(second.path)
  expect(other).toBeDefined()
  trace.push(['accepted', next.id, other.id, app.children.length - before])
  current.dispose()
  observe('09-wait-' + mode, trace, {
    firstAccepts: starts.filter(p => p === first.path).length, newChildren: app.children.length - before, sameId: next.id === old.id, marked: marked(),
  }, { firstAccepts: 1, newChildren: 1, sameId: true, marked: true })
})
