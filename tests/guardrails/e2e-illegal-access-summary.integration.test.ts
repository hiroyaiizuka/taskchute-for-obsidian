import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// Runs the real Playwright runner over small specs that start no Obsidian: a count printed from
// the config's reporters would be lost with --reporter, and one kept in memory with two workers.

const REPO_ROOT = path.resolve(__dirname, '../..')
const SUMMARY = path.join(REPO_ROOT, 'tests/e2e/obsidian/illegalAccessSummary')
const HEADING = 'illegal access（設定の窓を閉じた直後、Linux）'

let dir: string

beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-illegal-access-summary-')))
  fs.symlinkSync(path.join(REPO_ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'junction')
  fs.writeFileSync(
    path.join(dir, 'playwright.config.ts'),
    'export default { testDir: ".", workers: 2, fullyParallel: true, globalSetup: "./setup.ts" }\n',
  )
  writeSetup('')
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

/** `after` runs once the count is set up. */
function writeSetup(after: string): void {
  fs.writeFileSync(
    path.join(dir, 'setup.ts'),
    `import fs from "node:fs"
import { summarizeIllegalAccessAtExit } from ${JSON.stringify(SUMMARY)}
export default () => {
  summarizeIllegalAccessAtExit()
  ${after}
}
`,
  )
}

/** A spec whose tests each note as many as given. */
function writeSpec(name: string, tests: Record<string, number>): void {
  const body = Object.entries(tests).map(
    ([title, times]) => `test(${JSON.stringify(title)}, () => {
  for (let i = 0; i < ${times}; i++) noteIllegalAccess(test.info().titlePath)
  expect(${JSON.stringify(title)}).not.toContain("fails")
})`,
  )
  fs.writeFileSync(
    path.join(dir, name),
    `import { expect, test } from "@playwright/test"
import { noteIllegalAccess } from ${JSON.stringify(SUMMARY)}
${body.join('\n')}
`,
  )
}

function runPlaywright(env: NodeJS.ProcessEnv = {}): { status: number | null; lines: string[] } {
  // Playwright refuses to run where it sees a Jest worker.
  const own = { JEST_WORKER_ID: undefined, GITHUB_STEP_SUMMARY: undefined }
  const { status, stdout } = spawnSync(
    process.execPath,
    [path.join(REPO_ROOT, 'node_modules/@playwright/test/cli.js'), 'test', '-c', dir, '--reporter=list'],
    { cwd: dir, encoding: 'utf8', timeout: 50_000, env: { ...process.env, ...own, ...env } },
  )
  return { status, lines: stdout.trimEnd().split('\n') }
}

describe('the count at the end of an E2E run', () => {
  test('is the last thing printed, adds up over the workers and goes to the job summary', () => {
    writeSpec('a.spec.ts', { one: 4, none: 0, fails: 1 })
    writeSpec('b.spec.ts', { two: 200 })
    writeSpec('c.spec.ts', { three: 200 })
    const jobSummary = path.join(dir, 'job-summary.md')
    fs.writeFileSync(jobSummary, 'earlier\n')

    const { status, lines } = runPlaywright({ GITHUB_STEP_SUMMARY: jobSummary })

    expect(status).toBe(1)
    const start = lines.indexOf(`${HEADING}：405件`)
    const passed = lines.findIndex((line) => /\d+ passed/.test(line))
    expect(passed).toBeGreaterThan(-1)
    expect(passed).toBeLessThan(start)
    const named = ['- a.spec.ts › fails：1件', '- a.spec.ts › one：4件', '- b.spec.ts › two：200件', '- c.spec.ts › three：200件']
    expect(lines.slice(start + 1).sort()).toEqual(named)
    expect(fs.readFileSync(jobSummary, 'utf8')).toBe(`earlier\n${lines.slice(start).join('\n')}\n\n`)
  }, 60_000)

  test('is printed when there was none', () => {
    writeSpec('a.spec.ts', { one: 0 })
    const { status, lines } = runPlaywright()
    expect(status).toBe(0)
    expect(lines.at(-1)).toBe(`${HEADING}：0件`)
  }, 60_000)

  test('says so when it is not known, and the run still passes', () => {
    writeSetup('fs.rmSync(process.env.TASKCHUTE_E2E_ILLEGAL_ACCESS_LOG!)')
    writeSpec('a.spec.ts', { one: 0 })
    const { status, lines } = runPlaywright({ GITHUB_STEP_SUMMARY: path.join(dir, 'missing', 'job-summary.md') })
    expect(status).toBe(0)
    expect(lines.at(-1)).toContain(`${HEADING}：数えられませんでした（Error: ENOENT`)
  }, 60_000)
})
