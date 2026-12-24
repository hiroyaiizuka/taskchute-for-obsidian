// Usage: node probe.cjs <bundle.cjs> <label> <out.json> [shell ...]
// With the label "plain": the shell in a plain terminal instead of the plugin's wrapper, and only what is compared with it.
// Real shells in the real PTY wrapper of the plugin, with a home of their own. No AI, no Obsidian.
const { spawn, execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const [bundle, label, out, ...asked] = process.argv.slice(2)
if (!process.env.HOME || !os.homedir().startsWith(os.tmpdir().replace(/\/$/, '')) && !/taskchute|tmp/.test(os.homedir())) throw new Error('Not a home of its own')
if (process.env.REAL_HOME && os.homedir() === process.env.REAL_HOME) throw new Error('This is the real home')
const { NodeProcessGateway, buildTerminalShellLaunch } = require(path.resolve(bundle))
const gateway = new NodeProcessGateway()
const shells = asked.length ? asked : ['/bin/bash', '/bin/zsh', '/bin/dash', '/usr/bin/fish'].filter((each) => fs.existsSync(each))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const PROMPT = 'PROMPT> '
const root = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'lev579-'))
let count = 0

function home() {
  const dir = path.join(root, `home-${count++}`)
  fs.mkdirSync(path.join(dir, '.config/fish'), { recursive: true })
  for (const name of ['.bash_profile', '.bashrc', '.zshrc', '.profile']) fs.writeFileSync(path.join(dir, name), `PS1='${PROMPT}'\n`)
  fs.writeFileSync(path.join(dir, '.config/fish/config.fish'), `function fish_prompt; echo -n '${PROMPT}'; end\nfunction fish_greeting; end\n`)
  // Without it, fish starts a python that is still there after the terminal is closed.
  fs.mkdirSync(path.join(dir, '.cache/fish/generated_completions'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'raw.js'), `process.stdin.setRawMode(true);process.stdin.on('data',d=>{process.stdout.write('KEY['+d.toString('hex')+']');if(d.toString()==='q'){process.stdin.setRawMode(false);process.exit(0)}});process.stdout.write('RAW-READY')`)
  fs.writeFileSync(path.join(dir, 'handler.js'), `process.on('SIGINT',()=>{process.stdout.write('OWN-HANDLER');process.exit(0)});setTimeout(()=>{},6000);process.stdout.write('HANDLER-READY')`)
  return dir
}

function open(shell, after) {
  const dir = home()
  const launch = after ? buildTerminalShellLaunch(shell, process.execPath, [path.join(dir, 'raw.js')], []) : { binaryPath: shell, args: ['-i', '-l'] }
  const transcriptPath = path.join(dir, 'transcript.log')
  const { command, args } = label === 'plain'
    ? { command: 'python3', args: [path.join(__dirname, 'plain.py'), launch.binaryPath, ...launch.args] }
    : gateway.buildPtyCommand({ ...launch, rows: 24, cols: 100, transcriptPath })
  const child = spawn(command, args, {
    stdio: ['pipe', 'pipe', 'pipe'], detached: true, cwd: dir,
    env: { HOME: dir, ZDOTDIR: dir, ENV: path.join(dir, '.profile'), PATH: process.env.PATH, SHELL: shell, TERM: 'xterm-256color', LANG: 'C', BASH_SILENCE_DEPRECATION_WARNING: '1', HISTFILE: '/dev/null' },
  })
  const t = { dir, child, output: '', closed: false }
  child.stdout.setEncoding('utf8').on('data', (text) => {
    t.output += text
    if (/\x1b\[0?c/.test(text)) child.stdin.write('\x1b[?1;2c')
    if (/\x1b\[6n/.test(text)) child.stdin.write('\x1b[1;1R')
  })
  child.stderr.on('data', () => undefined)
  child.stdin.on('error', () => undefined)
  child.once('close', () => (t.closed = true))
  t.type = (text) => child.stdin.write(text)
  t.until = async (seen, ms = 15000) => {
    const start = Date.now()
    while (Date.now() - start < ms) { if (seen(t.output)) return Date.now() - start; await sleep(10) }
    return null
  }
  t.kill = () => { try { process.kill(-child.pid, 'SIGKILL') } catch {} }
  return t
}
const prompts = (text) => text.split(PROMPT).length - 1

async function ready(shell, after) {
  const t = open(shell, after)
  if (after) {
    if ((await t.until((o) => o.includes('RAW-READY'))) === null) throw new Error('no CLI: ' + JSON.stringify(t.output.slice(-300)))
    t.type('q')
  }
  if ((await t.until((o) => o.includes(PROMPT))) === null) throw new Error('no prompt: ' + JSON.stringify(t.output.slice(-300)))
  await sleep(400)
  return t
}

/** How long a command goes on after a key; "goes on" when it is not stopped in 4 s. */
async function key(shell, command, bytes, { after = false, started } = {}) {
  const t = await ready(shell, after)
  try {
    const before = prompts(t.output)
    t.type(command + '\r')
    if (started) await t.until((o) => o.lastIndexOf(started) > o.lastIndexOf(PROMPT) + 1 && o.split(started).length > 1)
    await sleep(900)
    const at = t.output.length
    if (prompts(t.output) > before && !shell.includes('fish')) return 'ended before the key'
    t.type(bytes)
    const ms = await t.until((o) => o.slice(at).includes(PROMPT), 4000)
    return ms === null ? 'goes on' : `stops in ${ms} ms`
  } finally { t.kill() }
}

async function editing(shell) {
  const t = await ready(shell)
  try {
    t.type('echo not_$((1+1))')
    await sleep(300)
    const at = t.output.length
    t.type('\x03')
    const ms = await t.until((o) => o.slice(at).includes(PROMPT), 4000)
    await sleep(200)
    t.type(shell.includes('fish') ? 'echo yes_(math 1+1)\r' : 'echo yes_$((1+1))\r')
    const ran = await t.until((o) => o.includes('yes_2'), 4000)
    return t.output.includes('not_2') ? 'it was run' : ms === null ? `no new line, and the next command ${ran === null ? 'does not run' : 'runs'}` : ran === null ? 'the next one does not run' : 'a new line, and the next command runs'
  } finally { t.kill() }
}

async function raw(shell) {
  const t = await ready(shell)
  try {
    t.type(`'${process.execPath}' ./raw.js\r`)
    await t.until((o) => o.includes('RAW-READY'))
    for (const each of ['\x03', '\x1a', '\x1c']) { t.type(each); await sleep(150) }
    const keys = [...t.output.matchAll(/KEY\[(\w+)\]/g)].map(([, hex]) => hex).join(' ')
    t.type('q')
    return keys
  } finally { t.kill() }
}

async function handler(shell) {
  const t = await ready(shell)
  try {
    t.type(`'${process.execPath}' ./handler.js\r`)
    await t.until((o) => o.includes('HANDLER-READY'))
    t.type('\x03')
    return (await t.until((o) => o.includes('OWN-HANDLER'), 4000)) === null ? 'not called' : 'called'
  } finally { t.kill() }
}

const table = () => execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,pgid=,args='], { encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n')

/** What is left of a terminal that is closed in this way: its shell, a job in front, one behind it, and one that ignores HUP and TERM. */
async function close(shell, how) {
  const t = await ready(shell)
  const mark = `7${process.pid}${count}`
  const { pid } = t.child
  t.type(`sleep ${mark}1 &\r`); await sleep(200)
  t.type(`/bin/sh -c 'trap "" HUP TERM; sleep ${mark}2; :' &\r`); await sleep(200)
  t.type(`sleep ${mark}3\r`); await sleep(500)
  const before = table().filter((line) => line.includes(mark) && line.includes('sleep')).length
  const leaves = () => table().filter((line) => line.includes(mark) || line.includes(t.dir))
  if (how === 'TERM') process.kill(-pid, 'SIGTERM')
  if (how === 'KILL') process.kill(-pid, 'SIGKILL')
  if (how === 'HUP') process.kill(-pid, 'SIGHUP')
  if (how === 'stdin') t.child.stdin.end()
  let ms = 0
  for (const start = Date.now(); Date.now() - start < 3000 && leaves().length; ) { await sleep(50); ms = Date.now() - start }
  const left = leaves()
  const names = left.map((line) => line.trim().split(/\s+/).slice(3).join(' ').replaceAll(mark, 'N').replaceAll(t.dir, '~').slice(0, 60))
  for (const line of left) try { process.kill(Number(line.trim().split(/\s+/)[0]), 'SIGKILL') } catch {}
  return { before, left: names.sort(), ...(how === 'stdin' ? {} : {}), slowerThanASecond: ms > 1000 && left.length === 0 }
}

/** The processes of a terminal at its prompt, without their numbers. */
async function tree(shell) {
  const t = await ready(shell)
  try {
    const lines = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,comm='], { encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n').map((line) => line.trim().split(/\s+/)).filter((each) => each.length >= 3)
    const under = (pid) => lines.filter((each) => each[1] === String(pid)).map((each) => [path.basename(each.slice(2).join(' ')), ...under(each[0])])
    return JSON.stringify(under(t.child.pid))
  } finally { t.kill() }
}

const C = '\x03'
const PY = fs.existsSync('/usr/bin/python3') && process.platform === 'linux' ? 'python3 -c "import time; time.sleep(6)"' : null
const EDITING = 'while a line is written, Ctrl+C'
const cases = {
  'new terminal, sleep, Ctrl+C': (s) => key(s, 'sleep 6', C),
  'shell after an AI, sleep, Ctrl+C': (s) => key(s, 'sleep 6', C, { after: true }),
  'node, Ctrl+C': (s) => key(s, `'${process.execPath}' -e "setTimeout(()=>{},6000)"`, C),
  ...(PY ? { 'python, Ctrl+C': (s) => key(s, PY, C) } : {}),
  'a pipe, Ctrl+C': (s) => key(s, 'sleep 6 | cat', C),
  'a script of sh, Ctrl+C': (s) => key(s, "/bin/sh -c 'sleep 6; sleep 6'", C),
  'sleep, Ctrl+\\': (s) => key(s, 'sleep 6', '\x1c'),
  'sleep, Ctrl+Z': (s) => key(s, 'sleep 6', '\x1a'),
  [EDITING]: editing,
  'Ctrl+C Ctrl+Z Ctrl+\\ to a program that reads keys': raw,
  'Ctrl+C to a program with a handler of its own': handler,
  'left after TERM': (s) => close(s, 'TERM'),
  'left after HUP': (s) => close(s, 'HUP'),
  'left after KILL of the wrapper': (s) => close(s, 'KILL'),
  'left after the end of the input': (s) => close(s, 'stdin'),
  'processes at the prompt': tree,
}

;(async () => {
  const result = { label, system: `${os.platform()} ${os.release()}`, shells: {} }
  for (const shell of shells) {
    let version = ''
    try { version = execFileSync(shell, ['--version'], { encoding: 'utf8' }).split('\n')[0] } catch {}
    const rows = (result.shells[shell] = { version })
    for (const [name, run] of Object.entries(label === 'plain' ? { [EDITING]: editing } : cases)) {
      try { rows[name] = await run(shell) } catch (error) { rows[name] = 'ERROR ' + error.message }
      console.log(`${label} | ${shell} | ${name} | ${JSON.stringify(rows[name])}`)
    }
  }
  fs.writeFileSync(out, JSON.stringify(result, null, 2))
  process.exit(0)
})()
