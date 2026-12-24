// Usage: node compare.cjs <folder with base-*.json and fixed-*.json>
// Prints what each key does before and after, and fails when something else changed or Ctrl+C does not stop.
const fs = require('node:fs')
const path = require('node:path')
const dir = process.argv[2]
const wrong = []
const same = (value) => JSON.stringify(value).replace(/stops in \d+ ms/g, 'stops')
const files = fs.readdirSync(dir)
const names = files.filter((name) => /^base-.*\.json$/.test(name)).map((name) => name.slice(5))
if (!names.length) wrong.push('nothing was measured')
for (const name of names) {
  if (!files.includes(`fixed-${name}`)) { wrong.push(`no fixed-${name}`); continue }
  const [base, fixed] = ['base', 'fixed'].map((piece) => JSON.parse(fs.readFileSync(path.join(dir, `${piece}-${name}`), 'utf8')))
  for (const [shell, before] of Object.entries(base.shells)) {
    const after = fixed.shells[shell]
    console.log(`\n### ${shell} (${before.version || 'no version'}) on ${base.system}\n\n| What | Before | After |\n| --- | --- | --- |`)
    for (const what of Object.keys(before).filter((key) => key !== 'version')) {
      const [left, right] = [before[what], after[what]]
      const cell = (value) => (typeof value === 'string' ? value : JSON.stringify(value)).replaceAll('|', '\\|')
      const is = same(left) === same(right)
      console.log(`| ${what.replaceAll('|', '\\|')} | ${cell(left)} | ${is ? 'the same' : cell(right)} |`)
      const isCtrlC = /Ctrl\+C$/.test(what) && !/line is written/.test(what)
      if (String(right).startsWith('ERROR') || String(left).startsWith('ERROR')) wrong.push(`${shell}: ${what}: ${cell(left)} / ${cell(right)}`)
      else if (isCtrlC && !String(right).startsWith('stops')) wrong.push(`${shell}: ${what}: ${cell(right)}`)
      else if (!isCtrlC && !is && !/line is written/.test(what)) wrong.push(`${shell}: ${what} changed: ${cell(left)} / ${cell(right)}`)
      if (/line is written/.test(what) && !is && right !== 'a new line, and the next command runs') wrong.push(`${shell}: ${what}: ${cell(right)}`)
    }
    if (/bash$/.test(shell) && !same(before['new terminal, sleep, Ctrl+C']).includes('goes on')) wrong.push(`${shell}: the bug is not there without the fix`)
  }
}
console.log(wrong.length ? `\nNOT AS EXPECTED\n${wrong.join('\n')}` : '\nAll as expected.')
process.exit(wrong.length ? 1 : 0)
