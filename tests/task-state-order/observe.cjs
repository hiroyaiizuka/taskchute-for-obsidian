const { isDeepStrictEqual } = require('node:util')

module.exports = function observe(name, trace, actual, expected) {
  const verdict = isDeepStrictEqual(actual, expected) ? 'PASS' : 'VIOLATION'
  const row = { name, trace, actual, expected, verdict }
  process.stdout.write('ORDER ' + JSON.stringify(row) + '\n')
  if (verdict !== 'PASS') throw new Error('VIOLATION ' + name)
}
