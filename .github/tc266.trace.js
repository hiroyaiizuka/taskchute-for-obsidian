
// Test-only footer on two of the three disposable bundles per version.
;(() => {
  const proto = (module.exports.default || module.exports).prototype
  const key = "tc266.guard"
  const old = !localStorage.getItem(key)
  const controlled = old && globalThis.tc266Control === true
  const sample = s => ({
    minutes: s?.defaultReminderMinutes, today: s?.dayCommentsEnabled,
    project: s?.projectCommentsEnabled, review: s?.folderNames?.review === "Review",
  })
  const mark = (event, detail = {}) => {
    const us = Math.round((performance.timeOrigin + performance.now()) * 1000)
    const row = { us, old, event, ...detail }
    localStorage.setItem(key, (localStorage.getItem(key) || "") + JSON.stringify(row) + "\n")
  }
  mark("start", { controlled })
  let release
  const exit = new Promise(resolve => { release = resolve })
  window.addEventListener("beforeunload", () => {
    mark("beforeunload")
    release()
  })
  window.addEventListener("pagehide", () => mark("pagehide"))
  let insideFlush = false
  const onload = proto.onload
  proto.onload = function (...args) {
    Object.defineProperty(this, "pathManager", {
      configurable: true,
      set(paths) {
        Object.defineProperty(this, "pathManager", { value: paths, writable: true, configurable: true, enumerable: true })
        const managers = globalThis.tc266Managers ??= []
        managers.push(paths)
        const index = managers.length
        const flush = paths.flushRememberedFolderNames
        paths.flushRememberedFolderNames = async (...params) => {
          if (controlled) {
            mark("held", { dirty: paths.unsavedFolderNames, ...sample(this.settings) })
            await exit
          }
          mark("flush", { index, dirty: paths.unsavedFolderNames, allowed: paths.canSaveSettingsNow(),
            disposed: paths.disposed, leaving: paths.leaving, ...sample(this.settings) })
          insideFlush = true
          let result
          try { result = flush.apply(paths, params) } finally { insideFlush = false }
          await result
          mark("flush.end", { dirty: paths.unsavedFolderNames })
        }
      },
    })
    return onload.apply(this, args)
  }
  let seq = 0
  for (const name of ["loadData", "saveSettings", "saveData"]) {
    const method = proto[name]
    proto[name] = async function (...args) {
      const id = ++seq
      mark(name, { id, insideFlush, ...sample(name === "saveData" ? args[0] : this.settings) })
      let done = false
      let value
      try {
        value = await method.apply(this, args)
        done = true
        return value
      } finally {
        mark(name + ".end", { id, done, ...sample(name === "loadData" ? value : this.settings) })
      }
    }
  }
})()
