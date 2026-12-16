// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- the E2E suite's window.app; not a module, so it cannot be imported
/// <reference path="../e2e/obsidian/globals.d.ts" />
import childProcess from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { launchObsidian } from '@tests/e2e/obsidian/launch'
import { test as e2eTest } from '@tests/e2e/fixtures'
import { test as recordingTest } from '@tests/e2e/recording/fixtures'

// An E2E Obsidian started with the real home folder recreates
// ~/.obsidian-cli.sock, and the Obsidian the user has open stops answering its
// CLI (LEV-544). Nothing here starts Obsidian: spawn is replaced, and the
// "real" home is a temp folder that os.userInfo() is made to report.

// `extend` hands the fixture definitions back, so a test can run them the way
// Playwright would.
jest.mock('@playwright/test', () => ({
  expect,
  chromium: {},
  test: { extend: (fixtures: unknown) => fixtures },
}))

const SPAWN_STOPPED = 'spawn stopped by the test'
const PLUGIN_FILES = ['main.js', 'manifest.json', 'styles.css']
const originalEnv = { ...process.env }

let root: string
let realHome: string
let ownHome: string
let spawn: jest.SpyInstance

beforeEach(() => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-own-home-')))
  realHome = path.join(root, 'RealHome')
  ownHome = path.join(root, 'own-home')
  const pluginDir = path.join(root, 'plugin')
  for (const dir of [realHome, ownHome, pluginDir]) fs.mkdirSync(dir)
  for (const file of PLUGIN_FILES) fs.writeFileSync(path.join(pluginDir, file), '')

  process.env.HOME = realHome
  process.env.USERPROFILE = realHome
  process.env.TASKCHUTE_E2E_PLUGIN_DIR = pluginDir
  process.env.TASKCHUTE_E2E_OBSIDIAN = path.join(root, 'obsidian')
  process.env.TASKCHUTE_E2E_APP_ASAR = ''
  jest.spyOn(os, 'userInfo').mockReturnValue({ ...os.userInfo(), homedir: realHome })
  // Where the launcher looks for the user's fonts on Linux; none here.
  jest.spyOn(os, 'homedir').mockReturnValue(realHome)
  spawn = jest.spyOn(childProcess, 'spawn').mockImplementation(() => {
    throw new Error(SPAWN_STOPPED)
  })
})

afterEach(() => {
  jest.restoreAllMocks()
  process.env = { ...originalEnv }
  fs.rmSync(root, { recursive: true, force: true })
})

/** A link to a folder. A junction needs no special rights on Windows; elsewhere the type is ignored. */
function linkFolder(target: string, link: string): void {
  fs.symlinkSync(target, link, 'junction')
}

function launch(home?: string): Promise<unknown> {
  return launchObsidian({
    workDir: path.join(root, 'run'),
    language: 'en',
    obsidianExecutable: path.join(root, 'obsidian'),
    ldLibraryPath: '',
    appAsar: '',
    home,
  })
}

function spawnedHomes(): Array<{ HOME?: string; USERPROFILE?: string }> {
  return spawn.mock.calls.map(([, , options]) => ({
    HOME: options.env.HOME,
    USERPROFILE: options.env.USERPROFILE,
  }))
}

type Use = (value: unknown) => Promise<void>
type Fixture = (args: object, use: Use, testInfo: object) => Promise<void>

/** Runs a suite's `home` and `obsidian` fixtures for a test that sets no options. */
async function runWithDefaults(suite: unknown): Promise<void> {
  const fixtures = suite as { home: Fixture; obsidian: Fixture; isolatedHome: [boolean, object] }
  const testInfo = { outputPath: (name: string) => path.join(root, 'output', name) }
  await fixtures.home(
    { isolatedHome: fixtures.isolatedHome[0] },
    (home) => fixtures.obsidian({ language: 'en', home }, async () => {}, testInfo),
    testInfo,
  )
}

describe('the home folder an E2E Obsidian starts with', () => {
  test.each([
    ['E2E', e2eTest],
    ['recording', recordingTest],
  ])('is an empty one of its own for an %s test that asks for nothing', async (_suite, suite) => {
    const fresh = path.join(root, 'output', 'home')
    fs.mkdirSync(fresh, { recursive: true })
    fs.writeFileSync(path.join(fresh, 'left-by-an-earlier-run'), '')
    await expect(runWithDefaults(suite)).rejects.toThrow(SPAWN_STOPPED)
    expect(spawnedHomes()).toEqual([{ HOME: fresh, USERPROFILE: fresh }])
    expect(fs.readdirSync(fresh)).toEqual([])
  })

  test('is the one the launcher was given', async () => {
    await expect(launch(ownHome)).rejects.toThrow(SPAWN_STOPPED)
    expect(spawnedHomes()).toEqual([{ HOME: ownHome, USERPROFILE: ownHome }])
  })
})

describe('starting an E2E Obsidian is refused', () => {
  test.each([
    ['as it is', () => realHome],
    ['with a trailing slash', () => `${realHome}${path.sep}`],
    [
      'through a symbolic link',
      () => {
        const link = path.join(root, 'link')
        linkFolder(realHome, link)
        return link
      },
    ],
    [
      'as the parent of a linked folder',
      () => {
        const inner = path.join(ownHome, 'inner')
        fs.mkdirSync(path.join(realHome, 'sub'))
        linkFolder(path.join(realHome, 'sub'), inner)
        // Windows drops `inner/..` before it looks at the link, so this names ownHome there.
        return process.platform === 'win32' ? realHome : `${inner}/..`
      },
    ],
  ])('with the real home folder %s', async (_how, home) => {
    await expect(launch(home())).rejects.toThrow('with the real home folder')
    expect(spawn).not.toHaveBeenCalled()
  })

  test('with the real home folder while $HOME points elsewhere', async () => {
    process.env.HOME = ownHome
    process.env.USERPROFILE = ownHome
    jest.mocked(os.homedir).mockReturnValue(ownHome)
    await expect(launch(realHome)).rejects.toThrow('with the real home folder')
    expect(spawn).not.toHaveBeenCalled()
  })

  test('with the real home folder when the OS account names it through a link', async () => {
    const link = path.join(root, 'link')
    linkFolder(realHome, link)
    jest.mocked(os.userInfo).mockReturnValue({ ...os.userInfo(), homedir: link })
    await expect(launch(realHome)).rejects.toThrow('with the real home folder')
    expect(spawn).not.toHaveBeenCalled()
  })

  test('when the link it was given changes to the real home folder during the launch', async () => {
    const link = path.join(root, 'link')
    linkFolder(ownHome, link)
    const launching = launch(link)
    fs.unlinkSync(link)
    linkFolder(realHome, link)
    await expect(launching).rejects.toThrow('with the real home folder')
    expect(spawn).not.toHaveBeenCalled()
  })

  test('when the folder itself is replaced with a link to the real home folder during the launch', async () => {
    const launching = launch(ownHome)
    fs.rmdirSync(ownHome)
    linkFolder(realHome, ownHome)
    await expect(launching).rejects.toThrow('with the real home folder')
    expect(spawn).not.toHaveBeenCalled()
  })

  test.each([undefined, ''])('without a home folder (%p)', async (home) => {
    await expect(launch(home)).rejects.toThrow('without a home folder of its own')
    expect(spawn).not.toHaveBeenCalled()
  })

  test('with a home folder that does not exist', async () => {
    await expect(launch(path.join(root, 'missing'))).rejects.toThrow('ENOENT')
    expect(spawn).not.toHaveBeenCalled()
  })

  test('on the second try too', async () => {
    const link = path.join(root, 'link')
    linkFolder(ownHome, link)
    spawn.mockImplementationOnce(() => {
      fs.unlinkSync(link)
      linkFolder(realHome, link)
      throw new Error('Target page, context or browser has been closed')
    })
    await expect(launch(link)).rejects.toThrow('with the real home folder')
    expect(spawnedHomes()).toEqual([{ HOME: ownHome, USERPROFILE: ownHome }])
  })
})
