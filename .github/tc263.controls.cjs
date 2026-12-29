const assert = require("node:assert/strict")
const {EventEmitter} = require("node:events")
const closeOnce = require("./tc263.close.cjs")

// Simulate the event channels separately, including misleading independent titlebar logs.
async function exercise(test) {
  const popup = new EventEmitter()
  const record = {start:{originMs:performance.timeOrigin}, events:[]}
  const mark = (event, fields) => record.events.push({event, ...fields})
  let listener
  let closed = false
  let clicks = 0
  global.document = {}
  global.window = {tc263:{doc:document}, addEventListener(type, fn) {
    if (type === "click") listener = fn
  }}
  global.Element = class { closest() { return test === "wrong_button" ? null : this } }
  const element = new Element()
  element.ownerDocument = document
  const page = {isClosed:() => test === "main_closed", evaluate:fn => fn()}
  popup.isClosed = () => closed
  const close = {page:() => test === "wrong_locator" ? page : popup, evaluate:fnWithToken}
  function fnWithToken(fn, token) { return fn(element, token) }
  const debug = console.debug
  console.debug = text => popup.emit("console", {type:() => "debug", text:() => text,
    page:() => test === "wrong_sender" ? page : popup})
  async function click() {
    clicks++
    if (test !== "missing_event") listener({isTrusted:test !== "fake", target:element, button:0})
    if (test !== "missing_title") mark("titlebar", {win:1, doc:1,
      originMs:test === "wrong_origin" ? 0 : performance.timeOrigin})
    closed = test !== "open"
    if (test !== "missing_close") mark("closed", {win:test === "wrong_window" ? 2 : 1, doc:1})
    if (test === "reload") global.document = {}
    if (test === "page_error") mark("pageerror", {win:0})
    if (test === "other") throw Error("locator.click: Timeout")
    if (test === "substring") throw Error("locator.click: Protocol error: Target closed")
    if (test !== "fulfilled") throw Error("locator.click: Target page, context or browser has been closed")
  }
  try {
    await closeOnce({page, popup, close, click, ids:new Map([[popup,1]]), record, mark})
  } finally {
    console.debug = debug
    assert.equal(clicks, test === "wrong_locator" ? 0 : 1)
  }
}
async function controls() {
  for (const test of ["target_closed","fulfilled","missing_event","missing_title","fake","wrong_button",
      "wrong_locator","wrong_sender","wrong_origin","wrong_window","missing_close","open","main_closed",
      "reload","page_error","other","substring"]) {
    const pass = test === "target_closed" || test === "fulfilled"
    const accepted = await exercise(test).then(() => true, e => {
      if (!/^locator\.click: |^wrong_window$/.test(e.message)) throw e
      return false
    })
    assert.equal(accepted, pass, test)
    console.log(test, accepted ? "accepted" : "rejected")
  }
}
controls().catch(() => { process.exitCode = 1 })
