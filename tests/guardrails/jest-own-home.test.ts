import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { refuseRealHome } from '@tests/setup/real-home'

// Production code writes under os.homedir(), so a test that reached the real
// one would write into the home folder of whoever runs the suite (LEV-563).

const ASK_HOME = ['-p', 'require("node:os").homedir()']

describe('the home folder tests run with', () => {
  test('is a temporary one, for a test and for what it starts', () => {
    const temporary = fs.realpathSync.native(os.tmpdir())
    const home = os.homedir()
    expect(path.dirname(home)).toBe(temporary)
    expect(execFileSync(process.execPath, ASK_HOME, { encoding: 'utf8' }).trim()).toBe(home)
    expect(
      execFileSync(process.execPath, ASK_HOME, {
        encoding: 'utf8',
        env: { ...process.env },
      }).trim(),
    ).toBe(home)
  })
})

describe('a test file is refused', () => {
  let root: string
  let realHome: string

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'jest-own-home-'))
    realHome = path.join(root, 'real')
    fs.mkdirSync(realHome)
    jest.spyOn(os, 'userInfo').mockReturnValue({ ...os.userInfo(), homedir: realHome })
  })

  afterEach(() => {
    jest.restoreAllMocks()
    fs.rmSync(root, { recursive: true, force: true })
  })

  /** What Jest runs before each test file. */
  function startTestFile(home: string): void {
    jest.spyOn(os, 'homedir').mockReturnValue(home)
    jest.isolateModules(() => {
      const { setupFiles } = jest.requireActual<{ setupFiles: string[] }>('../../jest.config.js')
      for (const file of setupFiles) {
        jest.requireActual(file.replace('<rootDir>', path.resolve(__dirname, '../..')))
      }
    })
  }

  test('with the real home folder', () => {
    expect(() => startTestFile(realHome)).toThrow('against the real home folder')
  })

  test('with a link to the real home folder', () => {
    const link = path.join(root, 'link')
    fs.symlinkSync(realHome, link, 'junction')
    expect(() => startTestFile(link)).toThrow('against the real home folder')
  })

  test('when the account names its home folder through a link', () => {
    const link = path.join(root, 'link')
    fs.symlinkSync(realHome, link, 'junction')
    jest.mocked(os.userInfo).mockReturnValue({ ...os.userInfo(), homedir: link })
    expect(() => startTestFile(realHome)).toThrow('against the real home folder')
  })

  test('unless its home folder is another one', () => {
    const other = path.join(root, 'other')
    fs.mkdirSync(other)
    expect(() => startTestFile(other)).not.toThrow()
    expect(() => refuseRealHome(other)).not.toThrow()
  })
})
