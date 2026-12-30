const { Plugin } = require("obsidian")

// Disposable observer loaded before TaskChute in an isolated test vault.
// Guards methods absent on baseline 544e72b6 (such as beginStartupFolderCheck and
// chooseFolderName) with typeof checks so the observer itself never throws.
module.exports = class TcSettingsWindowObserver extends Plugin {
  onload() {
    const scenario = "SCENARIO"
    const { vault, workspace } = this.app
    const historyKey = "tc554.reload"
    const prior = scenario === "reload" ? JSON.parse(localStorage.getItem(historyKey) || "null") : null
    const slow = !prior && scenario === "reload"
    const fault = scenario === "reload"
    const events = []
    const p = (window.proof = {
      events,
      prior,
      doc: performance.timeOrigin,
      waiting: {},
      capabilities: {},
    })
    const mark = (event, fields = {}) => {
      events.push({ event, ms: Math.round(performance.now() * 10) / 10, ...fields })
      if (scenario === "reload" && !prior) {
        localStorage.setItem(historyKey, JSON.stringify({ doc: p.doc, events }))
      }
    }
    const hold = (key) =>
      new Promise((done) => {
        p.waiting[key] = () => {
          delete p.waiting[key]
          done()
        }
      })
    const sample = (data) => ({
      names: data && data.folderNames ? { ...data.folderNames } : undefined,
      minutes: data ? data.defaultReminderMinutes : undefined,
    })

    mark("observer", { ready: workspace.layoutReady })
    workspace.onLayoutReady(() => mark("ready"))

    if (typeof vault.createFolder === "function") {
      const create = vault.createFolder.bind(vault)
      vault.createFolder = async (file, ...args) => {
        if (slow && file === "TaskChute/Logs") {
          mark("Logs.hold")
          await hold("logs")
        }
        const result = await create(file, ...args)
        if (file === "TaskChute/Logs" || file === "TaskChute/Reviews") {
          mark(file.split("/")[1] + ".created")
        }
        return result
      }
    }

    const register = Plugin.prototype.register
    Plugin.prototype.register = function (...args) {
      if (this.manifest?.id === "taskchute-plus" && this.pathManager && !p.pm) {
        const pm = (p.pm = this.pathManager)
        p.plugin = this
        p.capabilities = {
          beginStartupFolderCheck: typeof pm.beginStartupFolderCheck === "function",
          chooseFolderName: typeof pm.chooseFolderName === "function",
          resolveGroupFolderPath: typeof pm.resolveGroupFolderPath === "function",
        }
        mark("attached", { ready: workspace.layoutReady, capabilities: p.capabilities })

        if (typeof pm.beginStartupFolderCheck === "function") {
          const begin = pm.beginStartupFolderCheck.bind(pm)
          pm.beginStartupFolderCheck = () => {
            mark("begin")
            const finish = begin()
            return async () => {
              mark("joining", sample(this.settings))
              const saved = await finish()
              mark("finish", { saved })
              return saved
            }
          }
        } else {
          mark("beginStartupFolderCheck.absent")
          workspace.onLayoutReady(() => {
            setTimeout(() => mark("finish", { saved: null, absent: true }), 50)
          })
        }

        if (typeof this.saveSettings === "function") {
          const settingsFn = this.saveSettings.bind(this)
          this.saveSettings = (...sArgs) => {
            mark("saveSettings", sample(this.settings))
            const result = settingsFn(...sArgs)
            if (result && typeof result.then === "function") {
              result.then(
                () => mark("saveSettings.done"),
                () => mark("saveSettings.failed"),
              )
            }
            return result
          }
        }

        if (typeof this.saveData === "function") {
          const save = this.saveData.bind(this)
          let number = 0
          this.saveData = async (data, ...dArgs) => {
            const n = ++number
            mark("saveData", { n, ...sample(data) })
            if (slow && n === 1 && fault) {
              await hold("save")
              mark("injectEIO", { n })
              throw Object.assign(Error("EIO"), { code: "EIO" })
            }
            const pending = save(data, ...dArgs)
            await pending
            mark("written", { n })
            if (slow && n === 1) await hold("save")
            mark("done", { n })
          }
        }

        if (typeof pm.chooseFolderName === "function") {
          const choose = pm.chooseFolderName.bind(pm)
          pm.chooseFolderName = (kind, name, ...cArgs) => {
            mark("accepted", { kind, name })
            return choose(kind, name, ...cArgs)
          }
        } else {
          mark("chooseFolderName.absent")
        }

        for (const name of ["beforeunload", "pagehide", "pageshow", "unload"]) {
          window.addEventListener(name, (e) => {
            if (e.target !== window && e.target !== document) return
            mark(name, { trusted: e.isTrusted, leaving: Boolean(pm.leaving) })
            if (name === "beforeunload" && scenario === "reload" && !prior) {
              p.waiting.save?.()
            }
          })
        }

        for (const name of ["pointerdown", "pointerup", "click"]) {
          window.addEventListener(
            name,
            (e) => {
              const button = e.target?.closest?.("[data-folder-choice],.mod-cancel")
              if (button) {
                mark(name, {
                  target: button.dataset?.folderChoice ?? "cancel",
                  trusted: e.isTrusted,
                  id: e.pointerId,
                })
              }
            },
            { passive: true, capture: true },
          )
        }
      }
      return register.apply(this, args)
    }
  }
}
