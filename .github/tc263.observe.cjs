const fs = require("node:fs")
const path = require("node:path")

// Installed only in the isolated fixture, before it hands the main page to the spec.
module.exports = async function observe(session) {
  const {page, vaultDir, errors} = session
  const ctx = page.context()
  const record = {pre: errors.length, events: []}
  const mark = (event, fields = {}) => record.events.push({at: Date.now(), event, ...fields})
  let windows = 0
  function watch(target, win) {
    let doc = 1
    const log = (event, fields) => mark(event, {win, doc, ...fields})
    log("open")
    target.on("framenavigated", frame => {
      if (frame === target.mainFrame()) { doc++; log("navigation") }
    })
    target.on("close", () => log("closed"))
    target.on("pageerror", e => {
      const frames = (e.stack || "").split("\n").filter(line => /^\s*at /.test(line))
      const i = frames.findIndex(line => /plugin:taskchute-plus(?::|$)/.test(line))
      log("pageerror", {illegal: /illegal access/i.test(e.message),
        origin: i === 0 ? "plugin_top" : i > 0 ? "plugin_below" : frames.length ? "unmarked" : "unknown"})
    })
    target.on("console", m => {
      if (m.type() === "error") log("console_error", {illegal: /illegal access/i.test(m.text())})
      const tag = /^tc263:(document|titlebar|beforeunload|pagehide):([0-9.]+):([0-9.]+)$/.exec(m.text())
      if (tag) log(tag[1], {originMs: Number(tag[2]), rendererMs: Number(tag[3])})
    })
  }
  watch(page, 0)
  ctx.on("page", target => watch(target, ++windows))
  await ctx.addInitScript(() => {
    if (window.top !== window) return
    const log = tag => console.debug("tc263:" + tag + ":" + performance.timeOrigin + ":" + performance.now())
    log("document")
    window.addEventListener("click", e => {
      if (e.isTrusted && e.target instanceof Element &&
          e.target.closest('.titlebar-button.mod-close, .titlebar .mod-close, .titlebar [aria-label="Close window" i], .titlebar [aria-label="Close" i]')) log("titlebar")
    }, true)
    for (const event of ["beforeunload","pagehide"]) window.addEventListener(event, () => log(event), true)
  })
  record.start = await page.evaluate(() => {
    const plugin = window.app.plugins.plugins["taskchute-plus"]
    const sample = s => ({project: s?.projectCommentsEnabled ?? null, day: s?.dayCommentsEnabled ?? null,
      minutes: s?.defaultReminderMinutes ?? null})
    const events = []
    const mark = (event, extra = {}) => events.push({rendererMs: performance.now(), event, ...extra})
    window.tc263 = {sample, events}
    let id = 0
    for (const method of ["saveSettings", "saveData"]) {
      const original = plugin[method]
      plugin[method] = function (...args) {
        const ref = ++id
        mark(method, {ref, values: sample(method === "saveSettings" ? this.settings : args[0])})
        const result = original.apply(this, args)
        result.then(() => mark(method + ".end", {ref}), () => mark(method + ".failed", {ref}))
        return result
      }
    }
    for (const type of ["click","input"]) window.addEventListener(type, e => {
      if (!(e.target instanceof Element)) return
      if (e.target.closest(".project-screen-frame > .taskchute-day-comments-button")) mark("button", {trusted: e.isTrusted})
      if (type === "input" && e.target.closest(".project-screen-frame > .taskchute-day-comments-window textarea")) mark("draft", {trusted: e.isTrusted})
    }, true)
    for (const type of ["beforeunload","pagehide","error","unhandledrejection"])
      window.addEventListener(type, () => mark(type), true)
    return {originMs: performance.timeOrigin, values: sample(plugin.settings)}
  })
  mark("body")
  return async function finish() {
    mark("body_end", {errors: errors.length})
    try {
      record.final = await page.evaluate(async () => {
        const p = window.app.plugins.plugins["taskchute-plus"]
        const {events, sample} = window.tc263
        const live = sample(p.settings)
        const readAt = performance.now()
        const reread = sample(await p.loadData())
        return {originMs: performance.timeOrigin, events, live, readAt, reread}
      })
      const s = JSON.parse(fs.readFileSync(path.join(vaultDir, ".obsidian/plugins/taskchute-plus/data.json"), "utf8"))
      record.disk = {project: s.projectCommentsEnabled, day: s.dayCommentsEnabled, minutes: s.defaultReminderMinutes}
      record.noteIntact = fs.readFileSync(path.join(vaultDir, "TaskChute/Projects/Course site.md"), "utf8") === "---\nstatus: todo\n---\n"
    } catch {
      record.readFailed = true
    } finally {
      record.errors = errors.length
      fs.writeFileSync(path.join(process.env.TC_EVIDENCE, "observed.json"), JSON.stringify(record, null, 2), {flag:"wx"})
    }
  }
}
