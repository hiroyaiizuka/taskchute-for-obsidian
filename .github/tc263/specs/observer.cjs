// A disposable plugin loaded before TaskChute. Capture the actual calls, including
// writes after beforeunload. Nothing in this observer cancels a save.
const { Plugin } = require("obsidian")
module.exports = class extends Plugin {
  onload() {
    const doc = localStorage.getItem("tc263.switched") ? "new" : "old"
    const mark = (event, fields = {}) => {
      const events = JSON.parse(localStorage.getItem("tc263.trace") || "[]")
      events.push({doc, event, ...fields})
      localStorage.setItem("tc263.trace", JSON.stringify(events))
    }
    mark("start")
    for (const event of ["beforeunload", "pagehide"]) {
      window.addEventListener(event, e => mark(event, {trusted:e.isTrusted}), {capture:true, once:true})
    }
    const gate = new Promise(resolve => window.addEventListener("beforeunload", resolve, {once:true, capture:true}))
    const register = Plugin.prototype.register
    const reading = this.manifest.description === "reading"
    Plugin.prototype.register = function (...args) {
      if (this.manifest?.id === "taskchute-plus" && this.pathManager) {
        Plugin.prototype.register = register
        observe(this, doc, mark, gate, reading)
      }
      return register.apply(this, args)
    }
  }
}

function observe(plugin, doc, mark, gate, reading) {
  const pm = plugin.pathManager
  let flushing = false, seq = 0
  const sample = () => ({review:plugin.settings.folderNames?.review === "Review"})
  for (const name of ["saveSettings","saveData"]) {
    const save = plugin[name].bind(plugin)
    plugin[name] = async (...params) => {
      const id = ++seq
      const reason = flushing ? "flushRememberedFolderNames" : "other"
      mark(name, {id, reason, ...sample(), settings:name === "saveData" ? params[0] : plugin.settings})
      try {
        const result = await save(...params)
        mark(name + ".end", {id, ...sample()})
        return result
      } catch (error) {
        mark(name + ".error", {id})
        throw error
      }
    }
  }

  const vault = plugin.app.vault
  const project = "TaskChute/Projects/Course site.md"
  const discovery = typeof pm.getProjectFolderForCommentCheck === "function"
  let armed = false, started = false
  if (doc === "old" && reading) {
    const read = vault.cachedRead.bind(vault)
    vault.cachedRead = async file => {
      if (!armed || file.path !== project) return read(file)
      armed = false
      const content = await read(file)
      mark("read.held", {source:discovery ? "discovery" : "control", posts:content.includes("Opens on 1/31") && content.includes("Outline ready")})
      await gate
      mark("read.released")
      return content
    }
    if (discovery) {
      const folder = pm.getProjectFolderForCommentCheck.bind(pm)
      pm.getProjectFolderForCommentCheck = () => {
        const result = folder()
        armed = true
        return result
      }
    }
  }

  const flush = pm.flushRememberedFolderNames.bind(pm)
  pm.flushRememberedFolderNames = async (...args) => {
    if (doc === "old" && !reading) {
      mark("held", sample())
      await gate
      mark("released", sample())
    }
    // Only attribute synchronous calls from the real folder flush to it.
    let result
    flushing = true
    try { result = flush(...args) } finally { flushing = false }
    await result
    if (doc === "old" && reading && !discovery && !started) {
      // The control has no comment discovery. Start the same real read after
      // ensureRequiredFolders has saved its names, without writing a setting.
      started = true
      armed = true
      void vault.cachedRead(vault.getFileByPath(project)).catch(() => mark("read.error"))
    }
  }
}
