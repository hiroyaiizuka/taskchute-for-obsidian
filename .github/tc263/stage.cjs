// Instrument a disposable copy of the test harness only.
const fs = require('node:fs')
const path = require('node:path')
const base = path.resolve(process.argv[2], 'tests/e2e')
if (base === path.resolve(__dirname, '../../tests/e2e')) throw Error('need isolated copy')
const full = /^full-[1-4]$/.test(process.env.GROUP)
const destination = path.join(base, 'specs/tc263')
if (full) {
  fs.mkdirSync(destination)
  fs.copyFileSync(path.join(__dirname,'specs/trace.ts'), path.join(destination,'trace.ts'))
} else fs.cpSync(path.join(__dirname, 'specs'), destination, { recursive: true })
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
  ['import fs from', 'import { begin, finish, outcome, expectedConsole } from "./specs/tc263/trace"\nimport fs from'],
  ['const session = await launchObsidian', 'begin(testInfo.title, testInfo.testId)\n    const session = await launchObsidian'],
  ['await use(session)', 'await use(session)\n      await outcome(session, testInfo.errors.length === 0)'],
  ['"console errors / uncaught exceptions in Obsidian").toEqual([])', '"console errors / uncaught exceptions in Obsidian").toEqual(expectedConsole())'],
  ['await session.close()', 'await session.close()\n      expect(finish(), "all windows must be error-free").toBe(0)'],
])
if (!['control','exit-control','close-control'].includes(process.env.GROUP)) {
  patch('specs/projects/project-comments.spec.ts', [
    ['import fs from', 'import { step } from "../tc263/trace"\nimport fs from'],
    ['const popout =', 'step("opening:" + key + ":" + value)\n  const popout ='],
    ['\n  await toggle.click()', '\n  step("toggle:" + key + ":" + value)\n  await toggle.click()'],
    ['await close.click()', 'step("closing:" + key + ":" + value)\n    await close.click()'],
    ['if (preferences !== page) await expect.poll(() => preferences.isClosed()).toBe(true)', 'if (preferences !== page) await expect.poll(() => preferences.isClosed()).toBe(true)\n  step("returned:" + key + ":" + value)'],
  ])
}

if (full) {
  patch('helpers/taskRows.ts', [
    ['      setting.close()', '      console.info("tc263:closing")\n      setting.close()\n      console.info("tc263:returned")'],
  ])
  for (const file of ['app/load-plugin','settings/switch-language','settings/upgrade-to-pro',
    'settings/choose-ai-agents','ai-pane/terminal-tabs']) {
    const target = path.join(base,'specs', file + '.spec.ts')
    const body = fs.readFileSync(target,'utf8')
    const pattern = /^( *)await page\.evaluate\(\(\) => (.+\.setting\.close\(\))\)$/gm
    if (body.match(pattern)?.length !== 1) throw Error('settings close not found in ' + file)
    fs.writeFileSync(target, 'import { step as tc263Step } from "../tc263/trace"\n' +
      body.replace(pattern, '$1tc263Step("closing:settings")\n$&\n$1tc263Step("returned:settings")'))
  }
}
