const {randomUUID} = require("node:crypto")
const classify = require("./tc263.classify.cjs")

// Keep the click in the spec. Observe only this element, in this page, during this call.
module.exports = async function closeOnce({page, popup, close, click, ids, record, mark}) {
  const win = ids.get(popup)
  if (!win || popup === page || close.page() !== popup || popup.isClosed()) throw Error("wrong_window")
  const start = record.events.length
  const token = randomUUID()
  const receipts = []
  const listen = m => {
    if (m.page() === popup && m.type() === "debug" && m.text().startsWith(token))
      receipts.push(m.text() === token + "yes")
  }
  popup.on("console", listen)
  try {
    const originMs = await close.evaluate((button, token) => {
      window.addEventListener("click", e => {
        const selector = '.titlebar-button.mod-close, .titlebar .mod-close, .titlebar [aria-label="Close window" i], .titlebar [aria-label="Close" i]'
        const trusted = e.isTrusted && e.button === 0 && e.target instanceof Element &&
          e.target.closest(selector) === button && button.ownerDocument === document
        console.debug(token + (trusted ? "yes" : "no"))
      }, {capture:true, passive:true, once:true})
      return performance.timeOrigin
    }, token)
    let failure
    try {
      await click()
    } catch (e) {
      if (!/^locator\.click: (?:Target page, context or browser has been closed|Target closed)\.?$/.test(e.message?.split(/\r?\n/, 1)[0])) {
        mark("close_rejected", {win, kind:classify(e).kind})
        throw e
      }
      failure = e
    }
    const sameMain = !page.isClosed() && await page.evaluate(() =>
      window.tc263?.doc === document ? performance.timeOrigin : null) === record.start.originMs
    const events = record.events.slice(start)
    const titles = events.filter(e => e.event === "titlebar")
    const closed = events.filter(e => e.event === "closed")
    const trusted = receipts.length === 1 && receipts[0] && titles.length === 1 &&
      titles[0].win === win && titles[0].originMs === originMs
    const sameClosed = closed.length === 1 && closed[0].win === win && popup.isClosed() &&
      titles[0]?.doc === closed[0].doc && events.indexOf(titles[0]) < events.indexOf(closed[0])
    const stable = !record.events.some(e => ["navigation","pageerror","console_error"].includes(e.event) ||
      (e.win === 0 && e.event === "closed"))
    // A fulfilled click still has the spec's isClosed poll and the final ordered close checks.
    const accepted = trusted && sameMain && stable && (sameClosed || (!failure && closed.length === 0))
    mark("close_check", {win, originMs, kind:failure ? "target_closed" : "fulfilled",
      trusted, sameClosed, sameMain, stable, accepted})
    if (!accepted) throw failure ?? Error("close_evidence_missing")
  } finally {
    popup.off("console", listen)
  }
}
