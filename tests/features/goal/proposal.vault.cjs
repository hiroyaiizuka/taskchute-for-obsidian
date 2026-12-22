const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createHash } = require('node:crypto')
const { TFile } = require('obsidian')
const { watchSessionProposals } = require('@/features/goal/goalSession')
const { parseAiProposal } = require('@/features/goal/proposal/AiProposal')

const graph = process.env.PROPOSAL_DUMP && fs.readFileSync(process.env.PROPOSAL_DUMP, 'utf8').split(/^State \d+:$/m).slice(1).map(block =>
  Object.fromEntries([...block.matchAll(/^\/\\ (\w+) = (.+)$/gm)].map(([, name, value]) =>
    [name, JSON.parse(value === 'TRUE' || value === 'FALSE' ? value.toLowerCase() : value)],
  )),
)

const sha256 = value => createHash('sha256').update(value).digest('hex')

// Name every line of .retry. An unknown line stays visible, so a comparison with the expected items fails.
function waiting(marks, source) {
  if (marks === null) return null
  const { proposal } = parseAiProposal(source)
  const items = [
    ...Object.keys(proposal.update ?? {}), ...proposal.tasks.map(task => 'task:' + task.name),
    ...proposal.goals.map(goal => 'goal:' + goal.name), ...proposal.log.map(line => 'log:' + line.date + ' ' + line.text),
  ]
  const names = new Map([source, JSON.stringify(proposal)].flatMap(revision =>
    items.map(item => [sha256(JSON.stringify([sha256(revision), item])), item]),
  ))
  return marks.split('\n').map(mark => names.get(mark) ?? 'unknown ' + mark).sort()
}

function matchState(state, pc, origin, attempted) {
  // .retry also names items nobody has tried or decided yet. The model only marks a failed Later.
  const later = state.tasks.includes('Later.md') ? 'done' : attempted ? 'failed' : 'pending'
  const observed = {
    pc, origin, file: state.source !== null, retry: later === 'failed' && !!state.retry?.includes('task:Later'), later,
    body: state.note.trim().split('\n').at(-1).toLowerCase(),
    copies: state.tasks.filter(name => name.startsWith('Once')).length,
    recorded: origin === 'none' ? state.keys.some(key => key.startsWith('update:content:')) : state.keys.includes('task:once'),
  }
  expect(graph).toContainEqual(expect.objectContaining(observed))
  process.stdout.write('Receipts state ' + JSON.stringify(observed) + '\n')
}

const inbox = '.taskchute/inbox/proposal-tc-task-1-123-abcde.json'
const record = inbox.replace('.json', '.written.json')
const retry = inbox + '.retry'
const rules = 'AI/Site/AGENTS.md'
const header = '---\nstatus: todo\nai_instructions: "[[AI/Site/AGENTS]]"\n---\n\n'
const poll = () => jest.advanceTimersByTimeAsync(1600)
const tick = () => jest.advanceTimersByTimeAsync(0)
const project = (names, update) => JSON.stringify({
  version: 1, target: { kind: 'project', name: 'Site' }, tasks: names.map(name => ({ name })), update,
})

beforeEach(() => jest.useFakeTimers())
afterEach(() => {
  jest.clearAllTimers()
  jest.useRealTimers()
  document.body.replaceChildren()
})

function fixture(text) {
  const root = fs.mkdtempSync(path.join(os.homedir(), 'proposal-'))
  let mtime = Date.now() - 100
  const file = p => path.join(root, p)
  const exists = p => fs.existsSync(file(p))
  const read = p => exists(p) ? fs.readFileSync(file(p), 'utf8') : null
  const write = (p, value) => {
    fs.mkdirSync(path.dirname(file(p)), { recursive: true })
    fs.writeFileSync(file(p), value)
    if (p === inbox) mtime++
  }
  const remove = p => fs.unlinkSync(file(p))
  const kind = JSON.parse(text).target.kind
  const folder = kind === 'goal' ? 'Goals' : 'Projects'
  const note = folder + '/Site.md'
  const files = new Map()
  function index(p) {
    const entry = Object.assign(new TFile(), {
      path: p, basename: path.basename(p, '.md'), extension: 'md', stat: { mtime: Date.now() - 1000 },
    })
    files.set(p, entry)
    return entry
  }
  const target = index(note)
  const agents = index(rules)
  write(inbox, text)
  write(note, header + (kind === 'goal' ? '## Purpose\n\nOriginal\n' : 'Original\n'))
  write(rules, 'Original rules\n')
  fs.mkdirSync(file('Tasks'))
  const attempts = []
  const fail = []
  const adapter = {
    exists: async p => exists(p),
    read: async p => fs.readFileSync(file(p), 'utf8'),
    write: async (p, data) => write(p, data),
    remove: async p => remove(p),
    stat: async () => ({ type: 'file', mtime }),
    list: async p => ({ files: fs.readdirSync(file(p)).map(name => p + '/' + name) }),
  }
  const vault = {
    adapter,
    getAbstractFileByPath: p => p === folder ? { children: [target] } : files.get(p) ?? null,
    read: async f => adapter.read(f.path),
    process: async (f, change) => write(f.path, change(read(f.path))),
    create: async (p, data) => {
      attempts.push(p)
      if (fail[0] === p) {
        fail.shift()
        throw Error('before task creation')
      }
      fs.writeFileSync(file(p), data, { flag: 'wx' })
      return index(p)
    },
  }
  const manager = { getRun: () => ({ status: 'running' }) }
  const host = {
    app: {
      vault, metadataCache: { getFirstLinkpathDest: () => agents, fileToLinktext: () => 'Site' },
      workspace: { getLeavesOfType: () => [], getLeaf: () => ({ openFile: async () => {} }) },
    },
    aiTaskManager: manager, _notify: jest.fn(),
    pathManager: { getProjectFolderPath: () => 'Projects', getTaskFolderPath: () => 'Tasks' },
    settings: { goalsFolder: 'Goals' },
  }
  const reload = () => { host.app = { ...host.app } }
  function live(previous, watch = watchSessionProposals) {
    let stop
    const plugin = { ...host, register: fn => { stop = fn } }
    watch(plugin, manager, 'run', inbox, target, kind, 'tree', previous, mtime)
    expect(stop).toBeDefined()
    return stop
  }
  function snapshot(pc, origin = 'none') {
    const tasks = fs.readdirSync(file('Tasks')).sort()
    for (const name of tasks) expect(read('Tasks/' + name)).toContain(kind + ': "[[Site]]"')
    const state = {
      tasks, keys: JSON.parse(read(record) ?? '[]').sort(), source: read(inbox), retry: waiting(read(retry), read(inbox) ?? text),
      note: read(note), rules: read(rules),
    }
    process.stdout.write('Proposal readback ' + JSON.stringify(state) + '\n')
    if (pc && graph) matchState(state, pc, origin, attempts.includes('Tasks/Later.md'))
    return state
  }
  return { host, attempts, fail, reload, live, note, read, write, remove, snapshot }
}

async function approve(...fields) {
  const modal = document.querySelector('.taskchute-proposal-confirm')
  expect(modal).toBeTruthy()
  for (const field of fields) {
    const input = modal.querySelector('[data-field="' + field + '"]')
    expect(input.disabled).toBe(false)
    input.click()
  }
  const save = modal.querySelector('button.mod-cta')
  expect(save.disabled).toBe(false)
  save.click()
  await tick()
}

module.exports = { fixture, inbox, rules, header, project, poll, tick, approve }
