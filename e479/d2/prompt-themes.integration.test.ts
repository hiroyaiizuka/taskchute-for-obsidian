/** Does × ask about a shell nobody has used? The product's own `ps` check, on real shells with real prompt themes. */
import { execFileSync, spawn } from 'child_process'
import { appendFileSync, existsSync, readdirSync } from 'fs'
import { homedir, userInfo } from 'os'
import { join } from 'path'
import { NodeProcessGateway } from '@/features/ai-task/services/NodeProcessGateway'
import type { ShellForegroundSample } from '@/features/ai-task/services/terminal-title/foregroundSnapshot'
import { createShellForegroundProbe } from '@/features/ai-task/services/terminal-title/ShellForegroundProbe'

if (homedir() === userInfo().homedir) throw new Error('real home: stop')
const root = process.env.D2_ROOT ?? ''
const out = process.env.D2_OUT ?? ''
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const shellOf = (name: string) =>
  [`/bin/${name}`, `/usr/bin/${name}`, `/usr/local/bin/${name}`, `/opt/homebrew/bin/${name}`].find((path) => existsSync(path))

/** As ChatView.closeTab decides it: no question only for a shell that is known to run nothing. */
const verdict = (sample: ShellForegroundSample | null): string => {
  if (!sample) return 'asks (cannot tell)'
  if (sample.program) return `asks (program ${sample.program.name ?? 'without a name'})`
  if (sample.background) return `asks (background ${sample.background.name ?? 'without a name'})`
  return 'no question'
}

const cases = readdirSync(join(root, 'homes')).filter((name) => shellOf(name.split('-')[0]) !== undefined)

test.concurrent.each(cases)('%s', async (name) => {
  const lines: string[] = []
  const say = (line: string) => lines.push(line)
  const home = join(root, 'homes', name)
  const shellPath = shellOf(name.split('-')[0]) ?? ''
  const clean = (text: string) =>
    text.split(home).join('~').split(root).join('<root>').split(homedir()).join('<jest home>').split(userInfo().username).join('<user>')
  const gateway = new NodeProcessGateway()
  const transcriptPath = gateway.makeTempFilePath('d2-themes')
  const probe = createShellForegroundProbe({
    readTtyPath: (path) => gateway.readPtyTtyPath(path),
    execCapture: (command, args, timeoutMs) => gateway.execCapture(command, args, timeoutMs),
  })
  const now = async () => verdict((await probe([transcriptPath])).get(transcriptPath) ?? null)
  const { command, args } = gateway.buildPtyCommand({ binaryPath: shellPath, args: ['-i', '-l'], rows: 24, cols: 100, transcriptPath })
  const env = { PATH: '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin', HOME: home, SHELL: shellPath, TERM: 'xterm-256color', LANG: 'en_US.UTF-8' }
  const startedAt = Date.now()
  const shell = spawn(command, args, { cwd: join(root, 'repo'), stdio: ['pipe', 'pipe', 'ignore'], detached: true, env })
  shell.stdin?.on('error', () => undefined)
  let screen = ''
  shell.stdout?.on('data', (chunk: Buffer) => {
    const text = chunk.toString()
    screen += text
    // A terminal answers what it is; fish waits for that.
    if (/\x1b\[0?c/.test(text)) shell.stdin?.write('\x1b[?1;2c')
  })
  const counted = async (times: number, everyMs: number) => {
    const seen = new Map<string, number>()
    for (let i = 0; i < times; i += 1) {
      const answer = await now()
      seen.set(answer, (seen.get(answer) ?? 0) + 1)
      await wait(everyMs)
    }
    return [...seen].map(([answer, count]) => `${answer} ${count}/${times}`).join(', ')
  }
  const processes = async (when: string) => {
    const tty = ((await gateway.readPtyTtyPath(transcriptPath)) ?? '').replace('/dev/', '')
    const rows = execFileSync('/bin/ps', ['-t', tty, '-o', 'pid=,ppid=,pgid=,tpgid=,stat=,args='], { encoding: 'utf8' })
    say(`  ps on its tty, ${when} (pid ppid pgid tpgid stat args):`)
    for (const row of clean(rows).trimEnd().split('\n')) say(`    ${row.slice(0, 220)}`)
  }
  try {
    say(`## ${process.platform} ${name}`)
    const turns: string[] = []
    let last = ''
    while (Date.now() - startedAt < 6000) {
      const at = Date.now() - startedAt
      const answer = await now()
      if (answer !== last) turns.push(`${at}ms ${answer}`)
      last = answer
      await wait(50)
    }
    say(`  from the start: ${turns.join(' | ')}`)
    say(`  untouched, 6 s on, 12 times over 3 s: ${await counted(12, 250)}`)
    await processes('untouched')
    shell.stdin?.write('ls\r')
    await wait(2000)
    say(`  2 s after "ls": ${await counted(12, 250)}`)
    shell.stdin?.write('sleep 30\r')
    await wait(2000)
    say(`  while "sleep 30" runs: ${await counted(3, 250)}`)
    const daemons = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,pgid=,tty=,args='], { encoding: 'utf8' })
      .split('\n')
      .filter((row) => row.includes('gitstatusd'))
    if (daemons.length > 0) say(`  rows with gitstatusd on any tty: ${daemons.length}`)
    const plain = clean(screen)
      .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
      .replace(/\x1b[[(?][0-9;?>=]*[a-zA-Z]?/g, '')
      .replace(/[\x00-\x09\x0b-\x1f\x7f]/g, '')
    say(`  the end of the screen: ${JSON.stringify(plain.split('\n').filter((line) => line.trim()).slice(-4))}`)
  } finally {
    appendFileSync(out, `${lines.join("\n")}\n`)
    process.stdout.write(`${lines.join("\n")}\n`)
    if (shell.pid !== undefined) process.kill(-shell.pid, 'SIGKILL')
  }
}, 60_000)
