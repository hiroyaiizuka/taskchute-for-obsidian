
;(() => {
  const proto = (module.exports.default || module.exports).prototype
  const key = "lev822.test.timeline"
  const origin = performance.timeOrigin
  const sample = (s) => ({
    reminder: s?.defaultReminderMinutes,
    day: s?.dayCommentsEnabled,
    pc: s?.projectCommentsEnabled,
    projectFolder: s?.folderNames?.project !== undefined
  })
  function stamp(event, fields = {}) {
    const row = { us: Math.round((origin + performance.now()) * 1000), ms: Date.now(), origin, event, ...fields }
    localStorage.setItem(key, (localStorage.getItem(key) || "") + JSON.stringify(row) + "\n")
  }
  let serial = 0
  for (const name of ["loadData", "saveSettings", "saveData"]) {
    const original = proto[name]
    proto[name] = async function (...args) {
      const id = ++serial
      const frames = new Error().stack.split("\n").slice(2)
        .filter(line => line.includes("plugin:taskchute-plus")).slice(0, 5).map(line => line.trim())
      stamp(name + ".begin", { id, frames, ...sample(name === "saveData" ? args[0] : this.settings) })
      let completed = false
      let result
      try {
        result = await original.apply(this, args)
        completed = true
        return result
      } finally {
        stamp(name + ".end", { id, completed, ...sample(name === "loadData" ? result : this.settings) })
      }
    }
  }
  for (const event of ["beforeunload", "pagehide"]) {
    window.addEventListener(event, () => stamp(event))
  }
})()
