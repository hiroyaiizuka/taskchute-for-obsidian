import { execFileSync, spawn, spawnSync } from 'child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { delimiter, join } from 'path'

import { requestCodexRedraw } from '@/features/ai-task/services/CodexTerminalReplay'
import { BrokerTerminalDispatcher } from '@/features/ai-task/services/dispatchers/BrokerTerminalDispatcher'
import type { AiRunExitOutcome } from '@/features/ai-task/services/dispatchers/Dispatcher'
import { TerminalDispatcher } from '@/features/ai-task/services/dispatchers/TerminalDispatcher'
import { NodeProcessGateway } from '@/features/ai-task/services/NodeProcessGateway'
import {
  getTerminalBrokerDescriptorPath,
  TerminalSessionBrokerClient,
} from '@/features/ai-task/services/TerminalSessionBroker'
import { stableTimeoutSource } from '@/utils/stableTimer'
import { describePosix, describeWithBinaries } from '@tests/support/platform'
import { deferred, isAlive, sleep, waitUntil, waitUntilAllGone, withTimeout } from './brokerTestUtils'

/**
 * LEV-575: a terminal opened with "+" or resumed from the history starts with
 * an estimated size, and the pane sends the measured one a few milliseconds
 * later. The PTY is not there yet at that moment: its wrapper still has to
 * write <transcript>.tty. The size used to be dropped (or undone by the
 * wrapper's own first stty), and the CLI never used the right and the bottom
 * of the pane.
 */

let cleanups: Array<() => unknown> = []
let sequence = 0

/** Undone after the test, passed or failed, newest first: the broker needs its fake ps to end. */
function cleanUp(undo: () => unknown): void {
  cleanups.push(undo)
}

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'taskchute-early-resize-'))
  cleanUp(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** A client whose broker, and every terminal in it, is gone after the test. */
function brokerClient(options: ConstructorParameters<typeof TerminalSessionBrokerClient>[0]) {
  const client = new TerminalSessionBrokerClient(options)
  cleanUp(() => client.shutdown())
  return client
}

/** A running process that stands for the shell that owns the terminal. */
function ownerProcess() {
  const child = spawn('/bin/sleep', ['60'], { stdio: 'ignore' })
  const gone = new Promise<void>((resolve) => child.once('exit', () => resolve()))
  const end = async (): Promise<void> => {
    child.kill('SIGKILL')
    await withTimeout(gone)
  }
  cleanUp(end)
  return { pid: child.pid, end }
}

function endedPid(): number {
  return spawnSync('/usr/bin/true').pid
}

function writeScript(dir: string, name: string, body: string): string {
  const path = join(dir, name)
  writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  return path
}

function readLines(path: string): string[] {
  return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean) : []
}

afterEach(async () => {
  const undone = cleanups.reverse()
  cleanups = []
  const errors: unknown[] = []
  for (const undo of undone) {
    try {
      await undo()
    } catch (error) {
      errors.push(error)
    }
  }
  if (errors.length > 0) throw errors[0]
}, 60_000)

describePosix('a size that arrives before the terminal is ready', () => {
  jest.setTimeout(60_000)

  /** A live session whose sidecar the test writes, and a stty that only notes the sizes it is given. */
  async function openSession(options: { sttySeconds?: number; psSeconds?: number; endsOnceSeen?: number } = {}) {
    const dir = tempDir()
    const sttyLog = join(dir, 'stty.log')
    const readLog = join(dir, 'reads.log')
    // Notes every time the broker looks for the sidecar.
    const hook = join(dir, 'count-reads.cjs')
    writeFileSync(
      hook,
      [
        "const fs = require('fs'); const read = fs.readFileSync",
        'fs.readFileSync = function (path) {',
        `  if (String(path).endsWith('.tty')) fs.appendFileSync(${JSON.stringify(readLog)}, 'read\\n')`,
        '  return read.apply(this, arguments)',
        '}',
        // The owner ends right after the broker saw it alive.
        'const kill = process.kill.bind(process)',
        'process.kill = (pid, signal) => {',
        '  const seen = kill(pid, signal)',
        `  if (pid === ${String(options.endsOnceSeen ?? -1)} && signal === 0) {`,
        "    kill(pid, 'SIGKILL')",
        '    try { for (;;) { kill(pid, 0); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5) } } catch {}',
        '  }',
        '  return seen',
        '}',
      ].join('\n'),
    )
    const stty = writeScript(
      dir,
      'stty',
      `echo "$6x$4" >> "${sttyLog}"\nsleep ${String(options.sttySeconds ?? 0)}`,
    )
    const slowPs = options.psSeconds
      ? writeScript(dir, 'ps', `sleep ${String(options.psSeconds)}\nexec /bin/ps "$@"`)
      : undefined
    const identity = `early-resize-${process.pid}-${Date.now()}-${(sequence += 1)}`
    const client = brokerClient({
      identity,
      getEnv: () => ({
        ...process.env,
        NODE_OPTIONS: `--require=${hook}`,
        TASKCHUTE_BROKER_STTY: stty,
        TASKCHUTE_BROKER_TEST_PS: slowPs,
      }),
    })
    const sessionId = `session-${identity}`
    const transcriptPath = join(dir, 'transcript.log')
    const attached = deferred<number | undefined>()
    const ready = deferred<void>()
    const exited = deferred<AiRunExitOutcome>()
    client.start(
      sessionId,
      {
        command: '/bin/sh',
        args: ['-c', 'printf "READY\\n"; while IFS= read -r line; do [ "$line" = exit ] && exit 0; done'],
        env: { ...process.env },
        stdinMode: 'pipe',
      },
      transcriptPath,
      undefined,
      {
        onAttached: attached.resolve,
        onData: (data) => {
          if (data.includes('READY')) ready.resolve()
        },
        onExit: exited.resolve,
      },
    )
    const guardPid = await withTimeout(attached.promise)
    await withTimeout(ready.promise)
    const descriptor = JSON.parse(readFileSync(getTerminalBrokerDescriptorPath(identity), 'utf8')) as { pid: number }
    return {
      client,
      guardPid,
      brokerPid: descriptor.pid,
      exited: exited.promise,
      resize: (cols: number, rows: number) => client.resize(sessionId, cols, rows),
      exit: () => client.write(sessionId, 'exit\n'),
      stop: () => client.stop(sessionId, false),
      writeSidecar: (text = '/dev/ttys001\n', ownerPid: number | undefined = process.pid) => {
        writeFileSync(`${transcriptPath}.tty.pid`, `${String(ownerPid)}\n`)
        writeFileSync(`${transcriptPath}.tty`, text)
      },
      writeSidecarOfAnOlderPlugin: () => writeFileSync(`${transcriptPath}.tty`, '/dev/ttys001\n'),
      applied: () => readLines(sttyLog),
      reads: () => readLines(readLog).length,
    }
  }

  async function appliedUpTo(session: { applied(): string[] }, last: string): Promise<string[]> {
    await waitUntil(() => session.applied().at(-1) === last, `stty was last given ${last}`)
    await sleep(300)
    return session.applied()
  }

  /** The broker did not take the sidecar that is there: it reads it again and again. */
  async function keepsLooking(session: { reads(): number }): Promise<void> {
    const before = session.reads()
    await waitUntil(() => session.reads() > before + 3, 'the broker waits for a living terminal')
  }

  test('is applied once the terminal is ready, and only the newest one is', async () => {
    const session = await openSession()
    session.resize(70, 25)
    session.resize(75, 30)
    await sleep(100)
    session.resize(82, 39)
    // The shell creates the file before tty writes to it.
    session.writeSidecar('')
    await sleep(100)
    expect(session.applied()).toEqual([])

    session.writeSidecar()

    expect(await appliedUpTo(session, '82x39')).toEqual(['82x39'])
  })

  // requestCodexRedraw makes the terminal one row shorter for up to a second
  // (#388), and then asks for the size the pane has by then.
  test.each([
    { name: 'ready while it is shorter', readyMs: 300, pane: [82, 39], expected: ['82x38', '82x39'] },
    { name: 'ready after the redraw', readyMs: 1_300, pane: [82, 39], expected: ['82x39'] },
    { name: 'the pane changes right after the reopen', readyMs: 300, pane: [90, 30], expected: ['82x38', '90x30'] },
  ])('a Codex redraw during the start ends at the real size ($name)', async ({ readyMs, pane, expected }) => {
    const session = await openSession()
    const redrawn = deferred<void>()
    let grid: [number, number] = [82, 39]
    const redraw = requestCodexRedraw(stableTimeoutSource, 82, 39, session.resize, () => grid, redrawn.resolve)
    cleanUp(() => redraw.finish())
    grid = [pane[0], pane[1]]
    await sleep(readyMs)
    session.writeSidecar()

    expect(await appliedUpTo(session, `${pane[0]}x${pane[1]}`)).toEqual(expected)
    redraw.finish()
    await withTimeout(redrawn.promise)
  })

  test('a size that arrives while stty runs is applied after it', async () => {
    const session = await openSession({ sttySeconds: 0.4 })
    session.resize(82, 38)
    session.writeSidecar()
    await waitUntil(() => session.applied().length === 1, 'the held back size reached stty')
    session.resize(90, 30)
    session.resize(82, 39)

    expect(await appliedUpTo(session, '82x39')).toEqual(['82x38', '82x39'])
  })

  test('the wait ends by itself, and the next size starts a new one', async () => {
    const session = await openSession()
    session.resize(82, 38)
    await waitUntil(() => session.reads() > 100, 'the broker is waiting for the terminal')
    let reads = -1
    while (reads !== session.reads()) {
      reads = session.reads()
      await sleep(500)
    }
    expect(reads).toBeLessThan(600)

    session.resize(82, 39)
    await sleep(100)
    session.writeSidecar()

    expect(await appliedUpTo(session, '82x39')).toEqual(['82x39'])
  })

  test.each(['exit', 'stop'] as const)('nothing keeps waiting after %s, and the broker can end', async (how) => {
    const session = await openSession()
    session.resize(82, 39)
    await waitUntil(() => session.reads() > 3, 'the broker is waiting for the terminal')

    session[how]()
    const outcome = await withTimeout(session.exited)
    const reads = session.reads()
    await sleep(300)

    expect(outcome.status).toBe(how === 'exit' ? 'succeeded' : 'stopped')
    expect(session.reads()).toBe(reads)
    expect(session.applied()).toEqual([])
    await session.client.shutdown()
    await waitUntilAllGone([session.brokerPid])
  })

  test('a terminal that is gone is not resized while its processes are being confirmed', async () => {
    // The tty name in the sidecar may belong to another terminal by then.
    const session = await openSession({ psSeconds: 2 })
    session.resize(82, 39)
    session.exit()
    await waitUntil(() => !isAlive(session.guardPid), 'the guard exited')
    await sleep(100)
    session.writeSidecar()
    session.resize(90, 30)

    await withTimeout(session.exited)
    expect(session.applied()).toEqual([])
  })

  // The system gives a freed tty name to the next terminal, also one outside
  // the plugin. The guard can need a while to notice that the terminal ended.
  test('a size that waited is not given to a terminal that ended meanwhile', async () => {
    const session = await openSession()
    session.resize(82, 39)
    await waitUntil(() => session.reads() > 3, 'the broker is waiting for the terminal')
    session.writeSidecar('/dev/ttys001\n', endedPid())
    await keepsLooking(session)

    expect(isAlive(session.guardPid)).toBe(true)
    expect(session.applied()).toEqual([])
  })

  test('a terminal that was resized before is left alone once it ended', async () => {
    const owner = ownerProcess()
    const session = await openSession()
    session.writeSidecar('/dev/ttys001\n', owner.pid)
    session.resize(82, 39)
    expect(await appliedUpTo(session, '82x39')).toEqual(['82x39'])

    await owner.end()
    session.resize(90, 30)
    await keepsLooking(session)

    expect(isAlive(session.guardPid)).toBe(true)
    expect(session.applied()).toEqual(['82x39'])
  })

  test('a terminal that ends between the last look and stty is left alone', async () => {
    const owner = ownerProcess()
    const session = await openSession({ endsOnceSeen: owner.pid })
    session.writeSidecar('/dev/ttys001\n', owner.pid)
    session.resize(82, 39)
    await waitUntil(() => !isAlive(owner.pid), 'the owner ended')
    session.resize(90, 30)
    await keepsLooking(session)

    expect(session.applied()).toEqual([])
  })

  test('a size waits past the sidecar that an earlier terminal left', async () => {
    const session = await openSession()
    session.writeSidecar('/dev/ttys002\n', endedPid())
    session.resize(82, 39)
    await keepsLooking(session)
    expect(session.applied()).toEqual([])

    session.writeSidecar()

    expect(await appliedUpTo(session, '82x39')).toEqual(['82x39'])
  })

  test('without an owner (an older plugin), a size is applied on arrival but not later', async () => {
    const session = await openSession()
    session.resize(82, 39)
    await waitUntil(() => session.reads() > 3, 'the broker is waiting for the terminal')
    session.writeSidecarOfAnOlderPlugin()
    await sleep(300)
    expect(session.applied()).toEqual([])

    session.resize(90, 30)

    expect(await appliedUpTo(session, '90x30')).toEqual(['90x30'])
  })

  test('a controlPipe session (Windows) gets every size at once and in order', async () => {
    const decoder = [
      "const s = new (require('net').Socket)({ fd: 3, readable: true, writable: false });",
      "let b = Buffer.alloc(0); console.log('READY');",
      "s.on('data', d => { b = Buffer.concat([b, d]);",
      '  while (b.length >= 5 && b.length >= 5 + b.readUInt32BE(1)) {',
      '    const p = b.subarray(5, 5 + b.readUInt32BE(1));',
      "    if (b[0] === 1) console.log('KEY:' + p.toString('utf8').trim());",
      "    if (b[0] === 2) console.log('SIZE:' + p.readUInt16BE(0) + 'x' + p.readUInt16BE(2));",
      '    b = b.subarray(5 + p.length); } });',
    ].join('\n')
    const client = brokerClient({ identity: `early-resize-win-${process.pid}-${Date.now()}` })
    const typed = deferred<void>()
    let output = ''
    client.start(
      'conpty',
      {
        command: process.execPath,
        args: ['-e', decoder],
        env: { ...process.env },
        stdinMode: 'pipe',
        controlPipe: true,
      },
      join(tempDir(), 'transcript.log'),
      undefined,
      {
        onData: (data) => {
          output += data
          if (output.includes('KEY:typed')) typed.resolve()
        },
        onExit: () => undefined,
      },
    )
    // The host does not run yet. The repeated size is not sent twice.
    for (const [cols, rows] of [[70, 25], [75, 30], [75, 30], [82, 39], [70, 25]]) {
      client.resize('conpty', cols, rows)
    }
    client.write('conpty', 'typed\n')
    await withTimeout(typed.promise)

    expect(output.match(/(?:SIZE|KEY):\S+/gu)).toEqual([
      'SIZE:70x25',
      'SIZE:75x30',
      'SIZE:82x39',
      'SIZE:70x25',
      'KEY:typed',
    ])
  })
})

describeWithBinaries(['/usr/bin/script', '/bin/stty'], 'a real terminal that is resized while it starts', () => {
  jest.setTimeout(60_000)

  const CLI = [
    "const say = () => process.stdout.write('SIZE:' + process.stdout.getWindowSize().join('x') + '\\r\\n');",
    "process.stdout.on('resize', say); say(); process.stdin.resume(); setInterval(() => {}, 1000)",
  ].join('\n')

  async function run(route: 'broker' | 'direct', when: 'at once' | 'ready', sttySeconds: number) {
    const gateway = new NodeProcessGateway()
    const client = brokerClient({
      identity: `early-resize-pty-${process.pid}-${Date.now()}-${(sequence += 1)}`,
    })
    const dispatcher =
      route === 'broker' ? new BrokerTerminalDispatcher(gateway, client) : new TerminalDispatcher(gateway)
    const dir = tempDir()
    // The wrapper finds its stty on PATH; the resizes under test use /bin/stty.
    writeScript(dir, 'stty', `sleep ${String(sttySeconds)}\nexec /bin/stty "$@"`)
    const transcriptPath = join(dir, 'transcript.log')
    const exited = deferred<void>()
    let output = ''
    const handle = dispatcher.start(
      {
        sessionId: `pty-${String(sequence)}`,
        binaryPath: process.execPath,
        binaryArgsPrefix: ['-e', CLI],
        envPatch: { PATH: `${dir}${delimiter}${process.env.PATH ?? ''}` },
        prompt: '',
        cols: 62,
        rows: 18,
        transcriptPath,
      },
      {
        onData: (data) => {
          output += data
        },
        onExit: () => exited.resolve(),
      },
    )
    const end = async (): Promise<void> => {
      handle.stop()
      await withTimeout(exited.promise)
    }
    cleanUp(end)
    const sidecar = (): string => readLines(`${transcriptPath}.tty`)[0] ?? ''
    if (when === 'ready') {
      const deadline = Date.now() + 10_000
      while (sidecar() === '' && Date.now() < deadline) await sleep(1)
    }
    for (const [cols, rows] of [[70, 25], [75, 30], [82, 39]]) handle.resize?.(cols, rows)
    await waitUntil(() => output.includes('SIZE:'), 'the CLI started')
    await sleep(sttySeconds * 1000 + 500)
    const size = execFileSync('/bin/stty', [process.platform === 'darwin' ? '-f' : '-F', sidecar(), 'size'], {
      encoding: 'utf8',
    }).trim()
    const ownerPid = Number(readLines(`${transcriptPath}.tty.pid`)[0])
    const ownerTty = execFileSync('/bin/ps', ['-o', 'tty=', '-p', String(ownerPid)], { encoding: 'utf8' }).trim()
    const tty = sidecar()
    await end()
    return {
      size,
      seen: output.match(/SIZE:\d+x\d+/gu) ?? [],
      tty,
      ownerTty: `/dev/${ownerTty}`,
      ownerOutlivedIt: isAlive(ownerPid),
    }
  }

  test('through the broker, the CLI ends at the pane size and never sees the sizes in between', async () => {
    const { size, seen } = await run('broker', 'at once', 0)

    expect(size).toBe('39 82')
    expect(seen.at(-1)).toBe('SIZE:82x39')
    expect(seen).not.toContain('SIZE:70x25')
    expect(seen).not.toContain('SIZE:75x30')
  })

  test.each([
    ['broker', 'at once'],
    ['broker', 'ready'],
    ['direct', 'at once'],
    ['direct', 'ready'],
  ] as const)('the first stty of the wrapper does not undo a resize (%s, %s)', async (route, when) => {
    const { size, seen } = await run(route, when, 0.4)

    expect(size).toBe('39 82')
    expect(seen.at(-1)).toBe('SIZE:82x39')
  })

  test.each(['broker', 'direct'] as const)('the owner of the tty lives as long as the terminal (%s)', async (route) => {
    const { tty, ownerTty, ownerOutlivedIt } = await run(route, 'ready', 0)

    expect(ownerTty).toBe(tty)
    expect(ownerOutlivedIt).toBe(false)
  })
})
