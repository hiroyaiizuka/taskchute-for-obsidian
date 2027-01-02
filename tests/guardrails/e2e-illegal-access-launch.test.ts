// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- the E2E suite's window.app; not a module, so it cannot be imported
/// <reference path="../e2e/obsidian/globals.d.ts" />
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium } from '@playwright/test'
import { test as e2eTest } from '@tests/e2e/fixtures'
import type { ObsidianSession } from '@tests/e2e/obsidian/launch'

// Runs the real fixture and launcher over a stand-in Obsidian, to see whether what the page
// reports fails the test or is only counted. No Obsidian and no browser starts.

jest.mock('@playwright/test', () => ({
  // Playwright's takes a message too; Jest's refuses one.
  expect: (value: unknown) => expect(value),
  chromium: { connectOverCDP: jest.fn() },
  test: { extend: (fixtures: unknown) => fixtures },
}))

const SETTINGS = '<div class="vertical-tab-content"><div class="setting-item"></div></div>'
const NOTE = '<div class="workspace"><div class="workspace-leaf"></div></div>'
const TITLE = ['settings/close.spec.ts', 'Close the settings', 'nothing is lost']
const NAME = TITLE.join(' › ')

const originalEnv = { ...process.env }
const originalPlatform = process.platform
let root: string
let log: string
let now: number
let pages: FakePage[]

/** A window of its own, holding `html`. */
class FakeWindow extends EventEmitter {
  constructor(private readonly html: string) {
    super()
  }

  waitForSelector(selector: string): Promise<void> {
    const shown = new DOMParser().parseFromString(this.html, 'text/html').querySelector(selector)
    if (shown) return Promise.resolve()
    return new Promise((_, reject) => this.once('close', () => reject(new Error('has been closed'))))
  }
}

/** The window with the vault. */
class FakePage extends EventEmitter {
  private readonly windows = new EventEmitter()

  context = () => this.windows
  evaluate = () => Promise.resolve(path.join(root, 'output', 'run', 'vault'))
  reload = () => Promise.resolve()
  waitForFunction = () => Promise.resolve()
  screenshot = () => Promise.resolve(Buffer.alloc(0))

  async open(html: string): Promise<FakeWindow> {
    const opened = new FakeWindow(html)
    this.windows.emit('page', opened)
    await Promise.resolve()
    await Promise.resolve()
    return opened
  }

  async openAndClose(html: string): Promise<void> {
    const opened = await this.open(html)
    opened.emit('close')
  }

  throws(message: string, stack = ''): void {
    const error = new Error(message)
    error.stack = stack
    this.emit('pageerror', error)
  }

  logs(type: string, text: string): void {
    this.emit('console', { type: () => type, text: () => text })
  }
}

function runOn(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform })
}

beforeEach(() => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-illegal-access-')))
  const pluginDir = path.join(root, 'plugin')
  fs.mkdirSync(pluginDir)
  for (const file of ['main.js', 'manifest.json', 'styles.css']) fs.writeFileSync(path.join(pluginDir, file), '')
  log = path.join(root, 'counted.jsonl')
  fs.writeFileSync(log, '')
  process.env.TASKCHUTE_E2E_PLUGIN_DIR = pluginDir
  process.env.TASKCHUTE_E2E_OBSIDIAN = path.join(root, 'obsidian')
  process.env.TASKCHUTE_E2E_APP_ASAR = ''
  process.env.TASKCHUTE_E2E_ILLEGAL_ACCESS_LOG = log
  process.env.PATH = ''

  now = 1_000
  jest.spyOn(performance, 'now').mockImplementation(() => now)
  jest.spyOn(childProcess, 'spawn').mockImplementation(() => new EventEmitter() as childProcess.ChildProcess)
  pages = []
  jest.mocked(chromium.connectOverCDP).mockImplementation(() => {
    const page = new FakePage()
    pages.push(page)
    return Promise.resolve({ contexts: () => [{ pages: () => [page] }], close: () => Promise.resolve() } as never)
  })
  runOn('linux')
})

afterEach(() => {
  runOn(originalPlatform)
  jest.restoreAllMocks()
  process.env = { ...originalEnv }
  fs.rmSync(root, { recursive: true, force: true })
})

type Use = (value: unknown) => Promise<void>
type Fixture = (args: object, use: Use, testInfo: object) => Promise<void>

/** One E2E test with `body`, run the way Playwright would. Rejects when the test fails. */
async function runE2eTest(body: (session: ObsidianSession, page: FakePage) => Promise<void>): Promise<void> {
  const fixtures = e2eTest as unknown as { home: Fixture; obsidian: Fixture }
  const testInfo = {
    titlePath: TITLE,
    outputPath: (name: string) => path.join(root, 'output', name),
    attach: () => Promise.resolve(),
  }
  await fixtures.home(
    { isolatedHome: true },
    (home) => fixtures.obsidian({ language: 'en', home }, (session) => body(session as ObsidianSession, pages[0]), testInfo),
    testInfo,
  )
}

/** The names of the tests something was counted for, one for each time. */
function counted(): string[] {
  const lines = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean)
  return lines.map((line) => JSON.parse(line) as string)
}

describe('"illegal access" right after the settings window closes on Linux', () => {
  test('does not fail the test and is counted each time', async () => {
    await runE2eTest(async (session, page) => {
      await page.openAndClose(SETTINGS)
      now += 20
      page.throws('illegal access')
      page.throws('illegal access')
      expect(session.errors).toEqual([])
    })
    expect(counted()).toEqual([NAME, NAME])
  })

  test('is counted on both sides of a restart', async () => {
    await runE2eTest(async (session, page) => {
      await page.openAndClose(SETTINGS)
      page.throws('illegal access')
      await session.reopen({ killed: true })
      await pages[1].openAndClose(SETTINGS)
      pages[1].throws('illegal access')
      expect(session.errors).toEqual([])
    })
    expect(counted()).toEqual([NAME, NAME])
  })

  test('leaves the test alone when it cannot be written down', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    process.env.TASKCHUTE_E2E_ILLEGAL_ACCESS_LOG = path.join(root, 'missing', 'counted.jsonl')
    await runE2eTest(async (_session, page) => {
      await page.openAndClose(SETTINGS)
      page.throws('illegal access')
    })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('ENOENT'))
  })
})

type Act = (page: FakePage, session: ObsidianSession) => Promise<void>

describe('"illegal access" fails the test and is not counted', () => {
  test.each<[string, string, Act]>([
    ['on macOS', '[pageerror] illegal access', async (page) => {
      runOn('darwin')
      await page.openAndClose(SETTINGS)
      page.throws('illegal access')
    }],
    ['on Windows', '[pageerror] illegal access', async (page) => {
      runOn('win32')
      await page.openAndClose(SETTINGS)
      page.throws('illegal access')
    }],
    ['through console.error', '[error] illegal access', async (page) => {
      await page.openAndClose(SETTINGS)
      page.logs('error', 'illegal access')
    }],
    ['with other words around it', '[pageerror] Uncaught illegal access', async (page) => {
      await page.openAndClose(SETTINGS)
      page.throws('Uncaught illegal access')
    }],
    ['with a stack', '[pageerror] illegal access', async (page) => {
      await page.openAndClose(SETTINGS)
      page.throws('illegal access', 'Error: illegal access\n    at plugin:taskchute-plus:1:1')
    }],
    ['101 ms after the window closed', '[pageerror] illegal access', async (page) => {
      await page.openAndClose(SETTINGS)
      now += 101
      page.throws('illegal access')
    }],
    ['while the settings window is open', '[pageerror] illegal access', async (page) => {
      await page.open(SETTINGS)
      page.throws('illegal access')
    }],
    ['with no window closed', '[pageerror] illegal access', (page) => {
      page.throws('illegal access')
      return Promise.resolve()
    }],
    ['after a note window closed', '[pageerror] illegal access', async (page) => {
      await page.openAndClose(NOTE)
      page.throws('illegal access')
    }],
    ['after a note window that shows the settings closed', '[pageerror] illegal access', async (page) => {
      await page.openAndClose(NOTE + SETTINGS)
      page.throws('illegal access')
    }],
    ['after a restart, for a window closed before it', '[pageerror] illegal access', async (page, session) => {
      await page.openAndClose(SETTINGS)
      await session.reopen({ killed: true })
      pages[1].throws('illegal access')
    }],
  ])('%s', async (_when, line, act) => {
    let seen: string[] = []
    const run = runE2eTest(async (session, page) => {
      await act(page, session)
      seen = session.errors
    })
    await expect(run).rejects.toThrow('illegal access')
    expect(seen).toEqual([line])
    expect(counted()).toEqual([])
  })

  test('another error next to a counted one still fails the test', async () => {
    const run = runE2eTest(async (_session, page) => {
      await page.openAndClose(SETTINGS)
      page.throws('illegal access')
      page.throws('boom')
    })
    await expect(run).rejects.toThrow('boom')
    expect(counted()).toEqual([NAME])
  })
})
