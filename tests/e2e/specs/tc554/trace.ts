import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"

let id = "", title = "", phase = "", errors = 0
let expected: string[] = []
export function record(event: string, fields: object = {}) {
  fs.appendFileSync(path.join(process.env.TC_REPORT!, "events.jsonl"),
    JSON.stringify({ id, title, phase, event, sha: process.env.TC554_TARGET_SHA, ...fields }) + "\n")
}
export function step(name: string) {
  phase = name
  record("step")
}
export function begin(name: string, testId: string) {
  id = testId
  title = name
  errors = 0
  expected = []
  step("launch")
}
const rejection = "[CommentsController] Failed to save the log folder Error: tc554-injected-save-failure"
export function watch(page: Page) {
  const attach = (p: Page, role: string) => {
    p.on("pageerror", e => {
      errors++
      record("error", { role, kind: "pageerror", message: e.message })
    })
    p.on("console", msg => {
      if (msg.type() !== "error") return
      errors++
      const text = msg.text()
      const exact = text.startsWith(rejection) && /^(?:\n {4}at [^\n]+)*$/.test(text.slice(rejection.length))
      const injected = exact && msg.args().length === 2 && role === "main" &&
        msg.location().url.includes("plugin:taskchute-plus") && title.startsWith("C3 ") &&
        phase === "reject-save" && expected.length === 0
      if (injected) expected.push("[error] " + text)
      record("error", { role, kind: "console.error", injected, message: exact ? rejection : text.split("\n")[0] })
    })
  }
  attach(page, "main")
  page.context().on("page", p => { if (p !== page) attach(p, "popup") })
}
export function expectedConsole() {
  return expected
}
export function finish() {
  record("finished", { errors, expected: expected.length })
  return errors - expected.length
}
