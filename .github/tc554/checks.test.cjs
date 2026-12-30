const test = require("node:test")
const assert = require("node:assert/strict")
const {judge} = require("./judge.cjs")
const {safe} = require("./guard.cjs")
function sample(title, control = false) {
  const r = {status: control ? "failed" : "passed", errors: control ? [{message:"Error: TC554_REGRESSION_C4 stale"}] : []}
  const s = {id:"a", title, ok: !control, tests:[{expectedStatus:"passed",results:[r]}]}
  const report = {suites:[{specs:[s]}], errors:[]}
  const end = {id:"a", event:"finished", errors:0, expected:0}
  const events = [{id:"a",event:control ? "regression" : "operations", tag:"C4", ok:!control},end]
  return {r, end, events, check: () => judge(report,events,1,+control,control)}
}
test("a popup error fails an otherwise passing operation", () => {
  const x = sample("C1 day")
  assert.ok(x.check())
  x.events.push({id:"a", event:"error", role:"popup"})
  assert.ok(!x.check())
})
test("only the marked regression proves a control", () => {
  const x = sample("C4 modal", true)
  assert.ok(x.check())
  x.r.errors[0].message = "Timeout"
  assert.ok(!x.check())
})
test("C3 requires exactly one injected error", () => {
  const x = sample("C3 save")
  assert.ok(!x.check())
  const event = {id:"a", event:"error", injected:true, phase:"reject-save", role:"main", kind:"console.error",
    message:"[CommentsController] Failed to save the log folder Error: tc554-injected-save-failure"}
  x.events.push(event)
  x.end.errors = x.end.expected = 1
  assert.ok(x.check())
  for (const field of ["phase", "role", "kind", "message"]) {
    x.events[2] = {...event, [field]:"other"}
    assert.ok(!x.check())
  }
  x.events[2] = event
  x.events.push(event)
  assert.ok(!x.check())
})
test("reject identifying text", () => {
  for (const value of ["/Users/example", "C:\\Users\\example", "a@example.test", "ghp_012345678901234", "Bearer value"]) assert.equal(safe(value), false)
  assert.ok(safe("Finish the outline before lunch"))
})
test("a URL remains blocked by rule 2", () => {
  assert.equal(require("./guard.cjs").rule("https://www.chromestatus.com/feature/5082396709879808"), 2)
})
test("distinguish misplaced typing from missing task IDs", () => {
  const {position} = require("./typing.cjs")
  assert.equal(position("and typed right after.First line."), "at-start")
  assert.equal(position("First line.\n\nDraft intro unsaved and typed right after.\n\nLast line.\n"), "correct")
  assert.equal(position(undefined), "missing")
})
test("native reports must cover exactly one of four disjoint shards", () => {
  const {coverage,inspect} = require("./full.cjs")
  const list = (...ids) => ({errors:[], specs:ids.map(id => ({id, tests:[{}]}))})
  const all = list("a","b","c","d")
  const parts = ["d","b","a","c"].map(id => list(id))
  assert.equal(coverage(all,parts,3,list("a")), 4)
  assert.throws(() => coverage(all,parts,3,list("b")))
  assert.throws(() => coverage(all,[parts[0],...parts.slice(0,3)],3,list("b")))
  const result = {errors:[], retry:0, status:"skipped"}
  const s = {ok:true, file:"example.spec.ts", tests:[{expectedStatus:"skipped",results:[result]}]}
  assert.ok(inspect(s).ok)
  result.errors.push({})
  assert.ok(!inspect(s).ok)
})
