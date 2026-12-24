/** What the run ledger asks of the computer it runs on (LEV-563). */
import fs from 'fs'
import os from 'os'
import path from 'path'
import timers from 'timers'
import { createRunLedger } from '@/features/ai-task/ledger/createRunLedger'
import { ledgerFiles } from '@/features/ai-task/ledger/runLedgerFile'
import { createLedgerLock } from '@/features/ai-task/ledger/runLedgerLock'

describe('the run ledger on this computer (LEV-563)', () => {
  let root: string

  beforeEach(() => {
    root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'lev563-files-')))
  })
  afterEach(() => {
    jest.restoreAllMocks()
    fs.rmSync(root, { recursive: true, force: true })
  })

  test.each(['NFC', 'NFD'])('other programs find the file by the same name (%s)', (form) => {
    // printf '%s' '/Users/me/ノート/がぎぐ Vault' | shasum -a 256 | cut -c1-24
    jest.spyOn(fs.realpathSync, 'native').mockReturnValue('/Users/me/ノート/がぎぐ Vault'.normalize(form))
    expect(ledgerFiles('/Users/me', '/any/path')).toEqual({
      folder: '/Users/me/.taskchute/runtime',
      ledger: '/Users/me/.taskchute/runtime/67817ffea6e4b67914c24f6a.json',
      draft: '/Users/me/.taskchute/runtime/67817ffea6e4b67914c24f6a.json.tmp',
      lock: '/Users/me/.taskchute/runtime/67817ffea6e4b67914c24f6a.lock',
    })
  })

  test('a link to the vault names the same file', () => {
    fs.mkdirSync(path.join(root, 'vault'))
    fs.symlinkSync(path.join(root, 'vault'), path.join(root, 'link'), 'junction')
    expect(ledgerFiles(root, path.join(root, 'link'))).toEqual(ledgerFiles(root, path.join(root, 'vault')))
  })

  test.each([['EPERM', false], ['ESRCH', true]])('a holder whose process answers %s: its lock is free: %s', (code, free) => {
    const files = ledgerFiles(root, root)
    fs.mkdirSync(files.folder, { recursive: true })
    fs.writeFileSync(files.lock, JSON.stringify({ token: 'holder', after: '', pid: 4_242 }))
    jest.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error(code), { code })
    })
    expect(createLedgerLock(files, 'mine').acquire()).toBe(free)
  })

  test('it keeps its time by Node, as the timers of a hidden window slow down', () => {
    const ofNode = jest.spyOn(timers, 'setInterval').mockReturnValue(1 as never)
    const ofWindow = jest.spyOn(window, 'setInterval')
    const ledger = createRunLedger({
      app: { workspace: { onLayoutReady: () => undefined } } as never,
      home: root,
      vaultPath: root,
      listLogFiles: () => [],
    })
    ledger?.begin([])
    expect(ofNode).toHaveBeenCalledWith(expect.any(Function), 30_000)
    expect(ofWindow).not.toHaveBeenCalled()
    ledger?.close()
  })
})
