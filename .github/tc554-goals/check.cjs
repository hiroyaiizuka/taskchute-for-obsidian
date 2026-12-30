const fs = require("node:fs")
const path = require("node:path")
const read = file => JSON.parse(fs.readFileSync(path.join(process.env.HOME, file),"utf8"))
if (process.argv[2] === "guard") {
  const data = fs.readFileSync("evidence/trace.json","utf8").normalize("NFKC").replace(/\\+/g,"/")
  if (data.length > 500000 || /(?:\/(?:Users|home|root|private|tmp|var|mnt|opt|Applications|Volumes|runner|workspaces)\/|[a-z]:\/|~\/|file:\/\/|@|gh[pousr]_|github_pat_|sk-|xox[baprs]-|AKIA|ASIA|AIza|glpat-|npm_|PRIVATE KEY|ssh-|Bearer |eyJ[\w-]+\.|token|secret|password|api[_-]?key|authorization)/i.test(data)) throw Error("unsafe trace")
  for (const trial of JSON.parse(data).trials) for (const e of trial.events) {
    const allowed = new Set([null, "", "T","Ta","TaskChute/G","TaskChute/Go","TaskChute/Goals","TaskChute/Tasks","Goals","Goal"])
    if (![e.folder, ...e.rows.flatMap(r => [r.input,r.dropdown])].every(v => allowed.has(v))) throw Error("unexpected field")
  }
} else {
  const report = read("result.json")
  const trials = [0,1,2].map(i => read("events-" + i + ".json"))
  const results = report.suites.flatMap(s => s.specs).flatMap(s => s.tests).flatMap(t => t.results)
  const broken = process.env.VERSION !== "development" && process.env.READER === "original"
  const summary = {sha: process.env.SUBJECT, reader: process.env.READER, trials,
    results: results.map(r => ({status:r.status, duration:r.duration, location:r.errorLocation?.line ?? null}))}
  fs.writeFileSync(path.join(process.env.TC_ROOT,"evidence/trace.json"),JSON.stringify(summary))
  const goal = "TaskChute/Goals"
  const observed = trials.every(t => t.errors === 0 && !t.events.some(e => e.event.endsWith(".error")) &&
    t.events.some(e => e.folder === goal && e.listed && e.rows.some(r => r.visible && r.input === goal) &&
      (!broken || (!e.rows[0].visible && e.rows[0].input === null && e.rows[0].dropdown !== null))))
  const expected = results.length === 3 && results.every(r => broken ?
    r.status === "failed" && r.errors.length === 1 && r.errors[0].message.includes(goal) &&
      /Received:\s*""/.test(r.errors[0].message.replace(/\x1b\[[\d;]*m/g, "")) : r.status === "passed")
  console.log({results:summary.results, observed, expected, errors:trials.map(t=>t.errors)})
  if (!observed || !expected || report.errors.length || Number(process.argv[3]) !== Number(broken)) process.exitCode = 1
}
