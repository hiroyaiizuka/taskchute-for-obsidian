import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { SettingsVault } from '@tests/e2e/helpers/reloadWindow'
import { testWithBinaries } from '@tests/support/platform'

// What Playwright tells of an error, such as where it came from, is only known with a real browser.
// Chrome stands in for Obsidian under the real fixture and launcher. No Obsidian starts.

const REPO_ROOT = path.resolve(__dirname, '../..')
const CHROME = process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome'
const withChrome = testWithBinaries([CHROME])
// The first start of Chrome on a new machine can take most of the 30 s a Playwright test has.
const WARM_UP_LIMIT_MS = 60_000

// The vault the launcher needs to reload the window, as code. tsc fails here when it comes to need more of it.
const inCode = (members: Record<string, string>) => `{ ${Object.entries(members).map(([name, code]) => `${name}: ${code}`).join(', ')} }`
const ADAPTER: Record<'basePath' | keyof SettingsVault['adapter'], string> = {
  basePath: 'decodeURIComponent(location.hash.slice(1))',
  exists: 'async () => false',
  read: 'async () => ""',
}
const VAULT: Record<keyof SettingsVault, string> = { configDir: '".obsidian"', adapter: inCode(ADAPTER) }

const PAGE = `<script>
window.app = {
  vault: ${inCode(VAULT)},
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

// Set off from the message around it: Jest takes a line that starts with "at" for its own stack.
const quoted = (output: string | null) => (output?.trim() || '(nothing)').replace(/^/gm, '  | ')

/** Whether the Chrome with this config folder has opened the page. */
function hasPage(config: string): Promise<boolean> {
  const portFile = path.join(config, 'DevToolsActivePort')
  const port = fs.existsSync(portFile) ? parseInt(fs.readFileSync(portFile, 'utf8'), 10) : NaN
  if (!port) return Promise.resolve(false)
  return new Promise((resolve) => {
    const request = http.get({ host: '127.0.0.1', port, path: '/json/list', timeout: 1_000 }, (response) => {
      let body = ''
      response.on('data', (chunk) => (body += String(chunk)))
      response.on('end', () => resolve(body.includes('/page.html')))
      response.on('error', () => resolve(false))
    })
    request.on('timeout', () => request.destroy())
    request.on('error', () => resolve(false))
  })
}

/** Starts Chrome once as the launcher does, with a profile of its own, and closes it. */
async function warmUpChrome(chrome: string): Promise<void> {
  const home = path.join(dir, 'warm-up')
  const config = path.join(home, 'config')
  const outputFile = path.join(home, 'output.txt')
  fs.mkdirSync(config, { recursive: true })
  const output = fs.openSync(outputFile, 'w')
  const start = Date.now()
  const child = spawn(
    path.join(dir, 'obsidian'),
    ['--no-sandbox', `--user-data-dir=${config}`, '--remote-debugging-port=0'],
    { detached: true, stdio: ['ignore', output, output], env: { ...process.env, HOME: home, CHROME: chrome } },
  )
  fs.closeSync(output)
  let ended: string | undefined
  const end = new Promise<void>((resolve) => {
    child.once('error', (error) => {
      ended = error.message
      resolve()
    })
    child.once('exit', (code, signal) => {
      ended = `it ended with ${signal ?? `exit code ${code}`}`
      resolve()
    })
  })
  let ready = false
  while (!ready && !ended && Date.now() - start < WARM_UP_LIMIT_MS) {
    ready = await hasPage(config)
    if (!ready) await new Promise((resolve) => setTimeout(resolve, 100))
  }
  const seconds = ((Date.now() - start) / 1_000).toFixed(1)
  const problem = ended ?? `no page within ${WARM_UP_LIMIT_MS / 1_000} s`
  try {
    if (child.pid) process.kill(-child.pid, 'SIGKILL')
  } catch {
    // All of it has ended already.
  }
  await end
  if (!ready) {
    throw new Error(`Chrome warm-up failed after ${seconds} s, before Playwright: ${problem}\n${quoted(fs.readFileSync(outputFile, 'utf8'))}`)
  }
  // Not the console, which tests/setup/console-silence.ts keeps quiet.
  process.stdout.write(`Chrome warm-up: ${seconds} s\n`)
}

withChrome.test('an "illegal access" the plugin throws or rejects with fails the E2E test; one thrown from nowhere is counted', async () => {
  await warmUpChrome(withChrome.paths[CHROME])
  const { stdout, stderr, status, signal, error } = spawnSync(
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
  try {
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
  } catch (failure) {
    // The error is there when the time above ran out: ETIMEDOUT.
    const ending = `${signal ?? `exit code ${status}`}${error ? ` (${error.message})` : ''}`
    throw new Error(`Playwright ended with ${ending}\nstdout:\n${quoted(stdout)}\nstderr:\n${quoted(stderr)}`, { cause: failure })
  }
  // 90 s as before, plus what the warm-up may take.
}, 90_000 + WARM_UP_LIMIT_MS)
