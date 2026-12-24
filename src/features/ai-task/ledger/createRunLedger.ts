/** The run ledger of the open vault, with everything it needs from Obsidian and Node (LEV-563). */

import { Notice, Platform, type App } from 'obsidian'
import { t } from '@/i18n'
import type { LogFile } from './reconcileRunLedger'
import { RunLedger, type LedgerTimer, type LedgerTrouble, type RunLedgerDeps } from './RunLedger'
import { createLedgerStore, ledgerFiles } from './runLedgerFile'
import { createLedgerLock } from './runLedgerLock'

declare function require(moduleId: string): unknown

export interface RunLedgerSource {
  app: App
  home: string | undefined
  vaultPath: string | undefined
  listLogFiles: () => LogFile[]
  log?: RunLedgerDeps['log']
}

function loadNodeTimer(): LedgerTimer {
  if (!Platform.isDesktop) throw new Error('The run ledger is desktop only')
  // eslint-disable-next-line import/no-nodejs-modules -- guarded by Platform.isDesktop above; a hidden window slows its own timers down
  return require('timers') as LedgerTimer
}

function messageOf(trouble: LedgerTrouble): string {
  switch (trouble) {
    case 'unwritable':
      return t(
        'taskChuteView.aiTask.notices.ledgerUnwritable',
        'The record of AI runs for other programs could not be written. AI tasks run as usual, and writing is tried again every 30 seconds.',
      )
    case 'held':
      return t(
        'taskChuteView.aiTask.notices.ledgerHeld',
        'Another Obsidian has this vault open and keeps the record of AI runs. Runs started here are not in it until that Obsidian is closed.',
      )
    case 'late':
      return t(
        'taskChuteView.aiTask.notices.ledgerLate',
        'The record of AI runs for other programs was not ready yet, so the AI was started first. The run is added as soon as it is ready.',
      )
  }
}

/** Undefined when there is nowhere to keep one; AI tasks run the same without it. */
export function createRunLedger(source: RunLedgerSource): RunLedger | undefined {
  const { app, home, vaultPath, listLogFiles, log } = source
  if (!home || !vaultPath) return undefined
  try {
    const files = ledgerFiles(home, vaultPath)
    return new RunLedger({
      store: createLedgerStore(files),
      lock: createLedgerLock(files, window.crypto.randomUUID()),
      timer: loadNodeTimer(),
      whenVaultListed: () => new Promise((resolve) => app.workspace.onLayoutReady(resolve)),
      listLogFiles,
      notify: (trouble) => new Notice(messageOf(trouble)),
      log,
    })
  } catch (error) {
    log?.('warn', '[RunLedger] Could not set up the run ledger', error)
    return undefined
  }
}
