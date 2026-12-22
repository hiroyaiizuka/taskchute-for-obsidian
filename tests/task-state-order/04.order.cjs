const { BackupRestoreService } = require('@/features/log/services/BackupRestoreService')
const { ExecutionLogDeltaWriter } = require('@/features/log/services/ExecutionLogDeltaWriter')
const { LogReconciler } = require('@/features/log/services/LogReconciler')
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
  const writer = new ExecutionLogDeltaWriter(plugin, { getOrCreateDeviceId: async () => 'one' })
  const delta = base + '/inbox/one/' + month + '.jsonl'
  const snapshot = base + '/' + month + '-tasks.json'
  const backup = base + '/backups/' + month + '/snapshot.json'
  vault.put(backup, JSON.stringify({ taskExecutions: {}, dailySummary: {}, meta: { revision: 1 } }))
  vault.put(snapshot, JSON.stringify({ taskExecutions: {}, dailySummary: {}, meta: { revision: 1 } }))
  const ids = () => (vault.files.get(delta)?.text ?? '').split('\n').filter(Boolean)
    .map(line => JSON.parse(line).payload.instanceId)
  async function append(id) {
    await writer.appendEntry({ monthKey: month, dateKey: today, entry: {
      taskTitle: id, taskId: 'tc-' + id, taskPath: id + '.md', instanceId: id,
      startTime: '08:00:00', stopTime: '08:05:00', durationSec: 300, deviceId: 'one',
    } })
    trace.push(['accepted', id, ids()])
    expect(ids()).toContain(id)
  }
  await append('old')
  const trash = plugin.app.fileManager.trashFile
  plugin.app.fileManager.trashFile = async file => {
    if (file.path !== delta) return trash(file)
    const copy = [...vault.files].find(([p]) => p.includes('/.restore-quarantine/'))
    expect(copy[1].text).toBe(vault.files.get(delta).text)
    trace.push('copied')
    if (order.startsWith('before')) await append('new')
    await trash(file)
    trace.push('removed')
    if (order.startsWith('after')) await append('new')
  }
  const fail = order.endsWith('fail')
  const modify = plugin.app.vault.modify
  plugin.app.vault.modify = async (file, text) => {
    if (file.path === snapshot) {
      trace.push(fail ? 'reject' : 'commit')
      if (fail) throw new Error('snapshot rejected')
    }
    return modify(file, text)
  }
  const restore = new BackupRestoreService(plugin).restoreFromBackup(month, backup)
  if (fail) await expect(restore).rejects.toThrow('snapshot rejected')
  else await restore
  expect(trace).toContain('removed')
  expect(trace).toContain(fail ? 'reject' : 'commit')
  expect(trace.filter(t => t[0] === 'accepted')).toHaveLength(2)
  const pending = ids().sort()
  plugin.app.vault.modify = modify
  plugin.app.fileManager.trashFile = trash
  const stats = await new LogReconciler(plugin).reconcilePendingDeltas()
  trace.push(stats)
  const wanted = fail ? ['new', 'old'] : ['new']
  observe('04-' + order, trace, { pending, month: entries().map(e => e.instanceId).sort() },
    { pending: wanted, month: wanted })
})
