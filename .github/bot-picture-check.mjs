import console from "node:console"
import process from "node:process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

// isolation                       no real home, no secrets
// collect <output> <evidence>     what the stand-in AI wrote down, of each test


const [mode, ...args] = process.argv.slice(2)
const fail = (text) => {
  console.error(text)
  process.exitCode = 1
}
const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [])

if (mode === "isolation") {
  if (os.homedir() !== process.env.HOME || fs.realpathSync(os.homedir()) === fs.realpathSync(os.userInfo().homedir)) fail("The home folder is not one of its own")
  const names = Object.keys(process.env).filter((name) => /KEY|TOKEN|SECRET|PASSWORD/i.test(name))
  if (names.length) fail(`Variables with the name of a secret: ${names.join()}`)
}

if (mode === "collect") {
  const [output, evidence] = args
  const to = path.join(evidence, "ai")
  fs.mkdirSync(to, { recursive: true })
  for (const test of fs.existsSync(output) ? fs.readdirSync(output) : []) {
    const log = path.join(output, test, "home", ".fake-claude", "received.jsonl")
    if (fs.existsSync(log)) fs.copyFileSync(log, path.join(to, `${test}.jsonl`))
    for (const name of ["error-context.md"]) {
      const file = path.join(output, test, name)
      if (fs.existsSync(file)) fs.copyFileSync(file, path.join(to, `${test}.${name}`))
    }
    const attached = path.join(output, test, "attachments")
    if (fs.existsSync(attached)) fs.cpSync(attached, path.join(evidence, "failed", test), { recursive: true })
  }
}


if (mode === "collect") {
  const [, dir, total] = args
  const final = lines(path.join(dir, "observations.jsonl")).filter(r => r.step === "end")
  if (new Set(final.map(r => r.op)).size !== Number(total)) fail("Incomplete cases")
  for (const {op, expected, deliveries} of final) {
    const sessions = new Set(deliveries.map(d => d.session))
    if (sessions.size !== 1 || sessions.has("")) fail("Unexpected session")
    for (const [text,count] of Object.entries(expected)) {
      const actual = deliveries.reduce((n,d) => n + d.text.split(text).length - 1, 0)
      fs.appendFileSync(path.join(dir,"counted.txt"), [op, ...sessions, text, actual, count].join("\t")+"\n")
      if (actual !== count) fail("Unexpected count")
    }
  }
}
