// Runs only in the disposable vault. Do not delay, replace or force a folder decision.
const { Plugin } = require('obsidian')
module.exports = class extends Plugin {
  onload() {
    const register = Plugin.prototype.register
    Plugin.prototype.register = function (...args) {
      if (this.manifest?.id === 'taskchute-plus' && this.pathManager) {
        Plugin.prototype.register = register
        observe(this)
      }
      return register.apply(this, args)
    }
  }
}

function observe(plugin) {
  const pm = plugin.pathManager
  const events = window.tc263Folders = []
  const folder = () => plugin.settings.folderNames?.project ?? null
  const enabled = () => plugin.settings.projectCommentsEnabled ?? null
  const both = () => ['Project/Other.md', 'Projects/Course site.md'].every(name =>
    !!plugin.app.vault.getFileByPath('TaskChute/' + name))
  const mark = (event, fields = {}) => events.push({event, folder:folder(), enabled:enabled(), ...fields})
  mark('initial')
  let flushing = false
  const flush = pm.flushRememberedFolderNames.bind(pm)
  pm.flushRememberedFolderNames = (...args) => {
    // PathService calls saveSettings synchronously before its first await.
    flushing = true
    try { return flush(...args) } finally { flushing = false }
  }
  for (const name of ['saveSettings','saveData']) {
    const save = plugin[name].bind(plugin)
    plugin[name] = (...args) => {
      mark(name, {flushing})
      return save(...args)
    }
  }
  const check = pm.getProjectFolderForCommentCheck.bind(pm)
  const inspect = event => {
    const before = folder()
    const populated = both()
    const start = events.length
    const result = check()
    mark(event, {before, populated, result, nested:events.length - start})
    return result
  }
  pm.getProjectFolderForCommentCheck = () => inspect('startup')
  const group = pm.getGroupFolderPath.bind(pm)
  pm.getGroupFolderPath = kind => {
    if (kind !== 'project') return group(kind)
    const before = folder()
    const ready = plugin.app.workspace.layoutReady
    // Migration and the settings tab can resolve the name before discovery runs.
    // Exercise the read-only lookup at the last moment both names are undecided.
    if (ready && before === null && both()) inspect('before-selection')
    const result = group(kind)
    mark('ordinary', {before, ready, result})
    return result
  }
}
