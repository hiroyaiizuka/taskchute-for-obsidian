import { RunLedger, type LedgerTrouble, type RunLedgerDeps } from '@/features/ai-task/ledger/RunLedger'
import type { LogFile } from '@/features/ai-task/ledger/reconcileRunLedger'
import { parseLedger, type LedgerRun, type RunState } from '@/features/ai-task/ledger/runLedgerFormat'

export const START = Date.parse('2026-12-18T01:00:00.000Z')
export const at = (ms: number): string => new Date(START + ms).toISOString()

/** A ledger file in memory; `history` has every text ever written to it. */
export class MemoryDisk {
  text: string | null = null
  readonly history: string[] = []
  full = false
  unreadable = false

  put(runs: unknown[], updatedAt = at(-60_000)): void {
    this.text = JSON.stringify({ schemaVersion: 1, updatedAt, runs })
  }

  get runs(): LedgerRun[] {
    return (JSON.parse(this.text ?? '{"runs":[]}') as { runs: LedgerRun[] }).runs
  }

  get updatedAt(): string {
    return (JSON.parse(this.text ?? '{}') as { updatedAt: string }).updatedAt
  }

  /** Every value the file gave one run, in order, without repeats. */
  historyOf(runId: string): string[] {
    const seen = this.history.flatMap((text) =>
      (JSON.parse(text) as { runs: LedgerRun[] }).runs
        .filter((run) => run.runId === runId)
        .map((run) => `${run.status}/${run.log}`),
    )
    return seen.filter((value, index) => value !== seen[index - 1])
  }
}

export interface Harness {
  ledger: RunLedger
  disk: MemoryDisk
  told: LedgerTrouble[]
  lock: { holder: string | null; touches: number; looks: number; stuck?: boolean }
  listVault(): void
}

/** Uses the timers in force: call jest.useFakeTimers() first. */
export function makeLedger(
  options: {
    disk?: MemoryDisk
    lock?: Harness['lock']
    name?: string
    logs?: LogFile[]
    listed?: boolean
    log?: RunLedgerDeps['log']
  } = {},
): Harness {
  const disk = options.disk ?? new MemoryDisk()
  const lock = options.lock ?? { holder: null, touches: 0, looks: 0 }
  const name = options.name ?? 'this window'
  const told: LedgerTrouble[] = []
  let listVault: () => void = () => undefined
  const listed = new Promise<void>((resolve) => {
    listVault = resolve
  })
  if (options.listed !== false) listVault()
  const ledger = new RunLedger({
    store: {
      read: () => {
        if (disk.unreadable) throw new Error('EACCES')
        return disk.text === null ? { kind: 'missing' } : parseLedger(disk.text)
      },
      write: (text) => {
        if (disk.full) throw new Error('ENOSPC')
        disk.text = text
        disk.history.push(text)
      },
    },
    lock: {
      acquire: () => (lock.holder ??= name) === name,
      look: () => {
        lock.looks += 1
      },
      isHeld: () => lock.holder === name,
      touch: () => {
        lock.touches += 1
      },
      release: () => {
        if (lock.stuck) throw new Error('EPERM')
        if (lock.holder === name) lock.holder = null
      },
    },
    timer: {
      setInterval: (callback, ms) => setInterval(callback, ms),
      clearInterval: (handle) => clearInterval(handle as NodeJS.Timeout),
      setTimeout: (callback, ms) => setTimeout(callback, ms),
      clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
    },
    whenVaultListed: () => listed,
    listLogFiles: () => options.logs ?? [],
    notify: (trouble) => told.push(trouble),
    log: options.log,
  })
  return { ledger, disk, told, lock, listVault }
}

export const run = (over: Partial<RunState> = {}): RunState => ({
  runId: 'run-1',
  taskId: 'task-1',
  mode: 'terminal',
  status: 'running',
  startedAt: START,
  ...over,
})

export const entry = (over: Partial<LedgerRun> = {}): LedgerRun => ({
  runId: 'run-1',
  taskId: 'task-1',
  mode: 'terminal',
  status: 'running',
  startedAt: at(-3_600_000),
  endedAt: null,
  log: null,
  ...over,
})

/** A log note named after its start in local time, as AiTaskLogWriter names it. */
export function logNote(startMs: number, fields: Record<string, string>): LogFile {
  const d = new Date(startMs)
  const two = (n: number): string => String(n).padStart(2, '0')
  const name =
    `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-` +
    `${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}-task.md`
  const lines = Object.entries(fields).map(([key, value]) => `${key}: ${value}`)
  return { name, read: async () => `---\n${lines.join('\n')}\n---\n\nbody` }
}
