import { TFile, TFolder, type Vault } from 'obsidian'
import type { TaskChutePluginLike } from '@/types'
import { isWaiting, WaitingCount } from '@/features/command-center/waiting'
import { stringify } from 'yaml'

const question = {
  schemaVersion: 1, itemId: 'q-7a', kind: 'question', status: 'needs_you',
  createdAt: '2026-12-21T00:00:00Z', dedupeKey: 'opaque',
  question: '動画の一覧はどの形式で作りますか？',
  options: ['CSV（タイトル,再生数）', 'Markdown の表'],
  taskId: 'tc-task-abc12345', runId: 'ai-run-42',
  project: 'TaskChute/Projects/YouTube の企画.md', recommend: 'Markdown の表',
}
const note = (changes: Record<string, unknown>) =>
  '---\n' + stringify({ ...question, ...changes }) + '---\nBody'

test('one question with two options, from a task or bot, with or without project and recommendation', () => {
  expect(isWaiting('q-7a', note({}))).toBe(true)
  expect(isWaiting('q-7a', note({ taskId: undefined, bot: 'manager', project: undefined, recommend: undefined }))).toBe(true)
})

test('cards leave the badge immediately on answer', () => {
  const card = { itemId: 'c-a', kind: 'card', bot: 'manager', taskId: undefined, runId: undefined,
    project: undefined, recommend: undefined }
  expect(isWaiting('c-a', note(card))).toBe(true)
  expect(isWaiting('c-a', note({ ...card, status: 'in_progress' }))).toBe(false)
})

test.each([
  { status: 'done' }, { status: 'canceled' }, { status: 'waiting' }, { kind: 'approval' },
  { runId: undefined }, { taskId: undefined }, { bot: 'manager' }, { schemaVersion: 2 },
  { createdAt: 'invalid' }, { options: ['only'] }, { options: ['one', null] }, { recommend: 'other' }, { recommend: 1 },
  { itemId: 'q-other' }, { question: ' ' }, { dedupeKey: undefined },
])('ignores inactive or malformed notes %j', (changes) => {
  expect(isWaiting('q-7a', note(changes))).toBe(false)
})

test('IDs are file-safe and the payload must be frontmatter', () => {
  for (const itemId of ['bad', 'q-UPPER', 'q-' + '1'.repeat(127)]) {
    expect(isWaiting(itemId, note({ itemId }))).toBe(false)
  }
  expect(isWaiting('q-7a', 'body\n' + note({}))).toBe(false)
  expect(isWaiting('q-7a', '---\noptions: [\n---')).toBe(false)
})

test('two screens share updates during a read, same-file retries, moves and removal', async () => {
  const path = 'Work/TaskChute/AI/Items'
  const folder = Object.assign(Object.create(TFolder.prototype) as TFolder, { children: [] as TFile[] })
  const one = Object.assign(new TFile(), { basename: 'q-7a' })
  const two = Object.assign(new TFile(), { basename: 'q-7b' })
  const files = new Map<TFile, string>()
  const vault = {
    getAbstractFileByPath: (name: string) => name === path ? folder : null,
    read: async (file: TFile) => {
      const data = files.get(file)
      if (!data) throw new Error('unreadable')
      return data
    },
  } as unknown as Vault
  const count = new WaitingCount({
    app: { vault }, pathManager: { getAiLogsPath: () => 'Work/TaskChute/AI/Logs' },
  } as unknown as TaskChutePluginLike)
  const today = jest.fn()
  const tree = jest.fn()
  const off = count.subscribe(today)
  count.subscribe(tree)
  const check = async (expected: number) => {
    count.changed(path + '/q-7a.md')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(tree).toHaveBeenLastCalledWith(expected)
    expect(today).toHaveBeenLastCalledWith(expected)
  }
  await check(0)
  folder.children.push(one)
  files.set(one, note({}))
  await check(1)
  await check(1)
  folder.children.push(two)
  files.set(two, note({ itemId: 'q-7b', runId: 'ai-run-43' }))
  await check(2)
  files.set(one, note({ status: 'done', answer: question.options[1], answeredVia: 'ui', answeredAt: question.createdAt }))
  await check(1)
  files.set(two, note({ itemId: 'q-7b', runId: 'ai-run-43', status: 'canceled' }))
  await check(0)
  files.set(one, note({}))
  count.refresh()
  files.delete(one)
  await check(0)
  files.set(one, note({}))
  await check(1)
  off()
  folder.children.length = 0
  count.changed(path)
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(tree).toHaveBeenLastCalledWith(0)
  expect(today).toHaveBeenLastCalledWith(1)
})
