import fs from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { reloadStartingWindow, reloadWindow, turnOnMobileLayout } from '@tests/e2e/helpers/reloadWindow'

// Obsidian empties a settings file and then writes it. A window reloaded in between
// leaves it empty, and the next one fails on "Unexpected end of JSON input" (LEV-864).

const E2E_ROOT = path.resolve(__dirname, '../e2e')
const RAW_RELOAD = /\.reload\(|\.emulateMobile\(|["'`]app:reload["'`]/g

const ALLOWED_RAW_RELOADS: Record<string, { reloads: number; why: string }> = {
  'helpers/reloadWindow.ts': {
    reloads: 3,
    why: 'the helper itself: it reloads once the saves have ended',
  },
  'specs/app/reload-while-saving.spec.ts': {
    reloads: 1,
    why: 'shows what a reload in the middle of a save does without the helper',
  },
  'specs/bots/reply-on-item-card.spec.ts': {
    reloads: 1,
    why: 'the store of the chats is read again, not the window',
  },
  'specs/upgrade/hand-over-terminals-on-update.spec.ts': {
    reloads: 1,
    why: 'the plugin asks for this reload, and the spec looks at when it does; waiting first would hide that',
  },
  'specs/upgrade/reload-after-update.spec.ts': {
    reloads: 2,
    why: 'one follows a wait of its own, which writes down what was still to be saved; the other is the reload the plugin asks for, which the spec looks at',
  },
}

function rawReloads(source: string): number {
  return source.replace(/^\s*(\/\/|\/?\*).*$/gm, '').match(RAW_RELOAD)?.length ?? 0
}

function collectTsFiles(root: string): string[] {
  return fs.readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(root, entry.name)
    if (entry.isDirectory()) return collectTsFiles(fullPath)
    return entry.isFile() && fullPath.endsWith('.ts') ? [fullPath] : []
  })
}

describe('E2E specs reload the window through reloadWindow', () => {
  test.each([
    ['await page.reload()', 1],
    ['await obsidian.page.reload({ timeout: 60_000 })', 1],
    ['await page.evaluate(() => window.location.reload())', 1],
    ['(window.app as unknown as { emulateMobile(on: boolean): void }).emulateMobile(true)', 1],
    ['window.app.commands.executeCommandById("app:reload")', 1],
    ['await reloadWindow(page)\nawait turnOnMobileLayout(page)', 0],
    ['  // app.emulateMobile(true) turns off local AI', 0],
  ])('%j counts as %i raw reload', (source, reloads) => {
    expect(rawReloads(source)).toBe(reloads)
  })

  test('only the named files reload it themselves', () => {
    const found = Object.fromEntries(
      collectTsFiles(E2E_ROOT)
        .map((file) => [path.relative(E2E_ROOT, file).split(path.sep).join('/'), rawReloads(fs.readFileSync(file, 'utf8'))] as const)
        .filter(([, reloads]) => reloads > 0),
    )

    expect(found).toEqual(Object.fromEntries(Object.entries(ALLOWED_RAW_RELOADS).map(([file, { reloads }]) => [file, reloads])))
  })
})

describe('reloadWindow', () => {
  const FILE = '.obsidian/core-plugins.json'
  const PLANNED_MS = 500

  let disk: Record<string, string>
  let writeMs: number
  let queue: Promise<unknown>
  /** What the next window finds, or undefined while the window has not been reloaded. */
  let found: string | undefined
  let page: Page

  /** Obsidian takes one file operation at a time. */
  function inTurn<T>(operation: () => Promise<T>): Promise<T> {
    const done = queue.then(operation)
    queue = done
    return done
  }

  async function save(): Promise<void> {
    await inTurn(async () => {
      disk[FILE] = ''
      await new Promise((resolve) => setTimeout(resolve, writeMs))
      disk[FILE] = '{"graph":true}'
    })
  }

  function debounced(save: () => Promise<void>) {
    let timer: NodeJS.Timeout | undefined
    const cancel = () => {
      clearTimeout(timer)
      timer = undefined
    }
    const run = () => {
      if (timer === undefined) return undefined
      cancel()
      return save()
    }
    return Object.assign(() => (timer ??= setTimeout(() => void run(), PLANNED_MS)), { run, cancel })
  }

  const vault = {
    configDir: '.obsidian',
    adapter: {
      exists: (file: string) => inTurn(() => Promise.resolve(file in disk)),
      read: (file: string) => inTurn(() => Promise.resolve(disk[file])),
    },
  }

  beforeEach(() => {
    jest.useFakeTimers()
    disk = { [FILE]: '{}' }
    writeMs = 40
    queue = Promise.resolve()
    found = undefined
    const reload = () => {
      found = disk[FILE]
    }
    const idle = () => ({ requestSaveConfig: debounced(() => Promise.resolve()) })
    Object.assign(window, {
      app: {
        vault: { ...vault, ...idle() },
        internalPlugins: { requestSaveConfig: debounced(save) },
        plugins: { ...idle(), enabledPlugins: new Set(['taskchute-plus']) },
        emulateMobile: reload,
      },
    })
    page = {
      evaluate: (run: (arg: unknown) => unknown, arg: unknown) => Promise.resolve(run(arg)),
      reload: () => Promise.resolve(reload()),
      waitForFunction: async (isSo: (arg: unknown) => boolean, arg: unknown) => {
        while (!isSo(arg)) await new Promise((resolve) => setTimeout(resolve, 10))
      },
    } as unknown as Page
  })

  afterEach(() => {
    jest.useRealTimers()
    Reflect.deleteProperty(window, 'app')
  })

  const planSave = () => (window.app as unknown as { internalPlugins: { requestSaveConfig(): void } }).internalPlugins.requestSaveConfig()

  test('without it, a reload in the middle of a save leaves the file empty', async () => {
    void save()
    await jest.advanceTimersByTimeAsync(1)

    await page.reload()

    expect(found).toBe('')
  })

  test.each([
    ['reloadWindow', reloadWindow],
    ['reloadStartingWindow', reloadStartingWindow],
    ['turnOnMobileLayout', turnOnMobileLayout],
  ])('%s waits for a save under way', async (_, reload) => {
    void save()
    await jest.advanceTimersByTimeAsync(1)

    const reloaded = reload(page)
    await jest.advanceTimersByTimeAsync(38)
    expect(found).toBeUndefined()
    await jest.advanceTimersByTimeAsync(1)
    await reloaded

    expect(found).toBe('{"graph":true}')
  })

  test('a save that is only planned is made before the reload', async () => {
    planSave()

    const reloaded = reloadWindow(page)
    await jest.advanceTimersByTimeAsync(writeMs)
    await reloaded

    expect(found).toBe('{"graph":true}')
  })

  test('the list of plugins is not saved before the plugin is in it', async () => {
    const { enabledPlugins } = window.app.plugins as unknown as { enabledPlugins: Set<string> }
    enabledPlugins.clear()
    planSave()

    const reloaded = reloadWindow(page)
    await jest.advanceTimersByTimeAsync(100)
    expect(disk[FILE]).toBe('{}')
    enabledPlugins.add('taskchute-plus')
    await jest.advanceTimersByTimeAsync(100)
    await reloaded

    expect(found).toBe('{"graph":true}')
  })

  test('in a window that is still starting, a save that is only planned is called off', async () => {
    planSave()

    await reloadStartingWindow(page)
    await jest.advanceTimersByTimeAsync(PLANNED_MS)

    expect(found).toBe('{}')
    expect(disk[FILE]).toBe('{}')
  })

  test('a save planned during a long wait is made before the reload too', async () => {
    writeMs = 1_500
    void save()
    await jest.advanceTimersByTimeAsync(1)
    const reloaded = reloadWindow(page)
    await jest.advanceTimersByTimeAsync(1_100)
    planSave()

    await jest.advanceTimersByTimeAsync(400)
    expect(found).toBeUndefined()
    await jest.advanceTimersByTimeAsync(1_500)
    await reloaded

    expect(found).toBe('{"graph":true}')
  })

  test('a window that has only its vault yet is reloaded', async () => {
    Object.assign(window, { app: { vault } })

    await reloadStartingWindow(page)

    expect(found).toBe('{}')
  })

  test('a save that does not end fails after 10 s, and the window is not reloaded', async () => {
    void inTurn(() => new Promise(() => undefined))
    let failure: unknown
    void reloadWindow(page).catch((error: unknown) => (failure = error))

    await jest.advanceTimersByTimeAsync(9_999)
    expect(failure).toBeUndefined()
    await jest.advanceTimersByTimeAsync(1)

    expect(String(failure)).toBe('Error: Obsidian has not finished saving its settings after 10000 ms, so the window was not reloaded.')
    expect(found).toBeUndefined()
  })
})
