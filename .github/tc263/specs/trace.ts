import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import type { ObsidianSession } from "../../obsidian/launch"

let id = "", title = "", phase = "", count = 0, generation = 0
const out = () => path.join(process.env.TC_EVIDENCE!, "events.jsonl")
export function record(event: string, fields: object = {}) {
  fs.appendFileSync(out(), JSON.stringify({
    id, title, phase, generation, event, us: Math.round(performance.now() * 1000), ...fields,
  }) + "\n")
}
export function step(s: string) {
  phase = s
  record("step")
}
const rejection = "[ProjectScreen] Could not save a comment Error: The original project note is no longer available"
const expected = new Map<string,string>()
export function expectedConsole() {
  if (process.env.GROUP !== "recreate") return []
  return ["reject-delete","reject-undo"].map(key => expected.get(key) ?? "missing " + key)
}
export function begin(name: string, testId: string) {
  id = testId
  expected.clear()
  title = name
  count = generation = 0
  step("launch")
}
export function watch(page: Page) {
  generation++
  const attach = (p: Page, role: string) => {
    function failure(kind: string, text: string, source: string, args = 0) {
      count++
      const origin = /plugin:taskchute-plus/.test(source) ? "plugin frame" : source ? "unmarked" : "unknown"
      // Chromium prints the Error stack after its message. Only stack frames may follow.
      const exact = args === 2 && text.startsWith(rejection) && /^(?:\n {4}at [^\n]+)*$/.test(text.slice(rejection.length))
      const message = text === "illegal access" ? text : exact ? rejection : "other"
      if (process.env.GROUP === "recreate" && role === "main" && origin === "plugin frame" &&
          kind === "console.error" && exact && ["reject-delete","reject-undo"].includes(phase)) {
        expected.set(phase, "[error] " + text)
      }
      record("error", { role, kind, message, origin, count })
    }
    p.on("pageerror", e => failure("pageerror", e.message, e.stack?.split("\n").slice(1).join("\n") ?? ""))
    p.on("console", msg => {
      if (process.env.GROUP === "recreate" && role === "main" && phase === "replace-and-delete" &&
          msg.type() === "info" && msg.text() === "tc263:reject-delete") step("reject-delete")
      if (role === "main" && msg.type() === "info" && /^tc263:(closing|returned)$/.test(msg.text())) {
        step(msg.text().slice(6) + ":settings")
      }
      if (msg.type() === "error") failure("console.error", msg.text(), msg.location().url, msg.args().length)
      if (/^tc263:(click|close|input|loadStart|loadEnd|repeat|press)$/.test(msg.text())) record(msg.text(), { role })
    })
    p.on("close", () => record("closed", { role }))
  }
  attach(page, "main")
  page.context().on("page", popup => {
    if (popup !== page) {
      attach(popup, "popup")
      record("opened", { role: "popup" })
    }
  })
}
export async function outcome(session: ObsidianSession, assertions: boolean) {
  const ui = await session.page.evaluate(() => {
    const text = (document.querySelector<HTMLTextAreaElement>(".taskchute-comment-input"))?.value
    return {
      draft: text == null ? "absent" : ["Earlier", "Draft", "Draft continued", "Next lesson", ""].includes(text) ? text : "other",
      posts: document.querySelectorAll(".taskchute-comment-text").length,
      button: !!document.querySelector(".project-screen-frame > .taskchute-day-comments-button:not([hidden])"),
    }
  }).catch(() => null)
  let settings = null, savedPost = false
  try {
    const s = JSON.parse(fs.readFileSync(path.join(session.vaultDir, ".obsidian/plugins/taskchute-plus/data.json"), "utf8")) as Record<string, unknown>
    settings = { day: s.dayCommentsEnabled, project: s.projectCommentsEnabled, minutes: s.defaultReminderMinutes }
  } catch { /* A fresh vault can have no settings file. */ }
  for (const name of ["Projects","Project"]) {
    const note = path.join(session.vaultDir, "TaskChute", name, "Course site.md")
    if (fs.existsSync(note)) savedPost ||= /The outline is ready|Opens on 1\/31|Earlier/.test(fs.readFileSync(note, "utf8"))
  }
  record("operations", { assertions, ui, settings, savedPost, mainErrors: session.errors.length })
  step("teardown")
}
export function finish() {
  record("finished", { count })
  return count - expected.size
}
