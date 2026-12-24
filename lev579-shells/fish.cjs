// Usage: node fish.cjs <bundle.cjs> <out folder>   (Linux only: reads /proc)
// Who still writes into the home of a fish that has ended, and what keeps it from starting.
// Opens fish as terminal-ctrl-c.integration.test.ts does. Measures only; nothing here says what is right.
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const [bundle, out] = process.argv.slice(2)
if (process.env.REAL_HOME && os.homedir() === process.env.REAL_HOME) throw new Error('This is the real home')
const { NodeProcessGateway } = require(path.resolve(bundle))
const FISH = '/usr/bin/fish'
const PROMPT = 'PROMPT> '
const RUNS = 5
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** What is in the home before fish starts, besides its config. */
const HOMES = {
  'as the test has it': () => undefined,
  '.cache/fish/generated_completions is there': (dir) => fs.mkdirSync(path.join(dir, '.cache/fish/generated_completions'), { recursive: true }),
  '.local/share/fish/generated_completions is there': (dir) => fs.mkdirSync(path.join(dir, '.local/share/fish/generated_completions'), { recursive: true }),
  'fish_update_completions is empty in config.fish': (dir) => fs.appendFileSync(path.join(dir, '.config/fish/config.fish'), 'function fish_update_completions; end\n'),
}

function makeHome(prepare) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lev579-fish-'))
  fs.mkdirSync(path.join(dir, '.config/fish'), { recursive: true })
  fs.writeFileSync(path.join(dir, '.config/fish/config.fish'), `function fish_prompt; echo -n '${PROMPT}'; end\nfunction fish_greeting; end\n`)
  prepare(dir)
  return dir
}

function open(dir, binaryPath = FISH, args = ['-i', '-l']) {
  const built = new NodeProcessGateway().buildPtyCommand({ binaryPath, args, rows: 24, cols: 100, transcriptPath: path.join(dir, 'transcript.log') })
  const child = spawn(built.command, built.args, {
    stdio: ['pipe', 'pipe', 'pipe'], detached: true, cwd: dir,
    env: { HOME: dir, ZDOTDIR: dir, ENV: path.join(dir, '.profile'), PATH: process.env.PATH, TERM: 'xterm-256color', LANG: 'C', HISTFILE: '/dev/null' },
  })
  const t = { child, output: '', closed: false }
  child.stdout.setEncoding('utf8').on('data', (text) => {
    t.output += text
    if (/\x1b\[0?c/.test(text)) child.stdin.write('\x1b[?1;2c')
  })
  child.stderr.on('data', () => undefined)
  child.stdin.on('error', () => undefined)
  child.once('close', () => (t.closed = true))
  return t
}

const read = (file) => { try { return fs.readFileSync(file, 'utf8') } catch { return '' } }
const link = (file) => { try { return fs.readlinkSync(file) } catch { return '' } }
const list = (dir) => { try { return fs.readdirSync(dir) } catch { return [] } }

/** The processes that have to do with this home: by their arguments, their folder, or a file they have open. */
function scan(dir, seen, now) {
  let count = 0
  for (const pid of list('/proc')) {
    if (!/^\d+$/.test(pid) || Number(pid) === process.pid) continue
    const args = read(`/proc/${pid}/cmdline`)
    if (!args) continue
    const files = list(`/proc/${pid}/fd`).map((fd) => [link(`/proc/${pid}/fd/${fd}`), read(`/proc/${pid}/fdinfo/${fd}`)]).filter(([file]) => file.startsWith(dir))
    if (!args.includes(dir) && !link(`/proc/${pid}/cwd`).startsWith(dir) && !files.length) continue
    count++
    const fields = read(`/proc/${pid}/stat`).split(') ').pop().split(' ')
    const each = (seen[pid] ??= { args: '', parent: fields[1], first: now, writes: [] })
    each.args = args.replaceAll('\0', ' ').replaceAll(dir, '~').replace(/\s+/g, ' ').trim().slice(0, 220)
    each.lastParent = fields[1]
    each.session = fields[3]
    each.last = now
    for (const [file, info] of files) {
      const writes = (parseInt(/flags:\s*(\d+)/.exec(info)?.[1] ?? '0', 8) & 3) !== 0
      const short = path.dirname(file.replace(dir, '~'))
      if (writes && !each.writes.includes(short)) each.writes.push(short)
    }
  }
  return count
}

/** Files in the folders of generated completions, by folder. */
function generated(dir) {
  const found = {}
  for (const folder of ['.cache/fish/generated_completions', '.local/share/fish/generated_completions']) {
    if (fs.existsSync(path.join(dir, folder))) found[folder] = list(path.join(dir, folder)).length
  }
  return found
}

/** Opens fish, types what the test types, ends it, and gives the terminal once it has closed. */
async function endOne(dir, during) {
  const start = Date.now()
  const t = open(dir)
  let typed = false
  while (!t.closed && Date.now() - start < 25_000) {
    during(Date.now() - start)
    if (!typed && t.output.includes(PROMPT)) {
      typed = true
      await sleep(60)
      t.child.stdin.write('exit\r')
    }
    await sleep(15)
  }
  return { start, t }
}

function killAll(dir) {
  const seen = {}
  scan(dir, seen, 0)
  for (const pid of Object.keys(seen)) { try { process.kill(Number(pid), 'SIGKILL') } catch {} }
}

/** Looks on for up to 10 s after the terminal has closed, and removes nothing meanwhile. */
async function watch(prepare) {
  const dir = makeHome(prepare)
  const seen = {}
  const { start, t } = await endOne(dir, (now) => scan(dir, seen, now))
  const closedAt = Date.now() - start
  const atClose = generated(dir)
  let left = 0
  for (const from = Date.now(); Date.now() - from < 10_000; await sleep(25)) {
    left = scan(dir, seen, Date.now() - start)
    if (!left && Date.now() - from > 1_500) break
  }
  const result = {
    closed: t.closed, closedAt,
    after: Object.entries(seen).filter(([, each]) => each.last > closedAt).map(([pid, each]) => ({ pid, ...each })),
    before: Object.entries(seen).filter(([, each]) => each.last <= closedAt).map(([, each]) => each.args),
    stillThere: left, filesAtClose: atClose, filesLater: generated(dir),
  }
  killAll(dir)
  return result
}

/** Removes the home as soon as the terminal has closed, as the test does. */
async function remove(prepare) {
  const dir = makeHome(prepare)
  const { t } = await endOne(dir, () => undefined)
  let error = null
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch (thrown) { error = `${thrown.code} ${String(thrown.path).replace(dir, '~')}` }
  await sleep(2_000)
  const result = { closed: t.closed, error, thereAgain: fs.existsSync(dir) }
  killAll(dir)
  return result
}

/** Every file that is made in a folder of generated completions, by the program that makes it. */
async function trace(prepare) {
  const dir = makeHome(prepare)
  const log = path.join(os.tmpdir(), `lev579-strace-${path.basename(dir)}.log`)
  const t = open(dir, '/usr/bin/strace', ['-f', '-qq', '-s', '300', '-e', 'trace=execve,openat,creat,mkdir,mkdirat', '-o', log, FISH, '-i', '-l'])
  for (const from = Date.now(); !t.output.includes(PROMPT) && Date.now() - from < 20_000; ) await sleep(50)
  await sleep(300)
  t.child.stdin.write('exit\r')
  // strace goes on until all it follows has ended, so it is told to stop.
  for (const from = Date.now(); !t.closed && Date.now() - from < 10_000; ) await sleep(50)
  const seen = {}
  scan(dir, seen, 0)
  for (const [pid, each] of Object.entries(seen)) if (/^\/usr\/bin\/strace /.test(each.args)) process.kill(Number(pid), 'SIGTERM')
  await sleep(1_500)
  killAll(dir)
  const programs = {}
  const made = {}
  for (const line of read(log).split('\n')) {
    const [, pid, call] = /^(\d+)\s+(.*)$/.exec(line) ?? []
    if (!pid) continue
    if (call.startsWith('execve(') && !/= -1/.test(call)) programs[pid] = call.replaceAll(dir, '~').replace(/, 0x[0-9a-f]+ \/\*.*$/, '').slice(0, 200)
    else if (call.includes('generated_completions') && /O_CREAT|^mkdir/.test(call) && !/= -1/.test(call)) {
      const who = `${programs[pid] ?? `a child of the shell that ran nothing (${pid})`}`
      made[who] = (made[who] ?? 0) + 1
    }
  }
  return { prompt: t.output.includes(PROMPT), lines: read(log).split('\n').length, made }
}

async function main() {
  fs.mkdirSync(out, { recursive: true })
  const all = {}
  // Side by side for what only looks on; one after the other for the race with the removal.
  await Promise.all(Object.entries(HOMES).map(async ([name, prepare]) => {
    all[name] = { watched: [], removed: [] }
    for (let run = 0; run < RUNS; run++) all[name].watched.push(await watch(prepare))
  }))
  for (const [name, prepare] of Object.entries(HOMES)) for (let run = 0; run < RUNS; run++) all[name].removed.push(await remove(prepare))
  if (fs.existsSync('/usr/bin/strace')) for (const name of Object.keys(HOMES).slice(0, 2)) all[name].traced = await trace(HOMES[name])
  fs.writeFileSync(path.join(out, 'fish.json'), JSON.stringify(all, null, 1))

  const lines = ['### What goes on in the home after fish has ended', '', '| The home | a process is left | files grow after the end | removing it fails | it is there again |', '| --- | --- | --- | --- | --- |']
  const count = (rows, isSo) => `${rows.filter(isSo).length}/${rows.length}`
  const files = (found) => Object.values(found).reduce((sum, each) => sum + each, 0)
  for (const [name, { watched, removed }] of Object.entries(all)) {
    lines.push(`| ${name} | ${count(watched, (each) => each.after.length)} | ${count(watched, (each) => files(each.filesLater) > files(each.filesAtClose))} | ${count(removed, (each) => each.error)} | ${count(removed, (each) => each.thereAgain)} |`)
  }
  for (const [name, { watched, removed, traced }] of Object.entries(all)) {
    lines.push('', `#### ${name}`, `terminal closed: ${count([...watched, ...removed], (each) => each.closed)}`, `errors: ${JSON.stringify([...new Set(removed.map((each) => each.error))])}`)
    lines.push(`files at the end of fish and later: ${watched.map((each) => `${JSON.stringify(each.filesAtClose)} -> ${JSON.stringify(each.filesLater)}`).join('; ')}`)
    const left = new Map()
    for (const { closedAt, after } of watched) for (const each of after) {
      const key = `${each.args} | writes in ${each.writes.join(', ') || 'nothing seen'}`
      left.set(key, [...(left.get(key) ?? []), `${each.first - closedAt}..${each.last - closedAt} ms, parent ${each.parent} then ${each.lastParent}`])
    }
    lines.push('left after the end:', ...[...left].map(([key, times]) => `- ${key}\n  - ${times.join('\n  - ')}`))
    if (traced) lines.push(`made in generated_completions, by strace (${traced.lines} lines, prompt ${traced.prompt}):`, ...Object.entries(traced.made).map(([who, times]) => `- ${times} by ${who}`))
  }
  const text = lines.join('\n') + '\n'
  fs.writeFileSync(path.join(out, 'fish.md'), text)
  console.log(text)
  if (!Object.values(all).every(({ watched, removed }) => [...watched, ...removed].every((each) => each.closed))) process.exitCode = 1
}
main()
