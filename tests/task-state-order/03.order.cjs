const { Device, taskFile, flush } = require('@tests/features/ai-task/aiRunTurnsHarness')
const { AiTaskManager } = require('@/features/ai-task/services/AiTaskManager')
const { AiRunSessionStateStore } = require('@/features/ai-task/services/AiRunSessionStateStore')
const { TerminalSessionBrokerClient } = require('@/features/ai-task/services/TerminalSessionBroker')
const { CLI_EXIT_MARKER } = require('@/features/ai-task/services/cliExit')
const observe = require('./observe.cjs')

afterEach(() => jest.restoreAllMocks())

test.each(['delayed', 'completed', 'missing', 'duplicate'])('attach %s', async order => {
  const device = new Device()
  const handles = new Map()
  const attach = (sessionId, callbacks) => {
    handles.set(sessionId, callbacks)
    return { sessionId, write: jest.fn(), resize: jest.fn(), stop: jest.fn(), forceKill: jest.fn() }
  }
  device.broker = { isPersistent: true, start: (req, cb) => attach(req.sessionId, cb), attach, detach: jest.fn() }
  const { deps, manager } = device.openWindow()
  const note = taskFile('TaskChute/Task/A.md')
  deps.app.vault.getAbstractFileByPath = () => note
  const trace = []
  const files = new Map()
  deps.terminal.cliExitFile = {
    path: id => id, create: id => { files.set(id, ''); return true },
    read: async id => {
      const value = files.get(id)
      trace.push(['read', id, value])
      await Promise.resolve()
      trace.push(['return', value])
      if (value === undefined) throw new Error('missing')
      return value
    },
    remove: async id => files.delete(id),
  }
  const reopen = async previous => {
    previous.prepareForRendererReload()
    await flush()
    const opened = new AiTaskManager({ ...deps, sessionState: new AiRunSessionStateStore(device.storage()) })
    await flush()
    return opened
  }
  const start = async owner => owner.startPreparedRun(await owner.prepareSessionRun(note, {
    host: 'claude', mode: 'brainstorm', modelId: '', effort: 'automatic',
    session: { cwd: '/vault', prompt: 'test' },
  }))
  const { id } = await start(manager)
  device.clock.advance(60000)
  const at = Date.now() - 50000
  const first = handles.get(id)
  const restored = await reopen(manager)
  const cb = handles.get(id)
  expect(cb).toBeDefined()
  expect(cb).not.toBe(first)
  const missing = order === 'missing'
  if (missing) files.delete(id)
  else files.set(id, '7 ' + at / 1000 + '\n')
  const client = Object.assign(Object.create(TerminalSessionBrokerClient.prototype), {
    receiveBuffer: '', callbacks: new Map([[id, {
      onAttached(pid) { trace.push('attached'); cb.onAttached(pid) },
      onData(s) { trace.push('replay'); cb.onData(s) },
      onExit(o) { trace.push('exit'); cb.onExit(o) },
    }]]),
    sessionRecords: new Map(), latestResizes: new Map(), explicitlyStoppedSessionIds: new Set(),
    pendingSessionAcks: new Map(), unavailableSessions: new Set(), detach: jest.fn(),
    options: { log: (_level, _msg, error) => { throw error } },
  })
  const outcome = { status: 'succeeded', exitCode: 0, signal: null }
  const send = frame => client.handleData(JSON.stringify({ sessionId: id, ...frame }) + '\n')
  const immediate = order === 'completed'
  send({ type: 'attached', pid: 42, replay: CLI_EXIT_MARKER, status: immediate ? 'completed' : 'running',
    outcome: immediate ? outcome : undefined })
  if (order === 'duplicate') send({ type: 'data', data: CLI_EXIT_MARKER })
  if (!immediate) { await flush(); send({ type: 'exit', outcome }) }
  await flush()
  expect(trace).toContain('exit')
  const returned = trace.findIndex(t => t[0] === 'return')
  expect(returned).toBeGreaterThan(0)
  expect(returned > trace.indexOf('exit')).toBe(immediate)
  expect(trace.find(t => t[0] === 'read')[1]).toBe(id)
  const snapshot = owner => {
    const r = owner.getRun(id)
    return {
      shell: [r.status, r.exitCode], cli: r.cliEndedAt ?? null,
      notes: device.notes.all().map(({ fields: f }) => [f.run_id, f.status, f.exit_code, f.ended_at]),
    }
  }
  const saved = snapshot(restored)
  const again = await reopen(restored)
  const reread = snapshot(again)
  if (order === 'duplicate') {
    const next = await start(again)
    const delivered = []
    const nextCallbacks = handles.get(next.id)
    client.callbacks.set(next.id, {
      onExit(value) { delivered.push([next.id, value.exitCode]); nextCallbacks.onExit(value) },
    })
    send({ type: 'exit', outcome })
    await flush()
    expect(delivered).toEqual([])
    expect(next.id).not.toBe(id)
    expect(again.getRun(next.id).status).toMatch(/starting|running/)
    expect(snapshot(again)).toEqual(reread)
    trace.push(['rejected-old', next.id, next.status])
    send({ type: 'exit', sessionId: next.id, outcome })
    await flush()
    expect(delivered).toEqual([[next.id, 0]])
    expect(again.getRun(next.id).status).toBe('succeeded')
    const final = await reopen(again)
    expect(final.getRun(next.id).status).toBe('succeeded')
    const byId = device.notes.all().map(n => [n.fields.run_id, n.fields.exit_code])
    expect(byId.sort()).toEqual([[id, 7], [next.id, 0]].sort())
    trace.push(['delivered', delivered, byId])
    final.prepareForRendererReload()
  } else again.prepareForRendererReload()
  const expected = {
    shell: ['succeeded', 0], cli: missing ? null : at,
    notes: [[id, missing ? 'succeeded' : 'failed', missing ? 0 : 7, new Date(missing ? Date.now() : at).toISOString()]],
  }
  observe('03-' + order, trace, { saved, reread }, { saved: expected, reread: expected })
})
