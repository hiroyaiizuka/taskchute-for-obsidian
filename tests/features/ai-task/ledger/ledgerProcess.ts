/**
 * One Obsidian window's run ledger in a process of its own, driven over IPC by
 * run-ledger-processes.integration.test.ts. Real: the ledger, its file and its
 * lock. The ledger's time runs SPEED times as fast as the wall clock.
 */
import fs from 'fs'
import timers from 'timers'
import { RunLedger } from '@/features/ai-task/ledger/RunLedger'
import { createLedgerStore, ledgerFiles } from '@/features/ai-task/ledger/runLedgerFile'
import { createLedgerLock, type LedgerLock } from '@/features/ai-task/ledger/runLedgerLock'

export type Order =
  | { do: 'lock' }
  | { do: 'acquireAt'; time: number }
  | { do: 'acquire' | 'look' | 'touch' | 'release' }
  /** `mine`: a terminal this Obsidian had before; one that came back is attached as it opens. */
  | { do: 'open'; mine?: string; back?: boolean }
  | { do: 'close' | 'switchOff' | 'state' }
  | { do: 'start' | 'end'; runId: string }
  | { do: 'clock'; offset: number }
  | { do: 'pauseBeforeUnlink'; reached: string; go: string }

export interface Reply {
  held: boolean
  writes: number
  told: string[]
}

const [home, vaultPath, speed] = process.argv.slice(2)
const files = ledgerFiles(home, vaultPath)
const told: string[] = []
let writes = 0
let offset = 0
let lock: LedgerLock
let ledger: RunLedger | undefined

const WallDate = Date
class ShiftedDate extends WallDate {
  constructor(...args: [] | [number | string]) {
    if (args.length === 0) super(WallDate.now() + offset)
    else super(args[0])
  }

  static now(): number {
    return WallDate.now() + offset
  }
}
globalThis.Date = ShiftedDate as DateConstructor
;(globalThis as Record<string, unknown>).window = globalThis

const newLock = (): LedgerLock => createLedgerLock(files, `${process.pid}-${Math.random()}`)

const orders: { [K in Order['do']]: (order: Extract<Order, { do: K }>) => unknown } = {
  lock: () => {
    lock = newLock()
  },
  acquireAt: ({ time }) => {
    while (WallDate.now() < time) {
      // All processes leave this loop in the same millisecond.
    }
    return lock.acquire()
  },
  acquire: () => lock.acquire(),
  look: () => lock.look(),
  touch: () => lock.touch(),
  release: () => lock.release(),
  open: ({ mine, back }) => {
    lock = newLock()
    const store = createLedgerStore(files)
    const ms = (time: number): number => time / Number(speed)
    ledger = new RunLedger({
      store: {
        read: store.read,
        write: (text) => {
          store.write(text)
          writes += 1
        },
      },
      lock,
      timer: {
        setInterval: (callback, time) => timers.setInterval(callback, ms(time)),
        clearInterval: (handle) => timers.clearInterval(handle as NodeJS.Timeout),
        setTimeout: (callback, time) => timers.setTimeout(callback, ms(time)),
        clearTimeout: (handle) => timers.clearTimeout(handle as NodeJS.Timeout),
      },
      whenVaultListed: () => Promise.resolve(),
      listLogFiles: () => [],
      notify: (trouble) => told.push(trouble),
    })
    const before = mine === undefined ? [] : [{ runId: mine, mode: 'terminal', status: 'running', startedAt: Date.now() } as const]
    ledger.begin(before)
    if (back) ledger.observe(before[0])
    return new Promise((resolve) => setImmediate(resolve))
  },
  close: () => ledger?.close(),
  switchOff: () => ledger?.switchOff(),
  state: () => undefined,
  start: async ({ runId }) => {
    await ledger?.ready()
    ledger?.observe({ runId, mode: 'terminal', status: 'running', startedAt: Date.now() })
  },
  end: ({ runId }) => {
    ledger?.observe({ runId, mode: 'terminal', status: 'succeeded', startedAt: Date.now(), endedAt: Date.now() })
    ledger?.logged(runId, true)
  },
  clock: (order) => {
    offset = order.offset
  },
  pauseBeforeUnlink: ({ reached, go }) => {
    const unlink = fs.unlinkSync
    fs.unlinkSync = (path) => {
      fs.unlinkSync = unlink
      fs.writeFileSync(reached, '')
      while (!fs.existsSync(go)) {
        // Held between the look at the lock and its removal.
      }
      unlink(path)
    }
  },
}

process.on('message', (order: Order) => {
  void (async () => {
    await (orders[order.do] as (order: Order) => unknown)(order)
    process.send?.({ held: lock?.isHeld() ?? false, writes, told } satisfies Reply)
  })()
})
