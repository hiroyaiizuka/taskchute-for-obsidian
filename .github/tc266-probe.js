// Installed on the disposable plugin copy before a trusted, restored start.
;(() => {
  const seen = new WeakSet()
  const stats = {
    requests: 0, reconciles: 0, prunes: 0, roots: 0, inboxes: 0, early: 0,
    firstReady: null, firstBoth: null, firstUnset: null, firstHeld: null,
    applied: 0, otherApplied: 0, commits: 0, warnings: 0, errors: 0,
  }
  const warn = console.warn
  console.warn = function (...args) {
    if (args.some(a => a?.name === 'AmbiguousFolderError' ||
      (typeof a === 'string' && /AmbiguousFolderError|Failed to prune backups|Failed to reconcile logs/.test(a)))) stats.warnings++
    return warn.apply(this, args)
  }
  const error = console.error
  console.error = function (...args) { stats.errors++; return error.apply(this, args) }
  for (const name of ['error','unhandledrejection']) window.addEventListener(name, () => stats.errors++)
  window.tc266 = { stats, arm(service) {
    stats.requests++
    const plugin = service.plugin
    if (stats.firstReady === null) stats.firstReady = plugin.app.workspace.layoutReady === true
    const paths = plugin.pathManager
    if (!seen.has(paths)) {
      seen.add(paths)
      const inspect = paths.inspectGroupFolder
      paths.inspectGroupFolder = function (kind) {
        const result = inspect.call(this, kind)
        if (kind === 'log' && stats.firstBoth === null) {
          stats.firstBoth = result.bothFilled
          stats.firstHeld = result.decision.name === null
          stats.firstUnset = result.remembered === undefined
        }
        return result
      }
    }
    const r = service.logReconciler
    if (seen.has(r)) return
    seen.add(r)
    for (const [target, key, field] of [
      [r,'reconcilePendingDeltas','reconciles'], [r.backupPruner,'pruneIfDue','prunes'],
      [r.backupPruner,'getBackupRoots','roots'], [r,'getDeltaInboxPaths','inboxes']
    ]) {
      const fn = target[key]
      target[key] = function (...args) {
        stats[field]++
        if (!plugin.app.workspace.layoutReady) stats.early++
        return fn.apply(this,args)
      }
    }
    const write = r.snapshotWriter.writeWithConflictDetection
    r.snapshotWriter.writeWithConflictDetection = function (month,...args) {
      const pending = write.call(this,month,...args)
      if (month === '2025-10') pending.then(() => stats.commits++, () => {})
      return pending
    }
    const apply = r.applyRecordsToSnapshot
    r.applyRecordsToSnapshot = function (rows, ...args) {
      const count = apply.call(this,rows,...args)
      if (rows.some(row => row.deviceId === 'sample-a')) stats.applied += count
      if (rows.some(row => row.deviceId === 'sample-b')) stats.otherApplied += count
      return count
    }
  }}
})();
