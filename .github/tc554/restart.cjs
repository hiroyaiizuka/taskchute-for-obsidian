// Names of steps, numbers and flags only. No text or picture of the screen.
const fs = require("node:fs")
const path = require("node:path")
const assert = require("node:assert/strict")
const source = "tests/e2e/specs/ai-pane/leave-nothing-after-background-start.spec.ts"

// The product's own test with its waits and expectations as they are. Only notes of the time are added.
function trace(text) {
  const put = (from, to) => {
    assert.equal(text.split(from).length, 2, from)
    text = text.replace(from, () => to)
  }
  const loop = text.indexOf("  for (const moment of [")
  assert.ok(loop > 0)
  const head = text.slice(0, loop)
  text = text.slice(loop)
  put(`await enableAiTasks(page, agent.cli)
      await addDue(page, DUE)
      await watchViews(page)
`, `const tc = tcTrace(page, vaultDir, agent, moment)
      await enableAiTasks(page, agent.cli)
      await addDue(page, DUE)
      await watchViews(page)
      tc.note("ready")
`)
  put("void plugins.disablePlugin(id).then(() => plugins.enablePlugin(id)).then(resolve)",
    `{ console.log("TC554 off"); void plugins.disablePlugin(id).then(() => { console.log("TC554 is-off"); return plugins.enablePlugin(id) }).then(() => { console.log("TC554 is-on"); resolve() }) }`)
  put("const session = await making\n", `const session = await making; console.log("TC554 " + (session ? "view-made" : "no-view"))\n`)
  put(`        [PLUGIN_ID, moment] as const,
      )
`, `        [PLUGIN_ID, moment] as const,
      )
      tc.note("restarted")
`)
  put("      await expect(async () => {\n        await check(page)", `      tc.note("ai-on-again")\n      await expect(async () => {\n        await check(page)`)
  put(`      await expect.poll(() => agent.messages().length).toBe(1)
      await expectNothingLeft(page, 1)
`, `      tc.note("started")
      await expect.poll(() => agent.messages().length).toBe(1)
      tc.note("asked")
      await expectNothingLeft(page, 1)
      tc.note("nothing-left")
`)
  put(`      expect(await readRunningTaskPaths(vaultDir)).toEqual([DUE])
`, `      expect(await readRunningTaskPaths(vaultDir)).toEqual([DUE])
      tc.note("done")
`)
  return head + `
/** Notes how far a run got, and what there is 50 s after its start, which is before it times out. */
function tcTrace(page: Page, vaultDir: string, agent: { messages(): unknown[] }, moment: string) {
  const began = Date.now()
  const steps: Array<[string, number]> = []
  const row: Record<string, unknown> = { moment, steps }
  const note = (name: string) => steps.push([name, Date.now() - began])
  page.on("console", (message) => { const name = /^TC554 ([a-z-]+)$/.exec(message.text())?.[1]; if (name) note(name) })
  const look = async () => {
    const within = <T>(work: Promise<T>) => Promise.race([work.catch(() => null), new Promise<null>((resolve) => setTimeout(resolve, 4_000, null))])
    const plugin = await within(page.evaluate((id) => {
      const plugins = window.app.plugins as unknown as { plugins: Record<string, unknown>; enabledPlugins?: Set<string> }
      return { loaded: !!plugins.plugins[id], enabled: plugins.enabledPlugins?.has(id) ?? null }
    }, PLUGIN_ID))
    const left = await within(page.evaluate(() => (window as unknown as WatchedWindow).watched.left()))
    const runs = await within(startedPaths(page))
    const kept = await within(readRunningTaskPaths(vaultDir))
    row.state = { at: Date.now() - began, plugin, left, runs: runs?.length ?? null, kept: kept?.length ?? null, asked: agent.messages().length }
  }
  const timer = setTimeout(() => void look(), 50_000)
  tcEnd = async () => {
    clearTimeout(timer)
    if (!row.state && !steps.some(([name]) => name === "done")) await look()
    appendFileSync(process.env.TC_RESTART_OUT!, JSON.stringify(row) + "\\n")
  }
  return { note }
}
let tcEnd: (() => Promise<void>) | undefined
test.afterEach(async () => { await tcEnd?.(); tcEnd = undefined })

` .replace("\\\\n", "\\n") + text
}

if (process.argv[2] === "prepare") {
  const text = `import { appendFileSync } from "node:fs"\n` + trace(fs.readFileSync(source, "utf8"))
  fs.writeFileSync(path.join(path.dirname(source), "restart-traced.spec.ts"), text)
} else {
  const specs = suite => [...(suite.specs || []), ...(suite.suites || []).flatMap(specs)]
  const report = JSON.parse(fs.readFileSync(path.join(process.env.HOME, "restart.json"), "utf8"))
  const results = specs(report).flatMap(s => s.tests.map(t => ({title: s.title, r: t.results[0]})))
  const moments = ["opening", "open", "starting the AI"]
  const number = v => typeof v === "number" || typeof v === "boolean" ? v : null
  const rows = fs.readFileSync(process.env.TC_RESTART_OUT, "utf8").split("\n").filter(Boolean).map(JSON.parse).map(r => ({
    moment: moments.indexOf(r.moment),
    steps: r.steps.map(([name, at]) => [/^[a-z-]+$/.test(name) ? name : "other", number(at)]),
    state: r.state && {at: number(r.state.at), loaded: number(r.state.plugin?.loaded), enabled: number(r.state.plugin?.enabled),
      made: number(r.state.left?.made), open: number(r.state.left?.open), listeners: number(r.state.left?.listeners),
      runs: number(r.state.runs), kept: number(r.state.kept), asked: number(r.state.asked)},
  }))
  const summary = {}
  for (const {title, r} of results) {
    const key = moments.find(m => title.includes("while the view is " + m + " starts")) ?? "other"
    const at = summary[key] ??= {}
    const name = (r?.status ?? "missing") + " " + (r?.errorLocation?.line ?? "-")
    at[name] = (at[name] ?? 0) + 1
  }
  const stopped = rows.filter(r => !r.steps.some(([name]) => name === "done"))
  fs.writeFileSync(path.join(process.env.TC_REPORT, "events.jsonl"), rows.map(r => JSON.stringify(r)).join("\n") + "\n")
  fs.writeFileSync(path.join(process.env.TC_REPORT, "results.json"), JSON.stringify({summary, stopped: stopped.length}))
  console.log(JSON.stringify({summary, stopped}))
  const longest = {}
  for (const r of rows) for (let i = 1; i < r.steps.length; i++) {
    const name = r.moment + " " + r.steps[i - 1][0] + ">" + r.steps[i][0], ms = r.steps[i][1] - r.steps[i - 1][1]
    longest[name] = Math.max(longest[name] ?? 0, ms)
  }
  console.log(JSON.stringify({longest}))
  if (results.length !== 60 || rows.length !== 60) process.exitCode = 1
}
