/**
 * Where the run ledger is and how it is written (LEV-563):
 * ~/.taskchute/runtime/<mark of the vault>.json. Outside the vault, so it is
 * never synced to another computer. Other programs find it by the same mark.
 */

import { Platform } from 'obsidian'
import { parseLedger, type LedgerReading } from './runLedgerFormat'

declare function require(moduleId: string): unknown

export interface LedgerFiles {
  readonly folder: string
  readonly ledger: string
  /** The ledger while it is being written; renamed over it in one step. */
  readonly draft: string
  /** Says which Obsidian writes the ledger (runLedgerLock). */
  readonly lock: string
}

export interface LedgerStore {
  /** Throws when the file is there but cannot be read. */
  read(): LedgerReading | { kind: 'missing' }
  write(text: string): void
}

export function loadLedgerFs(): typeof import('fs') {
  if (!Platform.isDesktop) throw new Error('The run ledger is desktop only')
  // eslint-disable-next-line import/no-nodejs-modules -- guarded by Platform.isDesktop above; the ledger is outside the vault
  return require('fs') as typeof import('fs')
}

export function isMissing(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'ENOENT'
}

export function ledgerFiles(home: string, vaultPath: string): LedgerFiles {
  if (!Platform.isDesktop) throw new Error('The run ledger is desktop only')
  const fs = loadLedgerFs()
  // eslint-disable-next-line import/no-nodejs-modules -- guarded by Platform.isDesktop above; joins the home folder's own path
  const path = require('path') as typeof import('path')
  // eslint-disable-next-line import/no-nodejs-modules -- guarded by Platform.isDesktop above; the mark must be the same in other programs
  const crypto = require('crypto') as typeof import('crypto')
  const mark = crypto
    .createHash('sha256')
    .update(fs.realpathSync.native(vaultPath).normalize('NFC'), 'utf8')
    .digest('hex')
    .slice(0, 24)
  const folder = path.join(home, '.taskchute', 'runtime')
  const ledger = path.join(folder, `${mark}.json`)
  return { folder, ledger, draft: `${ledger}.tmp`, lock: path.join(folder, `${mark}.lock`) }
}

export function createLedgerStore(files: LedgerFiles): LedgerStore {
  const fs = loadLedgerFs()
  return {
    read: () => {
      try {
        return parseLedger(fs.readFileSync(files.ledger, 'utf8'))
      } catch (error) {
        if (isMissing(error)) return { kind: 'missing' }
        throw error
      }
    },
    write: (text) => {
      fs.mkdirSync(files.folder, { recursive: true, mode: 0o700 })
      fs.writeFileSync(files.draft, text, { mode: 0o600 })
      // A draft left by a crash keeps the mode it had.
      fs.chmodSync(files.draft, 0o600)
      fs.renameSync(files.draft, files.ledger)
    },
  }
}
