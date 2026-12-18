import * as fs from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { terminalAttachmentStorage } from '@/features/ai-task/services/TerminalAttachmentFile'
import { isTrustedDescriptorFile } from '@/features/ai-task/services/TerminalSessionBroker'

const posix = process.platform === 'win32' ? test.skip : test

describe('the file of live terminals', () => {
  let dir: string
  let path: string

  beforeEach(() => {
    dir = fs.mkdtempSync(join(tmpdir(), 'taskchute-terminals-'))
    path = join(dir, 'taskchute-plus-ai-terminals-x.json')
  })

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  test('is read back as written, and goes when there is nothing to keep', () => {
    const file = terminalAttachmentStorage(fs, path, isTrustedDescriptorFile)
    expect(file.read()).toBeNull()

    file.write('{"version":1,"runs":[]}')
    expect(file.read()).toBe('{"version":1,"runs":[]}')

    file.write(null)
    expect(fs.existsSync(path)).toBe(false)
    expect(() => file.write(null)).not.toThrow()
  })

  posix('only its owner can read it', () => {
    terminalAttachmentStorage(fs, path, isTrustedDescriptorFile).write('{}')
    expect(fs.statSync(path).mode & 0o777).toBe(0o600)
  })

  posix('is not trusted when others can write it, or when it is a link', () => {
    const file = terminalAttachmentStorage(fs, path, isTrustedDescriptorFile)
    fs.writeFileSync(path, '{"planted":true}', { mode: 0o666 })
    fs.chmodSync(path, 0o666)
    expect(file.read()).toBeNull()

    fs.rmSync(path)
    const elsewhere = join(dir, 'elsewhere.json')
    fs.writeFileSync(elsewhere, '{"planted":true}', { mode: 0o600 })
    fs.symlinkSync(elsewhere, path)
    expect(file.read()).toBeNull()
  })
})
