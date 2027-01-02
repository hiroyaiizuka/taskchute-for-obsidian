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

// A rejection passed on by .then() has no origin in Chromium, as Obsidian's own error has none.
const SPEC = `import { test } from ${JSON.stringify(path.join(REPO_ROOT, 'tests/e2e/fixtures'))}

for (const [title, code] of [
  ["without an origin", 'Promise.reject("illegal access").then(() => {})'],
  ["from the plugin", 'throw "illegal access"'],
]) {
  test(title, async ({ obsidian: { page } }) => {
    Object.defineProperty(process, "platform", { value: "linux" })
    const opened = page.context().waitForEvent("page")
    await page.evaluate(() => {
      const settings = window.open("about:blank", "_blank", "popup")
      const content = settings.document.createElement("div")
      content.className = "vertical-tab-content"
      settings.document.body.append(content)
      window.settings = settings
    })
    await opened
    // The launcher looks at a new window again and again, up to half a second apart.
    await page.waitForTimeout(1_500)
    await page.evaluate((script) => {
      window.settings.close()
      const element = document.createElement("script")
      element.textContent = "setTimeout(() => { " + script + " }, 20)\\n//# sourceURL=plugin:taskchute-plus"
      document.head.append(element)
    }, code)
    await page.waitForTimeout(300)
  })
}
`

let dir: string

beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-illegal-access-chromium-')))
  for (const file of ['main.js', 'manifest.json', 'styles.css']) fs.writeFileSync(path.join(dir, file), '')
  fs.writeFileSync(path.join(dir, 'playwright.config.ts'), 'export default { testDir: ".", workers: 1 }\n')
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

withChrome.test('an "illegal access" the plugin throws as a string fails the E2E test; one from nowhere is counted', () => {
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
        CHROME: withChrome.paths[CHROME],
        TASKCHUTE_E2E_OBSIDIAN: path.join(dir, 'obsidian'),
        TASKCHUTE_E2E_PLUGIN_DIR: dir,
        TASKCHUTE_E2E_ILLEGAL_ACCESS_LOG: path.join(dir, 'counted.jsonl'),
      },
    },
  )
  expect(stdout).toMatch(/✓.*without an origin/)
  expect(stdout).toMatch(/✘.*from the plugin/)
  expect(stdout).toContain('"[pageerror] illegal access"')
  expect(fs.readFileSync(path.join(dir, 'counted.jsonl'), 'utf8')).toBe('"origin.spec.ts › without an origin"\n')
}, 90_000)
