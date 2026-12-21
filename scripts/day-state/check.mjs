import console from 'node:console'
import process from 'node:process'
import assert from 'node:assert/strict'
import { homedir, tmpdir, userInfo } from 'node:os'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { checkModel } from './model.mjs'
import { replay } from './replay.mjs'

const args = process.argv.slice(2)
const compare = args.length === 1 && args[0] === '--compare'
assert(compare || args.length === 0, 'Usage: node scripts/day-state/check.mjs [--compare]')
assert.notEqual(realpathSync(homedir()), realpathSync(userInfo().homedir), 'Use a temporary HOME')
assert(!process.env.ZDOTDIR && !process.env.HISTFILE)
const work = mkdtempSync(join(tmpdir(), 'day-state-check-'))
const failed = []
function attempt(label, run) {
  console.log('\nChecking', label)
  try {
    run()
  } catch (error) {
    console.error(label, error)
    failed.push(label)
  }
}
try {
  attempt('finite model', () => checkModel(work, compare))
  attempt('product comparison', () => replay(work, attempt))
} finally {
  rmSync(work, { recursive: true, force: true })
}
if (failed.length) {
  console.error('Day-state failures:', failed.join(', '))
  process.exitCode = 1
}
