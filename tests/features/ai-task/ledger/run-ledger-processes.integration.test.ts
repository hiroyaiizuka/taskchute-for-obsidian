/**
 * One writer per vault (LEV-563), with a real process for each Obsidian. The
 * rounds are counts chosen before the first run; every count below must be 0.
 */
import { execFileSync, fork, spawn, type ChildProcess } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { BEAT_MS } from '@/features/ai-task/ledger/RunLedger'
import { ledgerFiles } from '@/features/ai-task/ledger/runLedgerFile'
import { LOOKS_BEFORE_TAKING } from '@/features/ai-task/ledger/runLedgerLock'
import type { LedgerRun } from '@/features/ai-task/ledger/runLedgerFormat'
import { describePosix } from '@tests/support/platform'
import { sleep, waitUntil, withTimeout } from '@tests/features/ai-task/brokerTestUtils'
import type { Order, Reply } from './ledgerProcess'

const DAY = 24 * 60 * 60 * 1000
/** 30 s of the ledger in 100 ms. */
const SPEED = 300
const BEAT = BEAT_MS / SPEED
/** Raise it to look for a race: each of these takes about a second. */
const ABSENCE_ROUNDS = 6
const rounds = (count: number): number[] => Array.from({ length: count }, (_, i) => i)

describePosix('one writer among several processes (LEV-563)', () => {
  jest.setTimeout(180_000)
  let build: string
  let bundle: string
  let children: ChildProcess[] = []
  let roots: string[] = []

  beforeAll(() => {
    build = fs.mkdtempSync(path.join(os.tmpdir(), 'lev563-process-'))
    bundle = path.join(build, 'ledgerProcess.js')
    const obsidian = path.join(build, 'obsidian.js')
    fs.writeFileSync(obsidian, 'exports.Platform = { isDesktop: true }')
    const options = {
      entryPoints: [path.join(__dirname, 'ledgerProcess.ts')],
      outfile: bundle,
      alias: { obsidian },
      bundle: true,
      platform: 'node',
    }
    // Not in this process: esbuild does not run inside jsdom.
    execFileSync(process.execPath, ['-e', `require('esbuild').buildSync(${JSON.stringify(options)})`])
  })
  afterAll(() => fs.rmSync(build, { recursive: true, force: true }))

  afterEach(() => {
    for (const child of children) child.kill('SIGKILL')
    for (const root of roots) fs.rmSync(root, { recursive: true, force: true })
    children = []
    roots = []
  })

  class Obsidian {
    readonly child: ChildProcess

    constructor(vault: Vault, vaultPath = vault.root) {
      this.child = fork(bundle, [vault.root, vaultPath, String(SPEED)])
      children.push(this.child)
    }

    tell(order: Order): Promise<Reply> {
      const reply = new Promise<Reply>((resolve) => this.child.once('message', (message) => resolve(message as Reply)))
      this.child.send(order)
      return withTimeout(reply, 20_000, order.do)
    }

    async kill(): Promise<void> {
      const gone = new Promise((resolve) => this.child.once('exit', resolve))
      this.child.kill('SIGKILL')
      await gone
    }

    stop = () => this.child.kill('SIGSTOP')
    resume = () => this.child.kill('SIGCONT')
  }

  class Vault {
    readonly root = fs.mkdtempSync(path.join(os.tmpdir(), 'lev563-vault-'))
    readonly files = ledgerFiles(this.root, this.root)

    constructor() {
      roots.push(this.root)
      fs.mkdirSync(this.files.folder, { recursive: true })
    }

    open = (): Obsidian => new Obsidian(this)
    lockText = () => (fs.existsSync(this.files.lock) ? fs.readFileSync(this.files.lock, 'utf8') : '')
    claims = () => this.lockText().split('\n').filter(Boolean)
    says = () =>
      fs.existsSync(this.files.ledger)
        ? (JSON.parse(fs.readFileSync(this.files.ledger, 'utf8')) as { runs: LedgerRun[] }).runs
            .map((run) => `${run.runId} ${run.status}`)
        : []
  }

  /** Every round in a vault of its own, several at a time: they mostly wait. */
  const inParallel = async (count: number, round: (vault: Vault, index: number) => Promise<void>) => {
    const left = rounds(count)
    await Promise.all(rounds(6).map(async () => {
      for (let index = left.shift(); index !== undefined; index = left.shift()) await round(new Vault(), index)
    }))
  }
  const deadPid = () => {
    const out = execFileSync(process.execPath, ['-p', 'process.pid'], { encoding: 'utf8' })
    return Number(out)
  }

  test('of 4 that claim the lock of a dead one together, one gets it (200 rounds)', async () => {
    const vault = new Vault()
    const pid = deadPid()
    const all = rounds(4).map(() => vault.open())
    const winners: number[] = []
    let contested = 0
    for (const round of rounds(200)) {
      // In every other round there is no lock at all, as after a clean close.
      fs.writeFileSync(vault.files.lock, round % 2 ? '' : `\n${JSON.stringify({ token: 'dead', after: '', pid })}`)
      await Promise.all(all.map((one) => one.tell({ do: 'lock' })))
      const time = Date.now() + 8
      const replies = await Promise.all(all.map((one) => one.tell({ do: 'acquireAt', time })))
      winners.push(replies.filter((reply) => reply.held).length)
      const size = vault.claims().length
      if (size > (round % 2 ? 1 : 2)) contested += 1
      await Promise.all(all.map((one) => one.tell({ do: 'acquire' })))
      expect(vault.claims()).toHaveLength(size)
      await Promise.all(all.map((one) => one.tell({ do: 'release' })))
      expect(fs.existsSync(vault.files.lock)).toBe(false)
    }
    expect(winners.filter((count) => count !== 1)).toEqual([])
    expect(contested).toBeGreaterThan(20)
  })

  test.each([
    ['stands still for a while', async (holder: Obsidian) => {
      holder.stop()
      return async () => holder.resume()
    }],
    ['has its clock put 8 days ahead', async (holder: Obsidian, waiting: Obsidian) => {
      await holder.tell({ do: 'clock', offset: 8 * DAY })
      return async () => void (await waiting.tell({ do: 'clock', offset: 8 * DAY }))
    }],
    ['has its clock put 8 days back', async (holder: Obsidian, waiting: Obsidian) => {
      await waiting.tell({ do: 'clock', offset: -8 * DAY })
      return async () => void (await holder.tell({ do: 'clock', offset: -8 * DAY }))
    }],
  ])('a living holder that %s keeps the lock (60 rounds)', async (_name, upset) => {
    let taken = 0
    const vault = new Vault()
    const [holder, waiting] = [vault.open(), vault.open()]
    for (const round of rounds(60)) {
      fs.rmSync(vault.files.lock, { force: true })
      for (const one of [holder, waiting]) await one.tell({ do: 'clock', offset: 0 })
      await holder.tell({ do: 'lock' })
      await waiting.tell({ do: 'lock' })
      expect((await holder.tell({ do: 'acquire' })).held).toBe(true)
      const settle = await upset(holder, waiting)
      const looks = 1 + (round % LOOKS_BEFORE_TAKING)
      for (let i = 0; i < looks; i += 1) {
        await waiting.tell({ do: 'look' })
        if ((await waiting.tell({ do: 'acquire' })).held) taken += 1
      }
      await settle()
      for (let i = 0; i < 12; i += 1) {
        // Touches within one millisecond look like none; the real ones are 30 s apart.
        await sleep(2)
        await holder.tell({ do: 'touch' })
        await waiting.tell({ do: 'look' })
        if ((await waiting.tell({ do: 'acquire' })).held) taken += 1
      }
      expect((await holder.tell({ do: 'state' })).held).toBe(true)
    }
    expect(taken).toBe(0)
  })

  test('a holder that stood still until its lock was taken never writes again (60 rounds)', async () => {
    let writesAfter = 0
    await inParallel(60, async (vault) => {
      const [holder, next] = [vault.open(), vault.open()]
      await holder.tell({ do: 'open' })
      await holder.tell({ do: 'start', runId: 'first' })
      const { writes } = await holder.tell({ do: 'state' })
      holder.stop()
      await next.tell({ do: 'open' })
      await next.tell({ do: 'start', runId: 'second' })
      await waitUntil(() => vault.says().includes('second running'), 'the lock is taken')
      holder.resume()
      await holder.tell({ do: 'end', runId: 'first' })
      await sleep(3 * BEAT)
      const after = await holder.tell({ do: 'state' })
      // The beat it was stopped in may have been written before it stood still.
      writesAfter += Math.max(0, after.writes - writes - 1)
      expect(after.held).toBe(false)
      expect(vault.says()).toEqual(['first running', 'second running'])
      await Promise.all([holder.kill(), next.kill()])
    })
    expect(writesAfter).toBe(0)
  })

  test('opened again while the one before was still closing, it writes soon after (20 rounds)', async () => {
    await inParallel(20, async (vault, round) => {
      const [before, next] = [vault.open(), vault.open()]
      await before.tell({ do: 'open' })
      await before.tell({ do: 'start', runId: 'old' })
      await next.tell({ do: 'open', mine: 'old' })
      await next.tell({ do: 'start', runId: 'meanwhile' })
      await sleep((round % 4) * BEAT)
      expect(vault.says()).toEqual(['old running'])
      await before.kill()
      const gone = Date.now()
      await waitUntil(() => vault.says().includes('meanwhile running'), 'the next one writes')
      expect(vault.says()).toEqual(['old interrupted', 'meanwhile running'])
      // One beat, and what a busy machine adds to a poll and a timer.
      expect(Date.now() - gone).toBeLessThan(BEAT + 1_000)
      await next.kill()
    })
  })

  /** How the Obsidian that runs the AI goes away, and who runs it after that. */
  const ABSENCES: [string, (owner: Obsidian, again: Obsidian, other: Obsidian) => Promise<Obsidian>][] = [
    ['is loaded again', async (owner, again) => {
      await owner.tell({ do: 'close' })
      await sleep(4_000 / SPEED)
      return again
    }],
    ['is opened again 40 s after it was closed', async (owner, again) => {
      await owner.tell({ do: 'close' })
      await sleep(40_000 / SPEED)
      return again
    }],
    ['is opened again after a crash', async (owner, again) => {
      await owner.kill()
      await sleep(40_000 / SPEED)
      return again
    }],
    ['stands still until its lock is taken', async (owner, _again, other) => {
      owner.stop()
      while (!(await other.tell({ do: 'state' })).held) await sleep(BEAT / 4)
      owner.resume()
      return owner
    }],
  ]
  test.each(
    ABSENCES.flatMap(([name, leave]) =>
      ['the same path', 'a link'].flatMap((by) =>
        ['before', 'just now'].map((since) => [name, by, since, leave] as const))),
  )('an AI goes on while its Obsidian %s, next to one that has the vault open by %s since %s', async (_name, by, since, leave) => {
    let ended = 0
    let takenOver = 0
    let wrongInTheEnd = 0
    await inParallel(ABSENCE_ROUNDS, async (vault, round) => {
      const link = `${vault.root}-link`
      roots.push(link)
      fs.symlinkSync(vault.root, link)
      const [owner, again] = [vault.open(), vault.open()]
      const other = new Obsidian(vault, by === 'a link' ? link : vault.root)
      for (const one of [owner, again, other]) await one.tell({ do: 'state' })
      await owner.tell({ do: 'open' })
      await owner.tell({ do: 'start', runId: 'ai' })
      await other.tell({ do: 'open' })
      // The other one looks at the lock at another moment of the absence every round.
      await sleep((since === 'before' ? 3 * BEAT : 0) + (round / ABSENCE_ROUNDS) * BEAT)
      const now = await leave(owner, again, other)
      if (now === again) await again.tell({ do: 'open', mine: 'ai', back: true })
      await sleep(3 * BEAT)
      if (!vault.says().includes('ai running')) ended += 1
      if ((await other.tell({ do: 'state' })).held) takenOver += 1
      const ends = round % 2 === 1
      if (ends) await now.tell({ do: 'end', runId: 'ai' })
      await other.tell({ do: 'close' })
      const deadline = Date.now() + 3 * BEAT + 2_000
      while (!(await now.tell({ do: 'state' })).held && Date.now() < deadline) await sleep(BEAT / 4)
      if (vault.says().join() !== (ends ? 'ai succeeded' : 'ai running')) wrongInTheEnd += 1
      await Promise.all([owner.child.exitCode === null && !owner.child.killed ? owner.kill() : undefined, again.kill(), other.kill()])
    })
    expect({ ended, wrongInTheEnd }).toEqual({ ended: 0, wrongInTheEnd: 0 })
    if (_name !== 'is loaded again') expect(takenOver).toBeGreaterThan(0)
  })

  test('a lock whose process id now belongs to another program is taken after the looks', async () => {
    const vault = new Vault()
    const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 600000)'])
    children.push(other)
    fs.writeFileSync(vault.files.lock, `\n${JSON.stringify({ token: 'gone', after: '', pid: other.pid })}`)
    const next = vault.open()
    await next.tell({ do: 'open' })
    const opened = Date.now()
    await next.tell({ do: 'start', runId: 'run' })
    await waitUntil(() => fs.existsSync(vault.files.ledger), 'the lock is taken')
    expect(Date.now() - opened).toBeGreaterThan((LOOKS_BEFORE_TAKING - 1) * BEAT)
    expect(Date.now() - opened).toBeLessThan((LOOKS_BEFORE_TAKING + 2) * BEAT + 1_000)
    expect(vault.says()).toEqual(['run running'])
  })

  test('loaded again in the same process, it takes the lock of its former self at once', async () => {
    const vault = new Vault()
    const window = vault.open()
    await window.tell({ do: 'lock' })
    await window.tell({ do: 'acquire' })
    await window.tell({ do: 'open' })
    expect((await window.tell({ do: 'state' })).held).toBe(true)
    expect(vault.claims()).toHaveLength(2)
  })

  test('a release that comes after the lock was taken leaves one writer (20 rounds)', async () => {
    await inParallel(20, async (vault) => {
      const reached = path.join(vault.root, 'reached')
      const go = path.join(vault.root, 'go')
      const [old, next, third] = [vault.open(), vault.open(), vault.open()]
      await old.tell({ do: 'open' })
      await old.tell({ do: 'pauseBeforeUnlink', reached, go })
      const closing = old.tell({ do: 'close' })
      await waitUntil(() => fs.existsSync(reached), 'the old one is about to remove the lock')
      for (const [one, runId] of [[next, 'next'], [third, 'third']] as const) {
        await one.tell({ do: 'open' })
        await one.tell({ do: 'start', runId })
      }
      await waitUntil(() => vault.says().length > 0, 'the lock is taken')
      fs.writeFileSync(go, '')
      const { writes } = await closing
      let both = 0
      for (let i = 0; i < 12; i += 1) {
        await sleep(BEAT / 4)
        const held = await Promise.all([next, third].map((one) => one.tell({ do: 'state' })))
        both += held.every((reply) => reply.held) ? 1 : 0
      }
      const last = await Promise.all([next, third].map((one) => one.tell({ do: 'state' })))
      expect(both).toBe(0)
      expect(last.filter((reply) => reply.held)).toHaveLength(1)
      expect((await old.tell({ do: 'state' })).writes).toBe(writes)
      await Promise.all([old, next, third].map((one) => one.kill()))
    })
  })

  test('each crash adds one short line to the lock, and the next clean close removes them all', async () => {
    const vault = new Vault()
    for (const round of rounds(20)) {
      const crashing = vault.open()
      await crashing.tell({ do: 'open' })
      await crashing.kill()
      expect(vault.claims()).toHaveLength(round + 1)
    }
    expect(Buffer.byteLength(vault.lockText())).toBeLessThan(20 * 120)
    const last = vault.open()
    await last.tell({ do: 'open' })
    await last.tell({ do: 'close' })
    expect(fs.existsSync(vault.files.lock)).toBe(false)
  })
})
