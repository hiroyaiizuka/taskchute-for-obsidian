// Instrument a disposable copy of the test harness only.
const fs = require('node:fs')
const path = require('node:path')
const base = path.resolve(process.argv[2], 'tests/e2e')
if (base === path.resolve(__dirname, '../../tests/e2e')) throw Error('need isolated copy')
fs.cpSync(path.join(__dirname, 'specs'), path.join(base, 'specs/tc263'), { recursive: true })
function patch(file, edits) {
  const target = path.join(base, file)
  let body = fs.readFileSync(target, 'utf8')
  for (const [from, to] of edits) {
    if (body.split(from).length !== 2) throw Error('unexpected harness: ' + file)
    body = body.replace(from, () => to)
  }
  fs.writeFileSync(target, body)
}
patch('obsidian/launch.ts', [
  ['import net from', 'import { watch } from "../specs/tc263/trace"\nimport net from'],
  ['return process.platform === "darwin" ? ["--use-mock-keychain"] : []','return ["--use-mock-keychain"]'],
  [`  try {
    return await launchOnce(options, opened)
  } catch (error) {
    if (!windowWasClosed(error)) throw error
    return launchOnce(options, opened)
  }`, '  return await launchOnce(options, opened)'],
  ['fs.copyFileSync(source, path.join(pluginDir, file))', `fs.copyFileSync(source, path.join(pluginDir, file))
    if (!fs.readFileSync(source).equals(fs.readFileSync(path.join(pluginDir, file)))) throw Error("bundle mismatch")`],
  ['await page.reload()', 'watch(page)\n    await page.reload()'],
])
patch('fixtures.ts', [
  ['import fs from', 'import { begin, finish, outcome } from "./specs/tc263/trace"\nimport fs from'],
  ['const session = await launchObsidian', 'begin(testInfo.title)\n    const session = await launchObsidian'],
  ['await use(session)', 'await use(session)\n      await outcome(session, testInfo.errors.length === 0)'],
  ['await session.close()', 'await session.close()\n      expect(finish(), "all windows must be error-free").toBe(0)'],
])
if (process.env.GROUP !== 'control') {
  patch('specs/projects/project-comments.spec.ts', [
    ['import fs from', 'import { step } from "../tc263/trace"\nimport fs from'],
    ['const popout =', 'step("opening:" + key + ":" + value)\n  const popout ='],
    ['\n  await toggle.click()', '\n  step("toggle:" + key + ":" + value)\n  await toggle.click()'],
    ['await close.click()', 'step("closing:" + key + ":" + value)\n    await close.click()'],
    ['if (preferences !== page) await expect.poll(() => preferences.isClosed()).toBe(true)', 'if (preferences !== page) await expect.poll(() => preferences.isClosed()).toBe(true)\n  step("returned:" + key + ":" + value)'],
  ])
}
