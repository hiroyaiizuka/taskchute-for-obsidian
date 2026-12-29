import childProcess from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assertIsolatedHome } from '@tests/setup/isolated-home'
import { keepNeededEnvOnly } from '@tests/setup/needed-env-only'

const JEST_CONFIG = path.resolve(__dirname, '../../jest.config.js')
const GUARDED = ['ZDOTDIR', 'HISTFILE', 'XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME']
const itOnPosix = process.platform === 'win32' ? it.skip : it

// `-i -l -c 'echo $HOME'` is read the same way only by these; tcsh, csh, nu and
// the like take other flags or spell the variable differently.
const POSIX_STYLE_SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'fish'])

function posixShell(): string {
  const shell = process.env.SHELL
  return shell && POSIX_STYLE_SHELLS.has(path.basename(shell)) ? shell : '/bin/sh'
}

let scratch: string | undefined

afterEach(() => {
  jest.restoreAllMocks()
  for (const name of GUARDED) delete process.env[name]
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true })
  scratch = undefined
})

itOnPosix('an interactive login shell started from a test gets the temp HOME jest.config.js made', async () => {
  const home = process.env.HOME ?? ''
  expect(path.dirname(home)).toBe(os.tmpdir())
  expect(path.basename(home)).toMatch(/^taskchute-jest-home-/)
  expect(process.env.USERPROFILE).toBe(home)
  for (const name of GUARDED) expect(process.env[name]).toBeUndefined()

  const shell = await runLoginShell(posixShell(), 'echo $HOME', 20_000)

  expect(shell.error).toBeUndefined()
  expect(shell.timedOut).toBe(false)
  expect(shell.stdout.trim().split('\n').pop()).toBe(home)
}, 30_000)

/**
 * Runs the shell in its own session, away from the terminal, and SIGKILLs its
 * whole group on timeout: an interactive shell ignores SIGTERM, and one tied
 * to the terminal can stop to wait for it. spawnSync can do neither.
 */
function runLoginShell(
  shellPath: string,
  command: string,
  timeoutMs: number,
): Promise<{ stdout: string; error?: Error; timedOut: boolean }> {
  return new Promise((resolve) => {
    const child = childProcess.spawn(shellPath, ['-i', '-l', '-c', command], {
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    })
    let stdout = ''
    let timedOut = false
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr.resume()
    const timer = setTimeout(() => {
      timedOut = true
      try {
        if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
    }, timeoutMs)
    child.on('error', (error) => {
      clearTimeout(timer)
      resolve({ stdout, error, timedOut })
    })
    child.on('close', () => {
      clearTimeout(timer)
      resolve({ stdout, timedOut })
    })
  })
}

it('jest.config.js moves HOME into a temp folder it removes on exit, and runs the guard first', () => {
  scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'jest-own-home-')))
  const report = childProcess.execFileSync(
    process.execPath,
    [
      '-e',
      `const config = require(process.argv[1])
       const { HOME, USERPROFILE, ZDOTDIR, HISTFILE, XDG_DATA_HOME, XDG_CONFIG_HOME, XDG_STATE_HOME, XDG_CACHE_HOME } = process.env
       process.stdout.write(JSON.stringify({ HOME, USERPROFILE, ZDOTDIR, HISTFILE, XDG_DATA_HOME, XDG_CONFIG_HOME, XDG_STATE_HOME, XDG_CACHE_HOME, setupFiles: config.setupFiles }))`,
      JEST_CONFIG,
    ],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        TMPDIR: scratch,
        TEMP: scratch,
        TMP: scratch,
        ZDOTDIR: path.join(scratch, 'zdotdir'),
        HISTFILE: path.join(scratch, 'history'),
        XDG_DATA_HOME: path.join(scratch, 'data'),
        XDG_CONFIG_HOME: path.join(scratch, 'config'),
        XDG_STATE_HOME: path.join(scratch, 'state'),
        XDG_CACHE_HOME: path.join(scratch, 'cache'),
      },
    },
  )
  const seen = JSON.parse(report) as Record<string, unknown>

  expect(seen).toEqual({
    HOME: expect.stringMatching(/taskchute-jest-home-/),
    USERPROFILE: seen.HOME,
    setupFiles: ['<rootDir>/tests/setup/isolated-home.ts', '<rootDir>/tests/setup/needed-env-only.ts'],
  })
  expect(path.dirname(String(seen.HOME))).toBe(scratch)
  expect(fs.readdirSync(scratch)).toEqual([])
})

it('a test file sees only the variables a run needs, so a failure cannot print the others', () => {
  Object.assign(process.env, { SAMPLE_CREDENTIALS: 'sample', ProgramW6432: 'sample' })

  keepNeededEnvOnly()

  const names = Object.keys(process.env)
  expect(names).not.toContain('SAMPLE_CREDENTIALS')
  expect(names).toEqual(expect.arrayContaining(['HOME', 'ProgramW6432']))
})

it('stops the run when HOME is the real home folder, written another way', () => {
  jest.spyOn(os, 'userInfo').mockReturnValue({ ...os.userInfo(), homedir: `${os.homedir()}/` })

  expect(() => assertIsolatedHome()).toThrow('Jest is running with the real home folder')
})

it.each(GUARDED)('stops the run when %s is still set', (name) => {
  process.env[name] = path.join(os.homedir(), name)

  expect(() => assertIsolatedHome()).toThrow(`Jest is running with ${name} set`)
})

it('lets the run through when the OS cannot say which home is real', () => {
  jest.spyOn(os, 'userInfo').mockImplementation(() => {
    throw new Error('uv_os_get_passwd returned ENOENT')
  })

  expect(() => assertIsolatedHome()).not.toThrow()
})

it('lets the run through when HOME is not the real home folder', () => {
  expect(() => assertIsolatedHome()).not.toThrow()
})
