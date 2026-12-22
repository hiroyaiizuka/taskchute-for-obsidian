const { BackupRestoreService } = require('@/features/log/services/BackupRestoreService')
const { ExecutionLogDeltaWriter } = require('@/features/log/services/ExecutionLogDeltaWriter')
const { ExecutionService } = require('@/features/core/services/ExecutionService')
const { ExecutionLogService } = require('@/features/log/services/ExecutionLogService')
const { fixture } = require('./views.cjs')
const observe = require('./observe.cjs')

test.each(['after-fail', 'before-fail', 'after-success', 'before-success'])('append %s', async order => {
  const { app, base, month, entries } = fixture()
  const { vault, plugin, today } = app
  const { TFolder } = require('obsidian')
  const folder = vault.folder.bind(vault)
  vault.folder = path => {
    const node = folder(path)
    return node && Object.setPrototypeOf(node, TFolder.prototype)
  }
  const trace = []
  window.localStorage.setItem('taskchute-plus.device-id', 'one')
  const service = new ExecutionLogService(plugin)
  await service.ensureReconciled()
  const enqueue = jest.spyOn(service, 'enqueueReconcile')
  const writer = new ExecutionLogDeltaWriter(plugin, { getOrCreateDeviceId: async () => 'one' })
  const delta = base + '/inbox/one/' + month + '.jsonl'
  const snapshot = base + '/' + month + '-tasks.json'
  const backup = base + '/backups/' + month + '/snapshot.json'
  vault.put(backup, JSON.stringify({ taskExecutions: {}, dailySummary: {}, meta: { revision: 1 } }))
  vault.put(snapshot, JSON.stringify({ taskExecutions: {}, dailySummary: {}, meta: { revision: 1 } }))
  const ids = () => (vault.files.get(delta)?.text ?? '').split('\n').filter(Boolean)
    .map(line => JSON.parse(line).payload.instanceId)
  async function append(id) {
    if (id === 'new') {
      await service.saveTaskLog({
        instanceId: id, task: { name: id, taskId: 'tc-' + id, path: id + '.md', frontmatter: {} },
        startTime: new Date(today + 'T08:00:00Z'), stopTime: new Date(today + 'T08:05:00Z'),
      }, 300)
    } else await writer.appendEntry({ monthKey: month, dateKey: today, entry: {
      taskTitle: id, taskId: 'tc-' + id, taskPath: id + '.md', instanceId: id,
      startTime: '08:00:00', stopTime: '08:05:00', durationSec: 300, deviceId: 'one',
    } })
    trace.push(['accepted', id, ids()])
    expect(ids()).toContain(id)
  }
  await append('old')
  // A restore may hold the append until it finishes, so awaiting it in here would deadlock.
  let added
  const start = () => {
    added = append('new')
    return Promise.race([added, new Promise(resolve => setTimeout(resolve, 200))])
  }
  const trash = plugin.app.fileManager.trashFile
  plugin.app.fileManager.trashFile = async file => {
    if (file.path !== delta) return trash(file)
    const copy = [...vault.files].find(([p]) => p.includes('/.restore-quarantine/'))
    expect(copy[1].text).toBe(vault.files.get(delta).text)
    trace.push('copied')
    if (order.startsWith('before')) await start()
    await trash(file)
    trace.push('removed')
    if (order.startsWith('after')) await start()
  }
  const fail = order.endsWith('fail')
  const modify = plugin.app.vault.modify
  plugin.app.vault.modify = async (file, text) => {
    if (file.path === snapshot) {
      trace.push(['landed', trace.some(t => t[1] === 'new')], fail ? 'reject' : 'commit')
      if (fail) throw new Error('snapshot rejected')
    }
    return modify(file, text)
  }
  const restore = new BackupRestoreService(plugin).restoreFromBackup(month, backup)
  if (fail) await expect(restore).rejects.toThrow('snapshot rejected')
  else await restore
  await added
  expect(trace).toContain('removed')
  expect(trace).toContain(fail ? 'reject' : 'commit')
  expect(trace.filter(t => t[0] === 'accepted')).toHaveLength(2)
  const pending = ids().sort()
  plugin.app.vault.modify = modify
  plugin.app.fileManager.trashFile = trash
  expect(enqueue).toHaveBeenCalledTimes(1)
  await service.ensureReconciled()
  expect(enqueue).toHaveBeenCalledTimes(1)
  trace.push(['enqueued', enqueue.mock.calls.length])
  const auto = entries().map(e => e.instanceId).sort()
  trace.push(['automatic', auto])
  const fresh = new ExecutionLogService(plugin)
  await fresh.ensureReconciled()
  const reads = jest.spyOn(plugin.app.vault, 'read')
  const loaded = (await new ExecutionService(plugin).loadTodayExecutions(today)).map(e => e.instanceId).sort()
  expect(reads.mock.calls.map(([f]) => f.path)).toContain(snapshot)
  trace.push(['read', snapshot, loaded])
  const wanted = fail ? ['new', 'old'] : ['new']
  observe('04-' + order, trace, { pending, auto, loaded, month: entries().map(e => e.instanceId).sort() },
    { pending: wanted, auto: wanted, loaded: wanted, month: wanted })
})
