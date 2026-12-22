import { Notice, type TFile } from 'obsidian'
import { CLI_EXIT_MARKER } from '@/features/ai-task/services/cliExit'
import { startGoalSession, startProjectSession } from '@/features/goal/goalSession'
import { findSessionProposal, writtenRecordPath } from '@/features/goal/proposal/ProposalInbox'
import { resumeSessionTask } from '@/features/goal/resumeSessionTask'
import { VAULT, frontmatterOf, harness } from './sessionTaskHarness'

jest.mock('obsidian', () => ({
  ...jest.requireActual('obsidian'),
  FileSystemAdapter: class {},
}))

/**
 * After the AI's CLI ends, its terminal goes on as a shell. The person can
 * continue the conversation there by hand (`claude --resume`), and the AI
 * still writes the proposal file it was told about at the start.
 */

const NOTE = '---\nstatus: doing\n---\n\n## Purpose\n\nMy purpose\n\n## Success line\n\nMy result\n'
const RULES = '---\ntype: guide\n---\n\nMy rules\n'
const GOAL_A = { tasks: [{ name: 'Task A' }], update: { purpose: 'Purpose A' } }
const PROJECT_A = { tasks: [{ name: 'Task A' }], update: { content: 'Body A', instructions: 'Rules A' } }
const B = { tasks: [{ name: 'Task B' }] }
const LEFTOVER = 'earlier proposal is still not applied'

const POLL = 1500

const wait = (ms: number) => jest.advanceTimersByTimeAsync(ms)
const told = (text: string) => (Notice as unknown as jest.Mock).mock.calls.filter(([message]) => String(message).includes(text)).length
const review = () => document.querySelector<HTMLElement>('.taskchute-proposal-confirm')
const fields = () => Array.from(review()?.querySelectorAll<HTMLElement>('input') ?? [], input => input.dataset.field)
const press = async (selector: string) => {
  document.querySelector<HTMLElement>(selector)!.click()
  await wait(0)
}
const closeReview = () => press('.modal-close-button')
const cancelReview = () => press('.taskchute-proposal-confirm button:not(.mod-cta)')
const save = async (...keys: string[]) => {
  for (const key of keys) await press(`.taskchute-proposal-confirm [data-field="${key}"]`)
  await press('.taskchute-proposal-confirm button.mod-cta')
}

let running: ReturnType<typeof harness> | undefined
type Session = Awaited<ReturnType<typeof session>>

/** A session with the real run manager and watch, over a fake terminal and an in-memory disk. */
async function session(kind: 'goal' | 'project') {
  let prompt: string | null = null
  const h = (running = harness({ cliExit: true, conversation: () => prompt }))
  const target = kind === 'goal' ? h.goal : h.project
  const inbox = new Map<string, { text: string; mtime: number }>()
  const unload: (() => void)[] = []
  let reads: string[] = []
  let writes = 0
  h.files.get(target.path)!.content = NOTE
  const { vault, fileManager } = h.plugin.app
  const fileAt = vault.getAbstractFileByPath
  Object.assign(vault.adapter, {
    exists: async (path: string) => path.endsWith('inbox') || inbox.has(path) || h.files.has(path),
    stat: async (path: string) => inbox.get(path) ?? null,
    read: async (path: string) => {
      reads.push(path)
      const text = inbox.get(path)?.text ?? h.files.get(path)?.content
      if (text === undefined) throw new Error('ENOENT ' + path)
      return text
    },
    write: async (path: string, text: string) => void inbox.set(path, { text, mtime: ++writes }),
    remove: async (path: string) => void inbox.delete(path),
  })
  Object.assign(vault, {
    getAbstractFileByPath: (path: string) => path === 'Goals' || path === 'Projects'
      ? { path, children: [...h.files.values()].map(({ file }) => file).filter(file => file.path.startsWith(path + '/')) }
      : fileAt(path),
    createFolder: async () => undefined,
    process: async (file: TFile, change: (text: string) => string) => {
      const entry = h.files.get(file.path)!
      return (entry.content = change(entry.content))
    },
  })
  Object.assign(fileManager, {
    processFrontMatter: async (file: TFile, change: (frontmatter: Record<string, unknown>) => void) => {
      const entry = h.files.get(file.path)!
      const frontmatter = frontmatterOf(entry.content)
      change(frontmatter)
      const lines = Object.entries(frontmatter).map(([key, value]) => `${key}: ${JSON.stringify(value)}\n`)
      entry.content = `---\n${lines.join('')}---\n${entry.content.replace(/^---\n[\s\S]*?\n---\n/, '')}`
    },
  })
  Object.assign(h.plugin.app.workspace, {
    getLeaf: () => ({ openFile: async () => undefined }),
    createLeafBySplit: () => ({ openFile: async () => undefined }),
  })
  h.plugin.register = ((callback: () => void) => void unload.push(callback)) as never
  const started = kind === 'goal'
    ? await startGoalSession(h.plugin as never, h.goal, 'advance')
    : await startProjectSession(h.plugin as never, h.project, { mode: 'advance', goal: null, existingTasks: [] })
  expect(started).toEqual(expect.any(String))
  prompt = h.start.mock.calls[0][0].prompt
  const { proposalPath } = findSessionProposal(prompt)!
  const rules = [...h.files.values()].find(({ file }) => file.path.endsWith('AGENTS.md'))
  if (rules) rules.content = RULES
  await wait(3000)
  const last = () => h.start.mock.calls.length - 1
  return {
    /** The AI writes its proposal file, from whichever terminal the conversation is open in. */
    propose: (parts: object) => {
      const text = JSON.stringify({ version: 1, target: { kind, name: target.basename }, tasks: [], ...parts })
      inbox.set(proposalPath, { text, mtime: ++writes })
    },
    /** The CLI ends and its terminal goes on as a shell. */
    endCli: async (settle = 3000) => {
      h.cliExitFiles.set(h.start.mock.calls[last()][0].envPatch!.TASKCHUTE_AI_CLI_EXIT_FILE!, `0 ${Math.floor(Date.now() / 1000)}\n`)
      h.print(last(), `bye\r\n${CLI_EXIT_MARKER}$ `)
      await wait(settle)
    },
    closeTerminal: async () => {
      h.exit(last(), { status: 'succeeded', exitCode: 0, signal: null })
      await wait(POLL)
    },
    unloadPlugin: () => unload.splice(0).forEach(callback => callback()),
    /** A new window has nothing in memory: only what is on disk is left. */
    openObsidian: () => { h.plugin.app = { ...h.plugin.app } },
    resume: () => resumeSessionTask(h.plugin as never, {
      host: 'claude', id: '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b', path: '/x.jsonl', cwd: VAULT, title: 'Session', archived: false, updatedAt: 1,
    }),
    tasks: () => h.taskNotes().map(({ file }) => file.basename).filter(name => name.startsWith('Task ')),
    note: () => h.files.get(target.path)!.content,
    edit: (from: string, to: string) => {
      const entry = h.files.get(target.path)!
      entry.content = entry.content.replace(from, to)
    },
    rules: () => rules!.content,
    left: () => inbox.has(proposalPath),
    record: (text?: string) => {
      if (text !== undefined) inbox.set(writtenRecordPath(proposalPath), { text, mtime: ++writes })
      return inbox.get(writtenRecordPath(proposalPath))?.text
    },
    /** How many times the proposal file is read in the next `ms`. */
    readsDuring: async (ms: number) => {
      reads = []
      await wait(ms)
      return reads.filter(path => path === proposalPath).length
    },
  }
}

/** The CLI has ended, and the conversation goes on in the shell. */
async function inShell(kind: 'goal' | 'project') {
  const s = await session(kind)
  await s.endCli()
  return s
}

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-12-22T03:00:00Z') })
  ;(Notice as unknown as jest.Mock).mockClear()
})
afterEach(() => {
  running?.manager.dispose()
  document.body.replaceChildren()
  jest.restoreAllMocks()
  jest.useRealTimers()
})

describe('a proposal from the shell after the CLI ended', () => {
  test('of a goal is written at once, and said so', async () => {
    const s = await inShell('goal')
    s.propose(GOAL_A)
    await wait(3000)
    expect(s.tasks()).toEqual(['Task A'])
    expect(s.note()).toContain('Purpose A')
    expect(told('Applied 2.')).toBe(1)
    expect(s.left()).toBe(false)
  })

  test('of a project asks about its note and instructions, and only what is selected and saved changes', async () => {
    const s = await inShell('project')
    const before = s.note()
    s.propose(PROJECT_A)
    await wait(36_000)
    expect(s.tasks()).toEqual(['Task A'])
    expect(fields()).toEqual(['content', 'instructions'])
    expect(s.note()).toBe(before)
    expect(s.rules()).toBe(RULES)
    await save('content')
    expect(s.note()).toContain('Body A')
    expect(s.rules()).toBe(RULES)
  })

  test('is followed by another one, and both are written', async () => {
    const s = await inShell('goal')
    s.propose(GOAL_A)
    await wait(5000)
    s.propose(B)
    await wait(3000)
    expect(s.tasks()).toEqual(['Task A', 'Task B'])
    expect(s.note()).toContain('Purpose A')
  })

  test('is written at the next look when the record of what was written could not be read just once', async () => {
    const s = await inShell('goal')
    s.record('["task:')
    s.propose(GOAL_A)
    await wait(POLL)
    expect(s.tasks()).toEqual([])
    s.record('[]')
    await wait(POLL)
    expect(s.tasks()).toEqual(['Task A'])
    expect(told('Could not read')).toBe(0)
  })
})

test.each([
  ['the terminal is closed in the shell', async (s: Session) => { await s.endCli(); await s.closeTerminal() }],
  ['the terminal is closed while the CLI runs', (s: Session) => s.closeTerminal()],
  ['the plugin unloads while the CLI runs', async (s: Session) => s.unloadPlugin()],
  ['the plugin unloads in the shell', async (s: Session) => { await s.endCli(); s.unloadPlugin() }],
])('a proposal is not taken any more once %s', async (_, close) => {
  const s = await session('goal')
  s.propose(GOAL_A)
  await wait(3000)
  expect(s.tasks()).toEqual(['Task A'])
  await close(s)
  s.propose(B)
  expect(await s.readsDuring(30_000)).toBe(0)
  expect(s.tasks()).toEqual(['Task A'])
  expect(s.left()).toBe(true)
})

test('a review open when the CLI ends closes unsaved and never comes back by itself, and the next proposal is still taken', async () => {
  const s = await session('project')
  const before = s.note()
  s.propose(PROJECT_A)
  await wait(3000)
  expect(fields()).toEqual(['content', 'instructions'])
  await s.endCli()
  await wait(30_000)
  expect(review()).toBeNull()
  expect(told('not saved')).toBe(1)
  s.propose(B)
  await wait(3000)
  expect(s.tasks()).toEqual(['Task A', 'Task B'])
  expect(review()).toBeNull()
  expect(s.note()).toBe(before)
  expect(s.rules()).toBe(RULES)
})

test('the proposal of a review the CLI ended can be sent again at once from the shell', async () => {
  const s = await session('project')
  s.propose(PROJECT_A)
  await wait(3000)
  await s.endCli(0)
  while (review()) await wait(100)
  s.propose(PROJECT_A)
  await wait(3000)
  expect(fields()).toEqual(['content', 'instructions'])
  expect(s.tasks()).toEqual(['Task A'])
})

describe('a conversation opened again', () => {
  test.each(['another terminal', 'a closed review'])('says that a proposal is left, without writing it: %s', async from => {
    const s = await inShell('project')
    const before = s.note()
    if (from === 'a closed review') {
      s.propose(PROJECT_A)
      await wait(3000)
      await closeReview()
    }
    await s.closeTerminal()
    if (from === 'another terminal') s.propose(PROJECT_A)
    const tasks = s.tasks()
    expect(await s.resume()).toEqual(expect.any(String))
    await wait(3000)
    expect(told(LEFTOVER)).toBe(1)
    s.propose(B)
    await wait(3000)
    expect(s.tasks()).toEqual([...tasks, 'Task B'])
    expect(review()).toBeNull()
    expect(s.note()).toBe(before)
    expect(s.rules()).toBe(RULES)
  })

  test.each([
    ['cancelled', cancelReview, false],
    ['partly saved, the rest left out', () => save('content'), true],
    ['saved', () => save('content', 'instructions'), false],
  ] as const)('says nothing about a proposal already decided: %s', async (_, decide, left) => {
    const s = await inShell('project')
    s.propose(PROJECT_A)
    await wait(3000)
    await decide()
    await s.closeTerminal()
    expect(s.left()).toBe(left)
    await s.resume()
    await wait(3000)
    expect(told(LEFTOVER)).toBe(0)
  })

  test('says nothing about a proposal that was written and then sent again from another terminal', async () => {
    const s = await inShell('goal')
    s.propose(GOAL_A)
    await wait(3000)
    await s.closeTerminal()
    s.propose(GOAL_A)
    await s.resume()
    await wait(3000)
    expect(told(LEFTOVER)).toBe(0)
  })

  test('still opens when the record of what was written cannot be read', async () => {
    const s = await inShell('goal')
    await s.closeTerminal()
    s.propose(GOAL_A)
    s.record('["task:')
    expect(await s.resume()).toEqual(expect.any(String))
    await wait(3000)
    expect(told(LEFTOVER)).toBe(1)
    expect(s.tasks()).toEqual([])
    expect(s.record()).toBe('["task:')
  })
})

test.each(['in the same shell', 'after resuming', 'after Obsidian opened again'])('the same proposal sent again is written only once: %s', async when => {
  const s = await inShell('goal')
  s.propose(GOAL_A)
  await wait(3000)
  expect(s.tasks()).toEqual(['Task A'])
  s.edit('Purpose A', 'Edited by hand')
  if (when === 'after Obsidian opened again') {
    await s.closeTerminal()
    s.unloadPlugin()
    s.openObsidian()
  }
  if (when !== 'in the same shell') await s.resume()
  s.propose(GOAL_A)
  await wait(5000)
  expect(s.tasks()).toEqual(['Task A'])
  expect(s.note()).toContain('Edited by hand')
  expect(told('Applied')).toBe(1)
  expect(s.left()).toBe(false)
})

test.each([
  ['from the shell', async (s: Session) => { await s.endCli(); await s.resume() }],
  ['just as the CLI ends', async (s: Session) => { await s.endCli(0); await s.resume() }],
  ['twice', async (s: Session) => { await s.endCli(); await s.resume(); await s.endCli(0); await s.resume() }],
] as const)('a conversation resumed %s is watched once: one look at a time, one review', async (_, resume) => {
  const s = await session('project')
  s.propose(B)
  await wait(3000)
  await resume(s)
  await wait(3000)
  s.propose(PROJECT_A)
  await wait(3000)
  expect(fields()).toEqual(['content', 'instructions'])
  expect(await s.readsDuring(15_000)).toBe(10)
  await closeReview()
  await wait(5000)
  expect(review()).toBeNull()
  expect(told('not saved')).toBe(1)
  expect(s.tasks()).toEqual(['Task B', 'Task A'])
})
