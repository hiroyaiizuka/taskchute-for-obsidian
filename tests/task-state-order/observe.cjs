const { isDeepStrictEqual } = require('node:util')

if (Intl.DateTimeFormat().resolvedOptions().timeZone !== 'UTC') throw new Error('Run with TZ=UTC')

function record(name, trace, actual, expected) {
  const verdict = isDeepStrictEqual(actual, expected) ? 'PASS' : 'VIOLATION'
  const row = { name, trace, actual, expected, verdict }
  process.stdout.write('ORDER ' + JSON.stringify(row) + '\n')
  return verdict === 'PASS'
}

module.exports = function observe(name, trace, actual, expected) {
  if (!record(name, trace, actual, expected)) throw new Error('VIOLATION ' + name)
}
module.exports.record = record
module.exports.unreached = function unreached(name, trace, reason) {
  process.stdout.write('ORDER ' + JSON.stringify({ name, trace, reason, verdict: 'UNREACHED' }) + '\n')
  throw new Error('UNREACHED ' + name + ' ' + reason)
}
