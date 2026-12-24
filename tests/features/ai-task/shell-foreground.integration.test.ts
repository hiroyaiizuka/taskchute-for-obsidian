/** What `ps` tells of a real shell in the real PTY wrapper: whether closing its terminal would stop something. */
import { spawn, type ChildProcess } from 'child_process'
import { rmSync } from 'fs'
import { NodeProcessGateway } from '@/features/ai-task/services/NodeProcessGateway'
import type { ShellForegroundSample } from '@/features/ai-task/services/terminal-title/foregroundSnapshot'
import { createShellForegroundProbe } from '@/features/ai-task/services/terminal-title/ShellForegroundProbe'
import { describePosix } from '@tests/support/platform'
import { sleep } from './brokerTestUtils'

describePosix('what runs in a real shell', () => {
  jest.setTimeout(60_000)

  let transcriptPath: string
  let shell: ChildProcess
  let now: () => Promise<ShellForegroundSample | null>

  beforeEach(() => {
    const gateway = new NodeProcessGateway()
    transcriptPath = gateway.makeTempFilePath('taskchute-foreground')
    const probe = createShellForegroundProbe({
      readTtyPath: (path) => gateway.readPtyTtyPath(path),
      execCapture: (command, args, timeoutMs) => gateway.execCapture(command, args, timeoutMs),
    })
    now = async () => (await probe([transcriptPath])).get(transcriptPath) ?? null
    const { command, args } = gateway.buildPtyCommand({
      binaryPath: '/bin/bash',
      args: ['--norc', '--noprofile', '-i'],
      rows: 24,
      cols: 80,
      transcriptPath,
    })
    shell = spawn(command, args, { stdio: ['pipe', 'ignore', 'ignore'], detached: true })
    shell.stdin?.on('error', () => undefined)
  })

  afterEach(() => {
    if (shell.pid !== undefined) process.kill(-shell.pid, 'SIGKILL')
    for (const end of ['', '.tty', '.tty.pid']) rmSync(`${transcriptPath}${end}`, { force: true })
  })

  /** The first answer like this one; the last one when none comes. */
  async function answer(isIt: (sample: ShellForegroundSample) => boolean): Promise<ShellForegroundSample | null> {
    let sample = await now()
    for (let tries = 0; tries < 100 && !(sample && isIt(sample)); tries += 1) {
      await sleep(100)
      sample = await now()
    }
    return sample
  }

  const isAtPrompt = ({ program, background }: ShellForegroundSample): boolean => program === null && background === undefined

  test('nothing at its prompt, a job behind it, and nothing again', async () => {
    expect(await answer(isAtPrompt)).toEqual({ program: null })
    shell.stdin?.write('sleep 900 &\n')
    expect(await answer(({ background }) => background !== undefined)).toEqual({ program: null, background: { pid: expect.any(Number) as number, name: 'sleep' } })
    shell.stdin?.write('kill %1; wait\n')
    expect(await answer(isAtPrompt)).toEqual({ program: null })
  })

  test.each([
    ['bash', '/bin/bash --norc --noprofile'],
    ['node', `'${process.execPath}' -i`],
  ])('%s that waits for input is a program', async (_name, command) => {
    await answer(isAtPrompt)
    shell.stdin?.write(`${command}\n`)
    expect((await answer(({ program }) => program !== null))?.program).toEqual({ pid: expect.any(Number) as number, name: undefined })
  })
})
