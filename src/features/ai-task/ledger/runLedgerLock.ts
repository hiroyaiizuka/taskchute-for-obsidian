/**
 * One writer for a vault's run ledger (LEV-563). Obsidian opens a vault twice
 * when it has two config folders or the vault has two paths, and a closing one
 * can still be there when the next one starts.
 *
 * The lock is a list of claims, one per line: who claims it (`token`, random
 * per window) and from whom (`after`). Lines are only ever appended, in one
 * write, and the first claim after a holder wins. So however many claim a dead
 * holder's lock at once, all of them read the same winner.
 *
 * A holder touches the file every time it is asked to (RunLedger, 30 s). One
 * whose process is gone is replaced at once. One whose process id is alive, but
 * maybe another program's by now, is replaced once the file did not change over
 * LOOKS_BEFORE_TAKING looks: counted, not timed, so neither a clock change nor
 * sleep makes a living holder look dead.
 */

import { isMissing, loadLedgerFs, type LedgerFiles } from './runLedgerFile'

declare const process: { pid: number; kill(pid: number, signal: 0): boolean }

export const LOOKS_BEFORE_TAKING = 6

interface Claim {
  token: string
  after: string
  pid: number
}

export interface LedgerLock {
  /** Whether this window holds the lock now. Throws when the file cannot be written. */
  acquire(): boolean
  /** Called at a steady pace while another one holds it. */
  look(): void
  isHeld(): boolean
  touch(): void
  release(): void
}

function isProcessGone(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return (error as { code?: unknown } | null)?.code === 'ESRCH'
  }
}

function holderOf(text: string): Claim | null {
  let holder: Claim | null = null
  for (const line of text.split('\n')) {
    try {
      const claim = JSON.parse(line) as Claim | null
      if (claim && typeof claim.token === 'string' && claim.after === (holder?.token ?? '')) {
        holder = claim
      }
    } catch {
      // Cut off by a crash, or the empty line before each claim.
    }
  }
  return holder
}

export function createLedgerLock(files: LedgerFiles, token: string): LedgerLock {
  const fs = loadLedgerFs()
  let seen: { mark: string; unchanged: number } | null = null

  const holder = (): Claim | null => {
    try {
      return holderOf(fs.readFileSync(files.lock, 'utf8'))
    } catch (error) {
      if (isMissing(error)) return null
      throw error
    }
  }
  const isHeld = (): boolean => {
    try {
      return holder()?.token === token
    } catch {
      return false
    }
  }

  return {
    isHeld,
    acquire: () => {
      const current = holder()
      if (current?.token === token) return true
      const free =
        current === null ||
        // This window before it reloaded: a process has one vault window.
        current.pid === process.pid ||
        isProcessGone(current.pid) ||
        (seen?.unchanged ?? 0) >= LOOKS_BEFORE_TAKING
      if (!free) return false
      const claim: Claim = { token, after: current?.token ?? '', pid: process.pid }
      fs.mkdirSync(files.folder, { recursive: true, mode: 0o700 })
      // The line break comes first: a crash may have cut off the line before.
      fs.appendFileSync(files.lock, `\n${JSON.stringify(claim)}`, { mode: 0o600 })
      seen = null
      return isHeld()
    },
    look: () => {
      try {
        const { mtimeMs, size, ino } = fs.statSync(files.lock)
        const mark = `${mtimeMs} ${size} ${ino}`
        seen = { mark, unchanged: seen?.mark === mark ? seen.unchanged + 1 : 0 }
      } catch {
        seen = null
      }
    },
    touch: () => {
      const now = new Date()
      fs.utimesSync(files.lock, now, now)
    },
    release: () => {
      if (isHeld()) fs.unlinkSync(files.lock)
    },
  }
}
