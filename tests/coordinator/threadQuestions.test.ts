import { createHash } from 'node:crypto'
import { parse, stringify } from 'yaml'
import { ThreadQuestionStore } from '@/features/coordinator/threadQuestions'
import { BotVault } from '@tests/features/bot/botVault'

const folder = 'TaskChute/AI/Items'
const owner = { taskId: 'tc-task-1', runId: 'ai-run-1735000000000-1-deadbeef' }
const options = ['保留', '決定: "A" #1 \\ $&']
const createdAt = '2026-12-10T03:04:05Z'

function item(source = owner, question = 'どれにしますか？') {
  const dedupeKey = JSON.stringify(['question', 'task', source.taskId, source.runId, question])
  const itemId = 'q-' + createHash('sha256').update(dedupeKey).digest('hex')
  return { schemaVersion: 1, kind: 'question', status: 'needs_you', createdAt, itemId, dedupeKey,
    ...source, question, options, recommend: options[0] }
}

function note(fields: object, eol = '\n') {
  const yaml = stringify(fields, null, { lineWidth: 0, nullStr: '', aliasDuplicateObjects: false })
  return `---\n${yaml}# keep\n---\n本文\nstatus: needs_you\n---\n`.replace(/\n/g, eol)
}

const original = item()
const path = `${folder}/${original.itemId}.md`

function setup(text = note(original)) {
  const vault = new BotVault()
  const file = vault.add(path, text)
  const store = new ThreadQuestionStore(vault.app.vault)
  return { vault, file, store }
}

test('reads only direct task questions for confirmed pairs, with or without an old project name', async () => {
  const { vault, store } = setup()
  const second = item(owner, 'もう一問')
  const other = { ...owner, runId: 'ai-run-other' }
  for (const entry of [second, item(other), item({ ...owner, taskId: 'tc-task-other' })]) {
    vault.add(`${folder}/${entry.itemId}.md`, note({ ...entry, project: 'old.md', recommend: undefined }))
  }
  vault.add(`${folder}/nested/${original.itemId}.md`, note(original))
  vault.add(`${folder}/copy.md`, note(original))
  vault.add(`${folder}/q-${'a'.repeat(64)}.md`, note(original))
  expect(await store.read([])).toEqual([])
  expect(await store.read([owner, { ...owner, taskId: 'tc-task-other' }])).toEqual([])
  const questions = await store.read([owner])
  expect(questions).toHaveLength(2)
  expect(questions).toEqual(expect.arrayContaining([
    expect.objectContaining({ ...owner, itemId: original.itemId, question: original.question, options, recommend: options[0] }),
    expect.objectContaining({ ...owner, itemId: second.itemId, question: second.question }),
  ]))
  expect(await store.read([owner, other])).toHaveLength(3)
})

test.each([
  { ...owner, taskId: 'tc-task-../x' },
  { ...owner, runId: 'ai-run-X' },
  { ...owner, runId: 'ai-run-' + 'x'.repeat(122) },
])('rejects an invalid source even if the note and digest agree with it', async (source) => {
  const vault = new BotVault()
  const entry = item(source)
  vault.add(`${folder}/${entry.itemId}.md`, note(entry))
  expect(await new ThreadQuestionStore(vault.app.vault).read([source])).toEqual([])
})

test.each([
  { schemaVersion: '1' }, { kind: 'card' }, { bot: 'agent' }, { bot: null }, { to: null },
  { operationId: 'op' }, { sessionId: 'id' }, { cliOptions: [] }, { itemId: 'q-wrong' },
  { dedupeKey: 'wrong' }, { question: '別の質問' }, { createdAt: '2026-02-30T00:00:00Z' },
  { status: 'done' }, { status: 'canceled' }, { answer: null }, { answeredAt: createdAt }, { answeredVia: 'ui' },
  { options: [options[0]] }, { options: [options[0], 2] }, { options: [options[0], '  '] },
  { options: [options[0], 'a\tb'] }, { recommend: 'missing' },
])('excludes a mismatched or nonpending note %j', async (change) => {
  const { store } = setup(note({ ...original, ...change }))
  expect(await store.read([owner])).toEqual([])
})

test.each(['\n', '\r\n'])('writes the selected value once and preserves all other bytes with %j', async (eol) => {
  const before = '\uFEFF' + note({ ...original, extra: { flag: true, items: ['one', 'two'] } }, eol)
  const { vault, store } = setup(before)
  const [shown] = await store.read([owner])
  const results = await Promise.all([store.answer(owner, shown, options[1]), store.answer(owner, shown, options[0])])
  expect(results).toEqual(['saved', 'stale'])
  const saved = vault.text(path)
  const fields = parse(saved.split('---')[1]) as Record<string, unknown>
  expect(fields).toMatchObject({ ...original, status: 'done', answer: options[1], answeredVia: 'ui' })
  expect(new Date(String(fields.answeredAt)).toISOString()).toBe(fields.answeredAt)
  expect(saved.replace(/^(?:answer|answeredAt|answeredVia): .*\r?\n/gm, '').replace('status: done', 'status: needs_you')).toBe(before)
  expect(await store.read([owner])).toEqual([])
})

test('rejects a different thread, a fabricated question or a value outside the options', async () => {
  const { store, vault } = setup()
  const [shown] = await store.read([owner])
  expect(await store.answer({ ...owner, runId: 'ai-run-other' }, shown, options[0])).toBe('stale')
  expect(await store.answer({ ...owner, taskId: 'tc-task-other' }, shown, options[0])).toBe('stale')
  expect(await store.answer(owner, { ...shown }, options[0])).toBe('stale')
  expect(await store.answer(owner, shown, 'other')).toBe('invalid')
  expect(vault.text(path)).toBe(note(original))
})

test.each([
  ['body', note(original) + 'changed'],
  ['choices', note({ ...original, options: [...options].reverse() })],
  ['other device', note({ ...original, status: 'done', answer: options[0], answeredVia: 'ui', answeredAt: createdAt })],
  ['cancellation', note({ ...original, status: 'canceled' })],
])('keeps a change to %s arriving inside process, even with unchanged file metadata', async (_, changed) => {
  const { vault, store } = setup()
  const [shown] = await store.read([owner])
  const process = vault.app.vault.process
  jest.spyOn(vault.app.vault, 'process').mockImplementationOnce((file, edit) => {
    vault.texts.set(path, changed)
    return process(file, edit)
  })
  expect(await store.answer(owner, shown, options[1])).toBe('stale')
  expect(vault.text(path)).toBe(changed)
})

test('rejects an identical replacement at the same path during process', async () => {
  const { vault, file, store } = setup()
  const [shown] = await store.read([owner])
  const process = vault.app.vault.process
  jest.spyOn(vault.app.vault, 'process').mockImplementationOnce(async (_, edit) => {
    await vault.app.fileManager.trashFile(file)
    const replacement = vault.add(path, note(original))
    replacement.stat = file.stat
    return process(replacement, edit)
  })
  expect(await store.answer(owner, shown, options[0])).toBe('stale')
  expect(vault.text(path)).toBe(note(original))
})

test('separate displays cannot answer the same question twice', async () => {
  const { vault, store } = setup()
  const other = new ThreadQuestionStore(vault.app.vault)
  const [first] = await store.read([owner])
  const [second] = await other.read([owner])
  expect(await store.answer(owner, first, options[0])).toBe('saved')
  const after = vault.text(path)
  expect(await other.answer(owner, second, options[1])).toBe('stale')
  expect(vault.text(path)).toBe(after)
})

test('question fields in the body after an empty header do not count', async () => {
  const { store } = setup('---\n' + note(original))
  expect(await store.read([owner])).toEqual([])
})

test('malformed YAML is skipped and a vault error is reported without its contents', async () => {
  const { vault, store } = setup('---\nstatus: needs_you\nsecret: [private text\n---\n')
  expect(await store.read([owner])).toEqual([])
  jest.spyOn(vault.app.vault, 'read').mockRejectedValueOnce(new Error('private text'))
  await expect(store.read([owner])).rejects.toThrow(/^Could not read thread questions$/)
})

test('a failed save exposes no note or error text and a fresh read can retry', async () => {
  const { vault, store } = setup()
  const [shown] = await store.read([owner])
  jest.spyOn(vault.app.vault, 'process').mockRejectedValueOnce(new Error('private text'))
  expect(await store.answer(owner, shown, options[0])).toBe('failed')
  expect(vault.text(path)).toBe(note(original))
  const [fresh] = await store.read([owner])
  expect(await store.answer(owner, fresh, options[1])).toBe('saved')
})

test('a lost write is detected by reading back, without repeating the write', async () => {
  const { vault, store } = setup()
  const [shown] = await store.read([owner])
  jest.spyOn(vault.app.vault, 'process').mockImplementationOnce(async (_, edit) => edit(vault.text(path)))
  expect(await store.answer(owner, shown, options[0])).toBe('failed')
  expect(vault.text(path)).toBe(note(original))
})
