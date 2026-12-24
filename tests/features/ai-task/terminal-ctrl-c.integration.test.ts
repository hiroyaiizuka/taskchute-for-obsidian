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

describePty('Ctrl+C in a terminal', () => {
  let dir: string
  let terminal: ChildProcess
  let output: string

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taskchute-ctrl-c-'))
    for (const name of ['.bash_profile', '.zshrc', '.profile']) fs.writeFileSync(path.join(dir, name), `PS1='${PROMPT}'\n`)
    fs.mkdirSync(path.join(dir, '.config/fish'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.config/fish/config.fish'), `function fish_prompt; echo -n '${PROMPT}'; end\nfunction fish_greeting; end\n`)
    output = ''
  })

  afterEach(async () => {
    const closed = new Promise((resolve) => terminal.once('close', resolve))
    if (terminal.exitCode === null && terminal.signalCode === null && terminal.pid !== undefined) {
      process.kill(-terminal.pid, 'SIGKILL')
      await closed
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })

  function open(launch: { binaryPath: string; args: string[] }): void {
    const { command, args } = new NodeProcessGateway().buildPtyCommand({
      ...launch,
      rows: 24,
      cols: 100,
      transcriptPath: path.join(dir, 'transcript.log'),
    })
    terminal = spawn(command, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
      cwd: dir,
      env: { HOME: dir, ZDOTDIR: dir, ENV: path.join(dir, '.profile'), PATH: process.env.PATH, TERM: 'xterm-256color', LANG: 'C', BASH_SILENCE_DEPRECATION_WARNING: '1', HISTFILE: '/dev/null' },
    })
    terminal.stdin?.on('error', () => undefined)
    terminal.stdout?.setEncoding('utf8').on('data', (text: string) => {
      output += text
      // fish waits for the answer to what terminal this is.
      if (/\x1b\[0?c/.test(text)) type('\x1b[?1;2c') // eslint-disable-line no-control-regex -- the question under test
    })
  }

  function type(text: string): void {
    terminal.stdin?.write(text)
  }

  async function until(isSeen: () => boolean, ms = 15_000): Promise<void> {
    for (const end = Date.now() + ms; !isSeen(); ) {
      if (Date.now() > end) throw new Error('Timed out. Output so far: ' + JSON.stringify(output.slice(-600)))
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }

  /** The prompt is back long before the 30 seconds are over. */
  async function stopsWhatRuns(command: string): Promise<void> {
    await until(() => output.includes(PROMPT))
    type(`${command}\r`)
    await until(() => output.includes('STARTED'))
    const at = output.length
    type(CTRL_C)
    await until(() => output.slice(at).includes(PROMPT), 5_000)
  }

  // The marker is split so that only its output matches, never the typed text.
  test.each(SHELLS)('%s: stops a running command', async (shell) => {
    open({ binaryPath: shell, args: ['-i', '-l'] })
    await stopsWhatRuns(`/bin/sh -c 'echo START""ED; exec sleep 30'`)
  }, 40_000)

  test.each(SHELLS)('%s: stops a running command in the shell that is left after an AI', async (shell) => {
    open(buildTerminalShellLaunch(shell, '/bin/echo', [], ['the AI ended']))
    await stopsWhatRuns(`/bin/sh -c 'echo START""ED; exec sleep 30'`)
  }, 40_000)

  test.each(SHELLS)('%s: drops the line being written, and the shell goes on', async (shell) => {
    open({ binaryPath: shell, args: ['-i', '-l'] })
    await until(() => output.includes(PROMPT))
    type('echo DROP""PED')
    await until(() => output.includes('DROP""PED'))
    const at = output.length
    type(CTRL_C)
    await until(() => output.slice(at).includes(PROMPT))
    type('echo GO""ES ON\r')
    await until(() => output.includes('GOES ON'))
    expect(output).not.toContain('DROPPED')
  }, 40_000)
})
