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
  const plainScreen = () =>
    clean(screen)
      .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
      .replace(/\x1b[[(?][0-9;?>=]*[a-zA-Z]?/g, '')
      .replace(/[\x00-\x09\x0b-\x1f\x7f]/g, '')
      .split('\n')
      .filter((line) => line.trim())
  /** Every change of the answer from `since` on, for so long. */
  const course = async (since: number, forMs: number) => {
    const turns: string[] = []
    let last = ''
    while (Date.now() - since < forMs) {
      const at = Date.now() - since
      const answer = await now()
      if (answer !== last) turns.push(`${at}ms ${answer}`)
      last = answer
      await wait(50)
    }
    return turns.join(' | ')
  }
  const processes = async (when: string) => {
    const tty = ((await gateway.readPtyTtyPath(transcriptPath)) ?? '').replace('/dev/', '')
    const rows = execFileSync('/bin/ps', ['-t', tty, '-o', 'pid=,ppid=,pgid=,tpgid=,stat=,args='], { encoding: 'utf8' })
    say(`  ps on its tty, ${when} (pid ppid pgid tpgid stat args):`)
    for (const row of clean(rows).trimEnd().split('\n')) say(`    ${row.slice(0, 220)}`)
  }
  try {
    say(`## ${process.platform} ${name}`)
    say(`  from the start: ${await course(startedAt, 6000)}`)
    say(`  untouched, 6 s on, 12 times over 3 s: ${await counted(12, 250)}`)
    await processes('untouched')
    say(`  the screen, untouched: ${JSON.stringify(plainScreen().slice(-4))}`)
    // A daemon that left the terminal of its shell is not in the list above.
    const all = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,tty=,args='], { encoding: 'utf8' }).split('\n')
    const family = new Set([String(shell.pid)])
    const below: string[] = []
    for (let grown = true; grown; ) {
      grown = false
      for (const row of all) {
        const [pid, ppid] = row.trim().split(/\s+/)
        if (!family.has(ppid) || family.has(pid)) continue
        family.add(pid)
        below.push(clean(row).trim().slice(0, 160))
        grown = true
      }
    }
    say(`  gitstatusd below this shell: ${JSON.stringify(below.filter((row) => row.includes('gitstatusd')))}`)
    if ((await now()) !== 'no question') {
      while (Date.now() - startedAt < 50_000 && (await now()) !== 'no question') await wait(250)
      say(`  it stops asking: ${(await now()) === 'no question' ? `${Date.now() - startedAt}ms after the start` : 'not within 50 s'}`)
    }
    for (const round of ['first', 'second', 'third']) {
      const since = Date.now()
      shell.stdin?.write(`echo ${round}-'done'\r`)
      const after = await course(since, 5000)
      say(`  after the ${round} command (ran: ${screen.includes(`${round}-done`)}): ${after}`)
    }
    say(`  after three commands, 12 times over 3 s: ${await counted(12, 250)}`)
    shell.stdin?.write('sleep 30\r')
    await wait(2000)
    say(`  while "sleep 30" runs: ${await counted(3, 250)}`)
    say(`  the end of the screen: ${JSON.stringify(plainScreen().slice(-4))}`)
  } finally {
    appendFileSync(out, `${lines.join("\n")}\n`)
    process.stdout.write(`${lines.join("\n")}\n`)
    if (shell.pid !== undefined) process.kill(-shell.pid, 'SIGKILL')
  }
}, 120_000)
