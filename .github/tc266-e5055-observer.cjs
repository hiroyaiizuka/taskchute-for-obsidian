const {Plugin} = require("obsidian")

// Loaded before TaskChute in a disposable Vault. Never record settings outside the sample.
module.exports = class extends Plugin {
  onload() {
    const scenario = "SCENARIO"
    const {vault, workspace} = this.app
    const history = "tc266.reload"
    const prior = scenario === "reload" ? JSON.parse(localStorage.getItem(history) || "null") : null
    const slow = !prior && ["same","added","failed","resume","reload"].includes(scenario)
    const fault = ["failed","resume","reload"].includes(scenario)
    const events = []
    const p = window.proof = {events,prior,doc:performance.timeOrigin,waiting:{}}
    const mark = (event,fields={}) => {
      events.push({event,ms:performance.now(),...fields})
      if (scenario === "reload" && !prior) localStorage.setItem(history,JSON.stringify({doc:p.doc,events}))
    }
    const hold = key => new Promise(done => { p.waiting[key] = () => { delete p.waiting[key]; done() } })
    const sample = data => ({names:{...data.folderNames},minutes:data.defaultReminderMinutes})
    mark("observer",{ready:workspace.layoutReady})
    workspace.onLayoutReady(() => mark("ready"))
    const create = vault.createFolder.bind(vault)
    vault.createFolder = async (file,...args) => {
      if (file === "Work" && scenario === "creation" && !p.denied) {
        p.denied = true
        mark("Work.injectEACCES")
        throw Object.assign(Error("EACCES"),{code:"EACCES"})
      }
      if (slow && file === "TaskChute/Logs") {
        mark("Logs.hold")
        await hold("logs")
      }
      const result = await create(file,...args)
      if (file === "TaskChute/Logs" || file === "TaskChute/Reviews") mark(file.split("/")[1]+".created")
      return result
    }
    const register = Plugin.prototype.register
    Plugin.prototype.register = function(...args) {
      if (this.manifest?.id === "taskchute-plus" && this.pathManager && !p.pm) {
        const pm = p.pm = this.pathManager
        p.plugin = this
        mark("attached",{ready:workspace.layoutReady})
        const begin = pm.beginStartupFolderCheck.bind(pm)
        pm.beginStartupFolderCheck = () => {
          mark("begin")
          const finish = begin()
          return async () => {
            mark("joining",sample(this.settings))
            const saved = await finish()
            mark("finish",{saved})
            return saved
          }
        }
        const save = this.saveData.bind(this)
        const settings = this.saveSettings.bind(this)
        this.saveSettings = (...args) => {
          mark("saveSettings",sample(this.settings))
          const result = settings(...args)
          result.then(()=>mark("saveSettings.done"),()=>mark("saveSettings.failed"))
          return result
        }
        let number = 0
        this.saveData = async (data,...args) => {
          const n = ++number
          mark("saveData",{n,...sample(data)})
          if (slow && n === 1 && fault) {
            await hold("save")
            mark("injectEIO",{n})
            throw Object.assign(Error("EIO"),{code:"EIO"})
          }
          const pending = save(data,...args)
          await pending
          mark("written",{n})
          if (slow && n === 1) await hold("save")
          mark("done",{n})
        }
        const choose = pm.chooseFolderName.bind(pm)
        pm.chooseFolderName = (kind,name,...args) => {
          mark("accepted",{kind,name})
          return choose(kind,name,...args)
        }
        for (const name of ["beforeunload","pagehide","pageshow","unload"]) {
          window.addEventListener(name,e => {
            if (e.target !== window && e.target !== document) return
            mark(name,{trusted:e.isTrusted,leaving:pm.leaving})
            if (name === "beforeunload" && scenario === "reload" && !prior) p.waiting.save?.()
          })
        }
        for (const name of ["pointerdown","pointerup","click"]) {
          window.addEventListener(name,e => {
            const button = e.target.closest?.("[data-folder-choice],.mod-cancel")
            if (button) mark(name,{target:button.dataset.folderChoice ?? "cancel",trusted:e.isTrusted,id:e.pointerId})
          },{passive:true,capture:true})
        }
      }
      return register.apply(this,args)
    }
  }
}
