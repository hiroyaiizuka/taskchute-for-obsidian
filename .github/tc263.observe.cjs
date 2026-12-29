const fs = require("node:fs")
const path = require("node:path")
const classify = require("./tc263.classify.cjs")
const closeOnce = require("./tc263.close.cjs")

// Installed only in the isolated fixture, before it hands the main page to the spec.
module.exports = async function observe(session) {
  const {page, vaultDir, errors} = session
  const ctx = page.context()
  const record = {pre: errors.length, events: []}
  let phase = "body"
  const mark = (event, fields = {}) => record.events.push({at: Date.now(), phase, event, ...fields})
  let windows = 0
  const ids = new Map()
  function watch(target, win) {
    ids.set(target, win)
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
      log("pageerror", {kind: classify(e).kind, illegal: /illegal access/i.test(e.message),
        origin: i === 0 ? "plugin_top" : i > 0 ? "plugin_below" : frames.length ? "unmarked" : "unknown"})
    })
    target.on("console", m => {
      if (m.type() === "error") log("console_error", {kind: classify({message:m.text()}).kind, illegal: /illegal access/i.test(m.text())})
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
    window.tc263 = {sample, events, doc:document}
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
  page.tc263Close = (popup, close, click) => closeOnce({page, popup, close, click, ids, record, mark})
  mark("body")
  return async function finish(failed) {
    mark("body_end", {errors: errors.length, failed})
    phase = failed ? "after_failure" : "after_body"
    mark("observe_start")
    await new Promise(resolve => setTimeout(resolve, 500))
    mark("observe_end", {errors:errors.length, mainClosed:page.isClosed()})
    phase = "readback"
    mark("readback_start")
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
    } catch (error) {
      record.readFailed = true
      record.readError = classify(error)
    } finally {
      record.errors = errors.length
      mark("readback_end")
      fs.writeFileSync(path.join(process.env.TC_EVIDENCE, "observed.json"), JSON.stringify(record, null, 2), {flag:"wx"})
    }
    const start = record.events.length
    phase = "attachments"
    mark("teardown_start")
    return {
      closing() {
        phase = "session_close"
        mark("close_start")
      },
      flush() {
        mark("close_end", {errors:errors.length, mainClosed:page.isClosed()})
        fs.writeFileSync(path.join(process.env.TC_EVIDENCE, "teardown.json"),
          JSON.stringify(record.events.slice(start), null, 2), {flag:"wx"})
      },
    }
  }
}
