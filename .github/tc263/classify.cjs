// A close is bounded by the request, the observed popup closure and the return.
// The same setting may be changed more than once during a single test.
const rejection = '[ProjectScreen] Could not save a comment Error: The original project note is no longer available'
const attempts = ['reject-delete','reject-undo']
function inspect(data, assertions, group) {
  const closes = [], expected = [], errors = []
  let active, attempt, missing = false, stop = assertions === false
  for (const event of data) {
    const {phase,role,message,kind,origin} = event
    if (event.event === 'step') {
      if (active && phase === 'returned:' + active.phase.slice(8)) active.returned = true
      active = undefined
      if (phase?.startsWith('closing:')) {
        active = {number:closes.length+1, phase, closed:0, returned:false, count:0}
        closes.push(active)
      }
      attempt = attempts.includes(phase) ? phase : undefined
    }
    if (active && event.event === 'closed' && role === 'popup' && phase === active.phase) active.closed++
    if (event.event !== 'error') continue
    if (group === 'recreate' && attempt && phase === attempt && role === 'main' && kind === 'console.error' &&
        origin === 'plugin frame' && message === rejection) {
      expected.push(phase)
      continue
    }
    errors.push(event)
    if (message && message !== 'illegal access' || role && role !== 'main') stop = true
    if (!phase || !role || !message || phase === 'launch') missing = true
    else if (!phase.startsWith('closing:')) stop = true
    else if (!active || phase !== active.phase) missing = true
    else if (++active.count > 3) stop = true
  }
  if (group === 'recreate' && (expected.join() !== attempts.join() || errors.length)) stop = true
  if (closes.some(c => c.count && (c.closed !== 1 || !c.returned))) missing = true
  const verdict = stop ? '止める' : missing || assertions !== true ? '判定できない' :
    errors.length ? '前からある症状だけ' : '合格'
  return {verdict, expected, closes, errors}
}
module.exports = { rejection, inspect }
