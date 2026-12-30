const { Plugin } = require("obsidian")
module.exports = class extends Plugin {
  onload() {
    const key = "tc263.trace"
    const doc = localStorage.getItem("tc263.switched") ? "new" : "old"
    const mark = (event, fields = {}) => {
      const events = JSON.parse(localStorage.getItem(key) || "[]")
      events.push({doc, event, ...fields})
      localStorage.setItem(key, JSON.stringify(events))
    }
    mark("start")
    for (const event of ["beforeunload", "pagehide"]) {
      window.addEventListener(event, e => mark(event, { trusted: e.isTrusted }), true)
    }
    const original = Plugin.prototype.register
    let attached = false, seq = 0
    Plugin.prototype.register = function (...args) {
      if (!attached && this.manifest?.id === "taskchute-plus" && this.pathManager) {
        attached = true
        const pm = this.pathManager
        const sample = () => ({ review: this.settings.folderNames?.review === "Review" })
        for (const name of ["saveSettings", "saveData"]) {
          const save = this[name].bind(this)
          this[name] = async (...params) => {
            const id = ++seq
            mark(name, { id, ...sample() })
            try {
              const result = await save(...params)
              mark(name + ".end", { id, ...sample() })
              return result
            } catch (e) {
              mark(name + ".error", { id })
              throw e
            }
          }
        }
        if (doc === "old") {
          const gate = new Promise(resolve => window.addEventListener("beforeunload", resolve, { once: true, capture: true }))
          const flush = pm.flushRememberedFolderNames.bind(pm)
          pm.flushRememberedFolderNames = async (...params) => {
            mark("held", sample())
            await gate
            mark("released", { leaving: pm.leaving, ...sample() })
            return flush(...params)
          }
        }
      }
      return original.apply(this, args)
    }
  }
}
