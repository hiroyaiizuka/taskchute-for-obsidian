/**
 * Ctrl+C in a terminal of the plugin (LEV-579): the real PTY wrapper and real
 * shells. The wrapper runs the shell with `&`, which makes it ignore SIGINT;
 * bash hands that on to every program it starts, zsh and fish do not.
 */
import { spawn, type ChildProcess } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { buildTerminalShellLaunch } from '@/features/ai-task/services/dispatchers/TerminalShellBootstrap'
import { NodeProcessGateway } from '@/features/ai-task/services/NodeProcessGateway'

const SHELLS = ['/bin/bash', '/bin/zsh', '/bin/dash', '/usr/bin/fish'].filter((shell) => fs.existsSync(shell))
const describePty = fs.existsSync('/usr/bin/script') ? describe : describe.skip
const PROMPT = 'PROMPT> '
const CTRL_C = '\x03'

/** One for each test, so that what is left of a test that failed cannot reach the next one's. */
interface Terminal {
  process: ChildProcess
  output: string
  isClosed: boolean
}

describePty('Ctrl+C in a terminal', () => {
  let dir: string
  let opened: Terminal

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taskchute-ctrl-c-'))
    for (const name of ['.bash_profile', '.zshrc', '.profile']) fs.writeFileSync(path.join(dir, name), `PS1='${PROMPT}'\n`)
    fs.mkdirSync(path.join(dir, '.config/fish'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.config/fish/config.fish'), `function fish_prompt; echo -n '${PROMPT}'; end\nfunction fish_greeting; end\n`)
    // Without it, fish starts a python that goes on writing here after the shell has ended.
    fs.mkdirSync(path.join(dir, '.cache/fish/generated_completions'), { recursive: true })
  })

  afterEach(async () => {
    const [terminal, home] = [opened, dir]
    // Not killed: the shell would still be writing its files into its home.
    type(terminal, 'exit\r')
    await until(terminal, () => terminal.isClosed, 5_000).catch(() => {
      if (terminal.process.pid !== undefined) process.kill(-terminal.process.pid, 'SIGKILL')
    })
    await until(terminal, () => terminal.isClosed)
    fs.rmSync(home, { recursive: true, force: true })
  }, 30_000)

  function open(launch: { binaryPath: string; args: string[] }): Terminal {
    const { command, args } = new NodeProcessGateway().buildPtyCommand({
      ...launch,
      rows: 24,
      cols: 100,
      transcriptPath: path.join(dir, 'transcript.log'),
    })
    const child = spawn(command, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
      cwd: dir,
      env: { HOME: dir, ZDOTDIR: dir, ENV: path.join(dir, '.profile'), PATH: process.env.PATH, TERM: 'xterm-256color', LANG: 'C', BASH_SILENCE_DEPRECATION_WARNING: '1', HISTFILE: '/dev/null' },
    })
    const terminal: Terminal = { process: child, output: '', isClosed: false }
    opened = terminal
    child.once('close', () => (terminal.isClosed = true))
    child.stdin.on('error', () => undefined)
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      terminal.output += text
      // fish waits for the answer to what terminal this is.
      if (/\x1b\[0?c/.test(text)) type(terminal, '\x1b[?1;2c') // eslint-disable-line no-control-regex -- the question under test
    })
    return terminal
  }

  function type(terminal: Terminal, text: string): void {
    terminal.process.stdin?.write(text)
  }

  async function until(terminal: Terminal, isSeen: () => boolean, ms = 15_000): Promise<void> {
    for (const end = Date.now() + ms; !isSeen(); ) {
      if (Date.now() > end) throw new Error('Timed out. Output so far: ' + JSON.stringify(terminal.output.slice(-600)))
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }

  /** The prompt is back long before the 30 seconds are over. */
  async function stopsWhatRuns(terminal: Terminal, command: string): Promise<void> {
    await until(terminal, () => terminal.output.includes(PROMPT))
    type(terminal, `${command}\r`)
    await until(terminal, () => terminal.output.includes('STARTED'))
    const at = terminal.output.length
    type(terminal, CTRL_C)
    await until(terminal, () => terminal.output.slice(at).includes(PROMPT), 5_000)
  }

  // The marker is split so that only its output matches, never the typed text.
  test.each(SHELLS)('%s: stops a running command', async (shell) => {
    const terminal = open({ binaryPath: shell, args: ['-i', '-l'] })
    await stopsWhatRuns(terminal, `/bin/sh -c 'echo START""ED; exec sleep 30'`)
  }, 40_000)

  test.each(SHELLS)('%s: stops a running command in the shell that is left after an AI', async (shell) => {
    const terminal = open(buildTerminalShellLaunch(shell, '/bin/echo', [], ['the AI ended']))
    await stopsWhatRuns(terminal, `/bin/sh -c 'echo START""ED; exec sleep 30'`)
  }, 40_000)

  test.each(SHELLS)('%s: drops the line being written, and the shell goes on', async (shell) => {
    const terminal = open({ binaryPath: shell, args: ['-i', '-l'] })
    await until(terminal, () => terminal.output.includes(PROMPT))
    type(terminal, 'echo DROP""PED')
    await until(terminal, () => terminal.output.includes('DROP""PED'))
    const at = terminal.output.length
    type(terminal, CTRL_C)
    // fish 4 clears the line where it is, without a new prompt.
    const sign = shell.endsWith('fish') ? '\x1b[K' : PROMPT
    await until(terminal, () => terminal.output.slice(at).includes(sign))
    type(terminal, 'echo GO""ES ON\r')
    await until(terminal, () => terminal.output.includes('GOES ON'))
    expect(terminal.output).not.toContain('DROPPED')
  }, 40_000)
})
