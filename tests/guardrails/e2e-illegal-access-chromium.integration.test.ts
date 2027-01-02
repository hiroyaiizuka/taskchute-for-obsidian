import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { testWithBinaries } from '@tests/support/platform'

// What Playwright tells of an error, such as where it came from, is only known with a real browser.
// Chrome stands in for Obsidian under the real fixture and launcher. No Obsidian starts.

const REPO_ROOT = path.resolve(__dirname, '../..')
const CHROME = process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome'
const withChrome = testWithBinaries([CHROME])

const PAGE = `<script>
window.app = {
  vault: { adapter: { basePath: decodeURIComponent(location.hash.slice(1)) } },
  workspace: { layoutReady: true },
  plugins: { plugins: { "taskchute-plus": {} } },
}
</script>`

// Code given to a timer as text has no origin in Chromium, as Obsidian's own error has none. Nor has
// a rejection passed on by .then() or return, though that one is never Obsidian's.
const SPEC = `import { test } from ${JSON.stringify(path.join(REPO_ROOT, 'tests/e2e/fixtures'))}

for (const [title, code, before] of [
  ["without an origin", 'setTimeout("throw \\'illegal access\\'")'],
  ["from the plugin", 'throw "illegal access"'],
  ["passed on by then", 'Promise.reject("illegal access").then(() => {})'],
  ["passed on by return, after a reload", 'const fail = async () => { await 0; throw "illegal access" }; (async () => fail())()', "reload"],
  ["passed on by then, after a restart", 'Promise.reject("illegal access").then(() => {})', "restart"],
]) {
  test(title, async ({ obsidian }) => {
    if (before === "reload") await obsidian.page.reload()
    if (before === "restart") await obsidian.reopen({ killed: true })
    const { page, errors } = obsidian
    Object.defineProperty(process, "platform", { value: "linux" })
    const opened = page.context().waitForEvent("page")
    await page.evaluate(() => {
      const settings = window.open("about:blank", "_blank", "popup")
      const content = settings.document.createElement("div")
      content.className = "vertical-tab-content"
      settings.document.body.append(content)
      window.settings = settings
    })
    const settings = await opened
    // The launcher looks at a new window again and again, up to half a second apart.
    await page.waitForTimeout(1_500)
    // Not about time: with the clock stopped, an error that comes late on a slow machine is judged
    // the same. The 100 ms have their own cases in e2e-illegal-access.test.ts.
    const now = performance.now()
    performance.now = () => now
    await Promise.all([settings.waitForEvent("close"), page.evaluate(() => window.settings.close())])
    await page.evaluate((script) => {
      const element = document.createElement("script")
      element.textContent = "setTimeout(() => { " + script + " }, 20)\\n//# sourceURL=plugin:taskchute-plus"
      document.head.append(element)
      // Waited for in the page, so whatever it threw until then has arrived before the answer.
      return new Promise((resolve) => setTimeout(resolve, 300))
    }, code)
    delete performance.now
    console.log(title + ": " + JSON.stringify(errors))
  })
}
`

let dir: string

beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-illegal-access-chromium-')))
  for (const file of ['main.js', 'manifest.json', 'styles.css']) fs.writeFileSync(path.join(dir, file), '')
  fs.writeFileSync(path.join(dir, 'playwright.config.ts'), 'export default { testDir: ".", workers: 2, fullyParallel: true }\n')
  fs.writeFileSync(path.join(dir, 'origin.spec.ts'), SPEC)
  fs.writeFileSync(path.join(dir, 'page.html'), PAGE)
  fs.writeFileSync(path.join(dir, 'counted.jsonl'), '')
  // Started the way Obsidian is; the vault is next to the config folder.
  fs.writeFileSync(
    path.join(dir, 'obsidian'),
    `#!/bin/sh
for option; do case $option in --user-data-dir=*) config=\${option#--user-data-dir=} ;; esac; done
exec "$CHROME" --headless --use-mock-keychain --no-first-run "$@" "file://${dir}/page.html#\${config%/config}/vault"
`,
    { mode: 0o755 },
  )
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

withChrome.test('an "illegal access" the plugin throws or rejects with fails the E2E test; one thrown from nowhere is counted', () => {
  const { stdout } = spawnSync(
    process.execPath,
    [path.join(REPO_ROOT, 'node_modules/@playwright/test/cli.js'), 'test', '-c', dir, '--reporter=list'],
    {
      cwd: dir,
      encoding: 'utf8',
      timeout: 80_000,
      env: {
        ...process.env,
        // Playwright refuses to run where it sees a Jest worker.
        JEST_WORKER_ID: undefined,
        // Its output is read below, without colours.
        FORCE_COLOR: undefined,
        CHROME: withChrome.paths[CHROME],
        // No AI programs there, whose links the launcher cannot make again at a restart.
        PATH: '/usr/bin:/bin',
        TASKCHUTE_E2E_OBSIDIAN: path.join(dir, 'obsidian'),
        TASKCHUTE_E2E_PLUGIN_DIR: dir,
        TASKCHUTE_E2E_ILLEGAL_ACCESS_LOG: path.join(dir, 'counted.jsonl'),
      },
    },
  )
  const rejected = '["[error] illegal access (rejected)"]'
  const seen = stdout.split('\n').filter((line) => /^[\w ,]+: \[/.test(line))
  expect(seen.sort()).toEqual(
    [
      'without an origin: []',
      'from the plugin: ["[pageerror] illegal access"]',
      `passed on by then: ${rejected}`,
      `passed on by return, after a reload: ${rejected}`,
      `passed on by then, after a restart: ${rejected}`,
    ].sort(),
  )
  expect(stdout).toMatch(/✓.*without an origin/)
  expect(stdout).toMatch(/^ +4 failed$/m)
  const counted = fs.readFileSync(path.join(dir, 'counted.jsonl'), 'utf8').split('\n')
  expect(counted.filter((line) => line.includes('without an origin'))).toHaveLength(1)
  expect(counted.filter((line) => line.includes('from the plugin'))).toEqual([])
}, 90_000)
