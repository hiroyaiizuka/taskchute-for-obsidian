/**
 * The shell that takes over a terminal after the AI CLI (LEV-566): the real
 * bootstrap, the real PTY wrapper and a real shell, with a CLI that turns on
 * what Codex 0.177.4 turns on and then ends in one of several ways. The output
 * goes to the real xterm, whose state is what the user is left with.
 */
import { spawn } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { Terminal as XtermTerminal } from '@xterm/xterm'
import { buildTerminalShellLaunch } from '@/features/ai-task/services/dispatchers/TerminalShellBootstrap'
import { CLI_EXIT_MARKER } from '@/features/ai-task/services/cliExit'
import { NodeProcessGateway } from '@/features/ai-task/services/NodeProcessGateway'

jest.mock('@xterm/xterm', () =>
  jest.requireActual<object>(path.resolve(__dirname, '../../../../node_modules/@xterm/xterm/lib/xterm.js')),
)

const SHELLS = ['/bin/bash', '/bin/zsh', '/bin/dash'].filter((shell) => fs.existsSync(shell))
const describePty = fs.existsSync('/usr/bin/script') ? describe : describe.skip

/** Ends on the first key, so the test decides when. */
const CLI = String.raw`
const how = process.argv[2]
const on = '\x1b[?2004h\x1b[?1004h\x1b[?25l\x1b[?1049h\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h\x1b[1;1H\x1b[J'
const off = '\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l\x1b[?1049l\x1b[?2004l\x1b[?1004l\x1b[?25h'
// Cooked for Ctrl+Z, so that the terminal itself turns the key into the signal.
process.stdin.setRawMode(how !== 'Ctrl+Z')
process.stdin.once('data', () => {
  if (how === 'clean' || how === 'clean, then 3') {
    process.stdin.setRawMode(false)
    process.stdout.write(off + 'GOODBYE\n', () => process.exit(how === 'clean' ? 0 : 3))
  } else if (how.startsWith('SIG')) process.kill(process.pid, how)
  else process.reallyExit(Number(how))
})
// A session's CLI (LEV-607) tells what it was given.
const given = process.env.TCO_TASK_ID ? '[sees ' + (process.env.TASKCHUTE_AI_CLI_EXIT_FILE ?? 'no file') + ' ' + process.env.TCO_TASK_ID + ']' : ''
process.stdout.write(on + 'CONVERSATION' + given)
`

describePty('the shell after an AI CLI', () => {
  let dir: string

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taskchute-handover-'))
    // A prompt, and a bar cursor the way users set one in a startup file.
    const rc = "PS1='PROMPT> '\nprintf '\\033[5 q'\n"
    for (const name of ['.bash_profile', '.zshrc', '.profile']) fs.writeFileSync(path.join(dir, name), rc)
    fs.writeFileSync(path.join(dir, 'cli.js'), CLI)
  })

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  /** Runs the CLI in a terminal, then types one command into the shell that is left. */
  async function run(
    shell: string,
    ending: string,
    resizeTo?: [number, number],
    session: { env?: Record<string, string>; command?: string } = {},
  ) {
    let launch = buildTerminalShellLaunch(shell, process.execPath, [path.join(dir, 'cli.js')], [ending])
    if (shell === 'fish') {
      // What fish's own line runs: /bin/sh, not interactive, with the same argv.
      const [program, , ...rest] = launch.args.slice(4)
      launch = { binaryPath: '/bin/sh', args: ['-c', program, 'taskchute-ai', '/bin/sh', ...rest] }
    }
    const gateway = new NodeProcessGateway()
    const transcriptPath = path.join(dir, 'transcript.log')
    const command = gateway.buildPtyCommand({ ...launch, rows: 24, cols: 100, transcriptPath })
    const child = spawn(command.command, command.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
      env: { HOME: dir, ZDOTDIR: dir, ENV: path.join(dir, '.profile'), PATH: process.env.PATH, TERM: 'xterm-256color', LANG: 'C', BASH_SILENCE_DEPRECATION_WARNING: '1', ...session.env },
    })
    let output = ''
    child.stdout.setEncoding('utf8').on('data', (text: string) => (output += text))
    child.stdin.on('error', () => undefined)
    let closed = false
    child.once('close', () => (closed = true))
    const until = async (seen: () => boolean) => {
      for (const end = Date.now() + 15_000; !seen() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 25))
      if (!seen()) throw new Error('Timed out. Output so far: ' + JSON.stringify(output.slice(-600)))
    }
    try {
      await until(() => output.includes('CONVERSATION'))
      if (resizeTo) await until(() => gateway.resizePty(transcriptPath, ...resizeTo))
      child.stdin.write(ending === 'Ctrl+Z' ? '\x1a' : 'x')
      await until(() => output.lastIndexOf('PROMPT> ') > output.indexOf('CONVERSATION'))
      // The marker is split so that only its output matches, never the typed text.
      child.stdin.write(`${session.command ?? 'stty -a'}; echo DO""NE\r`)
      await until(() => output.includes('DONE'))
      // Not killed: the shell would still be writing its history file into `dir`.
      child.stdin.write('exit\r')
      await until(() => closed)
    } finally {
      if (!closed && child.pid !== undefined) process.kill(-child.pid, 'SIGKILL')
    }
    const terminal = new XtermTerminal({ cols: 100, rows: 24, allowProposedApi: true })
    await new Promise<void>((resolve) => terminal.write(output, resolve))
    const buffer = terminal.buffer.active
    return {
      output,
      terminal,
      tty: output.slice(output.lastIndexOf('stty -a')),
      screen: Array.from({ length: buffer.length }, (_, row) => buffer.getLine(row)?.translateToString(true) ?? ''),
    }
  }

  // 134 is SIGABRT, as a status: the real one leaves a crash report on macOS.
  const KILLED = ['SIGKILL', 'SIGTERM', '134', '144', '151', '192']
  const QUIET = ['SIGHUP', 'SIGINT', '1', '126', '127', '145', '150', '193', '255']

  test.each([...SHELLS, 'fish'].flatMap((shell) => [...KILLED, ...QUIET].map((ending) => [shell, ending] as const)))(
    '%s is usable after the CLI ended with %s',
    async (shell, ending) => {
      const { terminal, tty, screen } = await run(shell, ending)

      expect(terminal.buffer.active.type).toBe('normal')
      expect(terminal.modes.mouseTrackingMode).toBe('none')
      expect(terminal.modes.sendFocusMode).toBe(false)
      // Programs started from this shell get Ctrl+C, echo and line ends again.
      for (const flag of ['isig', 'icanon', 'echo', 'icrnl', 'opost']) {
        expect(tty).toMatch(new RegExp(`(^|[\\s;])${flag}\\b`))
      }
      const { _core: core } = terminal as unknown as { _core: { coreService: { decPrivateModes: { cursorStyle: string } } } }
      expect(core.coreService.decPrivateModes.cursorStyle).toBe('bar')

      const said = KILLED.includes(ending) && ({ SIGKILL: 137, SIGTERM: 143 }[ending] ?? ending)
      expect(screen.filter((row) => row.includes('ended unexpectedly'))).toEqual(
        said ? [`TaskChute AI CLI ended unexpectedly (exit code ${said})`] : [],
      )
    },
    60_000,
  )

  // zsh is left out: it ends the whole terminal on Ctrl+Z, as it did before.
  test.each(SHELLS.filter((shell) => shell !== '/bin/zsh'))('%s does not call a CLI suspended with Ctrl+Z ended', async (shell) => {
    const { screen } = await run(shell, 'Ctrl+Z')

    expect(screen.filter((row) => row.includes('ended unexpectedly'))).toEqual([])
  }, 60_000)

  test('the exit codes without the line are the job control signals on this system', () => {
    const { SIGSTOP, SIGTSTP, SIGCONT, SIGCHLD, SIGTTIN, SIGTTOU } = os.constants.signals
    const codes = [SIGSTOP, SIGTSTP, SIGCONT, SIGCHLD, SIGTTIN, SIGTTOU].map((signal) => 128 + signal)

    expect(codes.sort((a, b) => a - b)).toEqual([145, 146, 147, 148, 149, 150])
  })

  test.each([...SHELLS, 'fish'])('%s gets exactly the bytes it got before when the CLI exits cleanly', async (shell) => {
    const { output, screen } = await run(shell, 'clean')

    const handover = output.slice(output.indexOf('GOODBYE\r\n') + 9, output.lastIndexOf('PROMPT> '))
    // The startup file's cursor, then whatever the shell draws before a prompt.
    expect(handover).toMatch(/^\x1b\[5 q/) // eslint-disable-line no-control-regex -- the bytes under test
    expect(screen[0]).toBe('GOODBYE')
    expect(screen[1]).toMatch(/^PROMPT> stty -a/)
  }, 60_000)

  test.each(SHELLS)('%s keeps the screen of a CLI that cleaned up and then failed', async (shell) => {
    const { screen } = await run(shell, 'clean, then 3')

    expect(screen[0]).toBe('GOODBYE')
    expect(screen[1]).toMatch(/^PROMPT> stty -a/)
  }, 60_000)

  test.each(SHELLS)('%s keeps the size the pane was given while the CLI ran', async (shell) => {
    const { tty } = await run(shell, 'SIGKILL', [91, 33])

    // macOS prints "33 rows; 91 columns", Linux "rows 33; columns 91".
    expect(tty).toMatch(/\b(33 rows; 91 columns|rows 33; columns 91)\b/)
  }, 60_000)

  test.each([...SHELLS, 'fish'])('%s, after a session CLI, says when it ended and drops the task ids', async (shell) => {
    const exitFile = path.join(dir, 'taskchute-ai-run-1.cli-exit')
    fs.writeFileSync(exitFile, '')
    const before = Math.floor(Date.now() / 1000)
    const { output, screen } = await run(shell, 'clean, then 3', undefined, {
      env: { TASKCHUTE_AI_CLI_EXIT_FILE: exitFile, TCO_TASK_ID: 'tc-task-1', TCO_RUN_ID: 'ai-run-1' },
      command: 'echo "ids[$TCO_TASK_ID$TCO_RUN_ID$TASKCHUTE_AI_CLI_EXIT_FILE]"',
    })
    const after = Math.ceil(Date.now() / 1000)

    expect(output).toContain('[sees no file tc-task-1]')
    const [code, endedAt, ...rest] = fs.readFileSync(exitFile, 'utf8').trim().split(' ')
    expect([code, rest]).toEqual(['3', []])
    expect(Number(endedAt)).toBeGreaterThanOrEqual(before)
    expect(Number(endedAt)).toBeLessThanOrEqual(after)
    expect(output.split(CLI_EXIT_MARKER)).toHaveLength(2)
    expect(output.indexOf(CLI_EXIT_MARKER)).toBeGreaterThan(output.indexOf('GOODBYE'))
    expect(screen).toContain('ids[]')
  }, 60_000)

  test.each(SHELLS)('%s says when a session CLI ended even where the rc set noclobber', async (shell) => {
    for (const name of ['.bash_profile', '.zshrc', '.profile']) fs.appendFileSync(path.join(dir, name), 'set -C\n')
    const exitFile = path.join(dir, 'taskchute-ai-run-1.cli-exit')
    fs.writeFileSync(exitFile, '')
    const { output } = await run(shell, 'clean, then 3', undefined, {
      env: { TASKCHUTE_AI_CLI_EXIT_FILE: exitFile, TCO_TASK_ID: 'tc-task-1', TCO_RUN_ID: 'ai-run-1' },
      command: 'echo first > "$HOME/kept.txt"; echo second > "$HOME/kept.txt"; echo "kept[$(cat "$HOME/kept.txt")]"',
    })

    expect(output).toContain('kept[first]')
    expect(fs.readFileSync(exitFile, 'utf8')).toMatch(/^3 \d+\n$/)
    expect(output.split(CLI_EXIT_MARKER)).toHaveLength(2)
  }, 60_000)

  test.each(SHELLS)('%s prints no marker and writes no file outside a session', async (shell) => {
    const { output } = await run(shell, 'clean')

    expect(output).not.toContain(CLI_EXIT_MARKER)
    expect(fs.readdirSync(dir).filter((name) => name.endsWith('.cli-exit'))).toEqual([])
  }, 60_000)
})
