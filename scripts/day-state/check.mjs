import console from 'node:console'
import process from 'node:process'
import assert from 'node:assert/strict'
import { homedir, tmpdir, userInfo } from 'node:os'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { checkModel } from './model.mjs'
import { replay, compareProduct } from './replay.mjs'

const args = process.argv.slice(2)
const compare = args.length === 1 && args[0] === '--compare'
const groups = {
  '--five': 'routes', '--edges': 'edges', '--retry': 'retry', '--sync': 'sync',
  '--updates': 'updates', '--reread': 'reread', '--pending': 'pending', '--product': 'product',
  '--arrival': 'arrival', '--changes': 'changes', '--append': 'append',
}
const target = args.length === 2 && Object.hasOwn(groups, args[0]) && /^[0-9a-f]{40}$/.test(args[1])
assert(target || compare || args.length === 0,
  'Usage: node scripts/day-state/check.mjs [--compare | (' + Object.keys(groups).join(' | ') + ') SHA]')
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
  if (target) {
    try {
      process.exitCode = compareProduct(work, args[1], groups[args[0]])
    } catch (error) {
      console.error('INCOMPLETE', error)
      process.exitCode = 2
    }
  } else {
    attempt('finite model', () => checkModel(work, compare))
    attempt('product comparison', () => replay(work, attempt))
  }
} finally {
  rmSync(work, { recursive: true, force: true })
}
if (failed.length) {
  console.error('Day-state failures:', failed.join(', '))
  process.exitCode = 1
}
