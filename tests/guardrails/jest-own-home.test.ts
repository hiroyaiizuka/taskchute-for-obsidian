import childProcess from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { assertIsolatedHome } from '@tests/setup/isolated-home'

const itOnPosix = process.platform === 'win32' ? it.skip : it

afterEach(() => {
  jest.restoreAllMocks()
})

itOnPosix('an interactive login shell started from a test gets the temp HOME jest.config.js made', () => {
  const home = process.env.HOME ?? ''
  expect(path.dirname(home)).toBe(os.tmpdir())
  expect(path.basename(home)).toMatch(/^taskchute-jest-home-/)

  const shell = childProcess.spawnSync(process.env.SHELL || '/bin/sh', ['-i', '-l', '-c', 'echo $HOME'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 20_000,
  })

  expect(shell.error).toBeUndefined()
  expect(shell.stdout.trim().split('\n').pop()).toBe(home)
})

it('stops the run when HOME is the real home folder', () => {
  jest.spyOn(os, 'userInfo').mockReturnValue({ ...os.userInfo(), homedir: os.homedir() })

  expect(() => assertIsolatedHome()).toThrow('Jest is running with the real home folder')
})

it('lets the run through when HOME is not the real home folder', () => {
  expect(() => assertIsolatedHome()).not.toThrow()
})
