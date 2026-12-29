jest.mock('@/features/ai-task/availability', () => ({
  ...jest.requireActual('@/features/ai-task/availability'), isAiTaskFeatureAvailable: () => true,
}))
const { createAiTaskAmbientScheduler } = require('@/features/ai-task/AiTaskAmbientRuntime')
const { AiTaskAmbientScheduleStateStore } = require('@/features/ai-task/services/AiTaskAmbientScheduleStateStore')
const { fixture, flush } = require('./views.cjs')
const observe = require('./observe.cjs')

// Use the product's own wiring, so a mark written on acceptance reaches the store.
function ambient(app, onResult) {
  const data = new Map()
  const host = Object.assign(app.plugin.app, {
    loadLocalStorage: key => JSON.parse(data.get(key) ?? 'null'),
    saveLocalStorage: (key, value) => data.set(key, JSON.stringify(value)),
  })
  return {
    marked: identity => new AiTaskAmbientScheduleStateStore(host).isExecuted(identity, app.today),
    // The store is kept per app, so a new app object makes each scheduler read the saved marks.
    create: () => createAiTaskAmbientScheduler(Object.create(app.plugin, { app: { value: Object.create(host) } }), {
      async createBackgroundView() {
        const view = await app.openView()
        const run = view.runDueAmbientAiTasks.bind(view)
        view.runDueAmbientAiTasks = async (...args) => {
          const result = await run(...args)
          await onResult(result)
          return result
        }
        return { view, close() {} }
      },
      syncAmbientAiTaskRuns() {},
    }),
  }
}

test.each(['marked', 'terminal', 'headless', 'failure'])('scheduled %s', async order => {
  const { app } = fixture(order === 'terminal' ? 'terminal' : 'headless')
  const path = app.aiTask('Daily', 'tc-daily', {
    scheduled_time: '08:00', isRoutine: true, routine_type: 'daily', routine_interval: 1,
    routine_enabled: true, routine_start: app.today,
  })
  const identity = 'taskId:tc-daily'
  const today = app.today
  const trace = []
  let calls = 0
  const launches = []
  const starts = []
  const stages = []
  const expected = []
  const { create, marked } = ambient(app, async result => {
    calls++
    await flush()
    starts.push(...result.startedRuns.map(r => [r.runId, r.path, r.instanceId]))
    trace.push([app.today, 'view', result.satisfiedPaths])
    if (calls === 1 && ['terminal', 'headless'].includes(order)) {
      trace.push(['dispose', marked(identity), app.timers().map(t => t.instanceId)])
      scheduler.dispose()
    }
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
    trace.push(['refused', marked(identity)])
    await check('backoff', false)
    expect(calls).toBe(1)
    app.wait(1)
  }
  await check('first', true)
  trace.push(['first', marked(identity), calls])
  scheduler.dispose()
  await app.reload()
  trace.push(['reload', app.timers().map(t => t.instanceId), app.ais()])
  scheduler = create()
  await check('same', false)
  trace.push(['same', marked(identity), calls])
  if (app.manager.getActiveRunForTask(path)) {
    app.children.at(-1).exit(0)
    await flush()
  }
  if (app.row(path).state === 'running') await app.stop(path)
  app.wait(24 * 60)
  await check('next', true)
  trace.push(['next', marked(identity), calls, launches])
  scheduler.dispose()
  observe('09-' + order, trace, {
    marked: marked(identity), days: launches, stages,
  }, { marked: true, days: [today, app.today], stages: expected })
})

test.each(['headless', 'terminal'])('reload during second preflight %s', async mode => {
  const { app } = fixture(mode)
  const [first, second] = ['One', 'Two'].map(name => app.aiTask(name, 'tc-' + name, { scheduled_time: '08:00' }))
  const trace = []
  const { create, marked: isMarked } = ambient(app, result => {
    trace.push(['returned', result.satisfiedPaths, result.startedRuns.map(r => r.path)])
  })
  const marked = () => ['One', 'Two'].map(name => isMarked('taskId:tc-' + name))
  let enter, release
  const reached = new Promise(resolve => { enter = resolve })
  const blocked = new Promise(resolve => { release = resolve })
  const prepare = app.manager.prepareRun.bind(app.manager)
  jest.spyOn(app.manager, 'prepareRun').mockImplementation(async (file, ...args) => {
    if (file.path !== second) return prepare(file, ...args)
    enter()
    await blocked
    throw new Error('second preparation cancelled')
  })
  const scheduler = create()
  const scan = scheduler.checkNow()
  await Promise.race([reached, scan.then(() => { throw new Error('UNREACHED second preflight') })])
  const old = app.manager.getActiveRunForTask(first)
  expect(app.children).toHaveLength(1)
  const accepted = [...app.children]
  trace.push(['waiting', second, first, old.id, app.children.length, marked()])
  scheduler.dispose()
  await app.reload()
  trace.push(['reopened', app.ais(), app.timers().map(t => t.taskPath), marked()])
  release()
  await scan
  trace.push(['released', marked()])
  const current = create()
  const results = await current.checkNow()
  trace.push(['accepted', results.map(c => c.path), app.manager.getActiveRunForTask(first)?.id])
  current.dispose()
  observe('09-wait-' + mode, trace, {
    launched: [...new Set([...accepted, ...app.children])].map(c => c.env.TCO_TASK_ID).sort(), marked: marked(),
  }, { launched: ['tc-One', 'tc-Two'], marked: [true, true] })
})
