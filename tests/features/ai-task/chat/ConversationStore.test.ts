import { ConversationStore, type ConversationResult } from '@/features/ai-task/chat/ConversationStore'
import type { ConversationTarget } from '@/features/ai-task/chat/ConversationRecord'

function draft(text: string, needsImage = false) {
  return { text, needsImage }
}

function view(result: ConversationResult, status = 'editable') {
  expect(result.status).toBe(status)
  if (!('view' in result)) throw new Error(result.status)
  return result.view
}

function prepared(result: ConversationResult) {
  expect(result.status).toBe('prepared')
  if (result.status !== 'prepared') throw new Error(result.status)
  return result
}

function warning(result: ConversationResult) {
  expect(result.status).toBe('warnDuplicate')
  if (result.status !== 'warnDuplicate') throw new Error(result.status)
  return result
}

function device() {
  const data = new Map<string, string>()
  const vault = {}
  const storage = {
    loadLocalStorage(key: string): unknown {
      return JSON.parse(data.get(key) ?? 'null')
    },
    saveLocalStorage(key: string, value: unknown) {
      if (value === null) data.delete(key)
      else data.set(key, JSON.stringify(value))
    },
  }
  const target: Omit<ConversationTarget, 'chatId'> = {
    subjectId: 'project-1', path: 'One.md', role: 'center', host: 'claude', sessionId: null, history: 'h0',
  }
  const live = {
    deleted: false,
    resolve: (chatId: string) => live.deleted ? undefined : { ...target, chatId },
  }
  function open(isOpen = () => true, scope = vault) {
    return new ConversationStore(scope, { ...storage }, live.resolve, isOpen)
  }
  return { data, storage, target, live, open, first: open() }
}

function queued() {
  const fixture = device()
  const { first } = fixture
  const initial = view(first.reserve('project-1', draft('one')))
  const waiting = view(first.enqueue(initial))
  const rowId = waiting.rows[0].id
  const chatId = initial.target.chatId
  const receipt = { chatId, rowId, attempt: 1, sessionId: 's1', previousHistory: 'h0', history: 'h1' }
  return { ...fixture, waiting, rowId, chatId, receipt }
}

function twoRows() {
  const fixture = queued()
  const { first, waiting } = fixture
  const both = view(first.enqueue(view(first.edit(waiting, draft('two')))))
  return { ...fixture, both, secondId: both.rows[1].id }
}

test('a second first send waits for the first receipt across reopen and takeover', () => {
  const { first, both, rowId, secondId, target, open, chatId, receipt } = twoRows()
  const pending = prepared(first.prepare(both, rowId))
  expect(pending.take().status).toBe('send')
  const second = first.prepare(pending.view, secondId)
  expect(second.status === 'prepared' ? second.take().status : second.status).toBe('awaitingReceipt')
  first.close()
  const other = open()
  const reopened = view(other.open(chatId))
  expect(other.prepare(reopened, secondId).status).toBe('awaitingReceipt')
  const retry = warning(other.prepare(reopened, rowId))
  const last = open()
  const taken = view(last.takeOver(view(last.open(chatId), 'elsewhere')))
  expect(retry.confirm().status).toBe('stale')
  expect(last.prepare(taken, secondId).status).toBe('awaitingReceipt')
  Object.assign(target, { sessionId: 's1', history: 'h1' })
  const accepted = view(last.received(taken, receipt))
  expect(prepared(last.prepare(accepted, secondId)).take()).toMatchObject({
    status: 'send', target: { sessionId: 's1', chatId }, row: { text: 'two' },
  })
})

test('a handoff cannot be kept across an asynchronous wait or used to release a different row', async () => {
  const { first, both, rowId, secondId, chatId } = twoRows()
  const pending = prepared(first.prepare(both, rowId))
  await Promise.resolve()
  expect(pending.take().status).toBe('stale')
  const restored = view(first.open(chatId))
  expect(first.prepare(restored, secondId).status).toBe('awaitingReceipt')
  expect(first.prepare(restored, rowId).status).toBe('warnDuplicate')
})

test('after history advances the owner can review and accept the new history for the waiting row', () => {
  const { first, both, rowId, secondId, target, open, chatId, receipt } = twoRows()
  const pending = prepared(first.prepare(both, rowId))
  expect(pending.take().status).toBe('send')
  Object.assign(target, { sessionId: 's1', history: 'h1' })
  const accepted = view(first.received(pending.view, receipt))
  first.close()
  target.history = 'h2'
  const next = open()
  const changed = view(next.open(chatId), 'targetChanged')
  expect(changed).toEqual(accepted)
  expect(next.prepare(changed, secondId).status).toBe('stale')
  expect(open().open(chatId).status).toBe('elsewhere')
  const review = next.reviewHistory(changed, (from, to) => from === 'h1' && to === 'h2')
  if (review.status !== 'confirmHistory') throw new Error(review.status)
  expect(review.target).toEqual({ ...target, chatId })
  const aligned = view(review.confirm())
  expect(aligned.target.history).toBe('h2')
  expect(aligned.rows).toEqual(accepted.rows)
  expect(view(next.edit(aligned, draft('new'))).draft).toEqual(draft('new'))
})

test('an old host reservation blocks reuse until its owner confirms discarding the original record', () => {
  const { first, target, open } = device()
  const old = view(first.reserve('project-1', draft('private')))
  first.close()
  target.host = 'codex'
  const next = open()
  const changed = view(next.reserve('project-1', draft('different')), 'targetChanged')
  expect(changed).toEqual(old)
  expect(open().open(old.target.chatId).status).toBe('elsewhere')
  const discard = next.discard(changed, 'record')
  if (discard.status !== 'confirmDiscard') throw new Error(discard.status)
  expect(discard.original).toEqual(old)
  expect(discard.confirm().status).toBe('cleared')
  const fresh = view(next.reserve('project-1', draft('different')))
  expect(fresh.target.chatId).not.toBe(old.target.chatId)
  expect(fresh.draft?.text).toBe('different')
})

function changedHistory() {
  const fixture = device()
  const { first, target } = fixture
  Object.assign(target, { sessionId: 's1', history: 'h1' })
  const start = view(first.reserve('project-1', draft('picture', true), 'chat'))
  const queued = view(first.enqueue(start))
  const id = queued.rows[0].id
  const pending = prepared(first.prepare(queued, id, true))
  expect(pending.take().status).toBe('send')
  const written = view(first.edit(pending.view, draft('keep')))
  target.history = 'h2'
  const changed = view(first.open('chat'), 'targetChanged')
  expect(changed).toEqual(written)
  return { ...fixture, changed, id }
}

test('accepting newer history preserves image requirements, duplicate warning and draft', () => {
  const { first, changed, id } = changedHistory()
  expect(first.reviewHistory(changed, () => false).status).toBe('stale')
  const review = first.reviewHistory(changed, () => true)
  if (review.status !== 'confirmHistory') throw new Error(review.status)
  expect(first.prepare(changed, id, true).status).toBe('stale')
  const aligned = view(review.confirm())
  expect(review.confirm().status).toBe('stale')
  expect(aligned.draft).toEqual(draft('keep'))
  expect(aligned.rows).toEqual(changed.rows)
  expect(first.prepare(aligned, id).status).toBe('needsImage')
  const retry = warning(first.prepare(aligned, id, true))
  const next = view(first.edit(aligned, draft('another')))
  expect(retry.confirm().status).toBe('stale')
  const fresh = warning(first.prepare(next, id, true))
  expect(prepared(fresh.confirm()).take()).toMatchObject({
    status: 'send', row: { id, text: 'picture', attempt: 2 }, target: { history: 'h2' },
  })
})

test.each(['history', 'host', 'sessionId', 'role', 'subjectId', 'path', 'deleted', 'proof'])(
  'a change to %s during history confirmation invalidates consent', field => {
    const { first, target, changed, live, data } = changedHistory()
    const before = [...data]
    let advances = true
    const review = first.reviewHistory(changed, () => advances)
    if (review.status !== 'confirmHistory') throw new Error(review.status)
    if (field === 'deleted') live.deleted = true
    else if (field === 'proof') advances = false
    else Object.assign(target, { [field]: field === 'host' ? 'codex' : 'different' })
    expect(review.confirm().status).toBe('stale')
    expect([...data]).toEqual(before)
    expect(first.reviewHistory(changed, () => advances).status).toBe('stale')
  })

test.each(['host', 'subjectId', 'role', 'sessionId', 'deleted'])(
  'a changed %s allows copying or confirmed disposal but no transfer', field => {
    const { first, target, live, id } = changedHistory()
    if (field === 'deleted') live.deleted = true
    else Object.assign(target, { [field]: field === 'host' ? 'codex' : 'different' })
    const original = view(first.open('chat'), 'targetChanged')
    expect(first.reviewHistory(original, () => true).status).toBe('stale')
    expect(first.prepare(original, id, true).status).toBe('stale')
    expect(first.edit(original, draft('overwrite')).status).toBe('stale')
    const choice = first.discard(original, { rowId: id })
    if (choice.status !== 'confirmDiscard') throw new Error(choice.status)
    expect(choice.original.rows[0].text).toBe('picture')
    expect(choice.selection).toEqual({ rowId: id })
    const left = view(choice.confirm(), 'targetChanged')
    expect(left.target).toEqual(original.target)
    expect(left.rows).toEqual([])
    expect(left.draft).toEqual(draft('keep'))
    const all = first.discard(left, 'record')
    if (all.status !== 'confirmDiscard') throw new Error(all.status)
    expect(all.confirm().status).toBe('cleared')
    expect(first.open('chat').status).toBe('missing')
  })

test('a takeover cancels history and deletion prompts even before another edit', () => {
  const { first, changed, open } = changedHistory()
  const align = first.reviewHistory(changed, () => true)
  const remove = first.discard(changed, 'record')
  if (align.status !== 'confirmHistory' || remove.status !== 'confirmDiscard') throw new Error('missing prompt')
  const second = open()
  const other = view(second.open('chat'), 'elsewhere')
  expect(second.discard(other, 'record').status).toBe('stale')
  expect(second.reviewHistory(other, () => true).status).toBe('stale')
  view(second.takeOver(other), 'targetChanged')
  expect(align.confirm().status).toBe('stale')
  expect(remove.confirm().status).toBe('stale')
  expect(view(second.open('chat'), 'targetChanged')).toEqual(changed)
})

test('discard rechecks the displayed target and revision and never widens a row selection', () => {
  const { first, both, rowId, secondId, target, chatId } = twoRows()
  expect(first.discard(both, { rowId: 'missing' }).status).toBe('stale')
  const old = first.discard(both, 'record')
  if (old.status !== 'confirmDiscard') throw new Error(old.status)
  target.history = 'h1'
  expect(old.confirm().status).toBe('stale')
  target.history = 'h0'
  expect(old.confirm().status).toBe('stale')
  const prompt = first.discard(both, 'record')
  if (prompt.status !== 'confirmDiscard') throw new Error(prompt.status)
  const edited = view(first.edit(both, draft('third')))
  expect(prompt.confirm().status).toBe('stale')
  const pending = prepared(first.prepare(edited, rowId))
  expect(pending.take().status).toBe('send')
  const selection = { rowId }
  const row = first.discard(pending.view, selection)
  if (row.status !== 'confirmDiscard') throw new Error(row.status)
  selection.rowId = secondId
  const left = view(row.confirm())
  expect(left.rows).toEqual([both.rows[1]])
  expect(left.draft).toEqual(draft('third'))
  expect(view(first.open(chatId))).toEqual(left)
})

test('failed discard and history saves leave the original words and evidence intact', () => {
  const { first, open, changed, storage, id } = changedHistory()
  first.close()
  storage.saveLocalStorage = () => undefined
  const next = open()
  const current = () => view(next.open('chat'), 'targetChanged')
  const align = next.reviewHistory(current(), () => true)
  if (align.status !== 'confirmHistory') throw new Error(align.status)
  expect(align.confirm().status).toBe('unsaved')
  expect(current()).toEqual(changed)
  for (const selection of ['record' as const, { rowId: id }]) {
    const remove = next.discard(current(), selection)
    if (remove.status !== 'confirmDiscard') throw new Error(remove.status)
    expect(remove.confirm().status).toBe('unsaved')
    expect(current()).toEqual(changed)
  }
})

test('two screens reserve one run, keep the first text and require a deliberate takeover', () => {
  const { first, open, data } = device()
  const second = open()
  const original = view(first.reserve('project-1', draft('one')))
  const other = view(second.reserve('project-1', draft('two')), 'elsewhere')
  expect(original.target.chatId).toMatch(/^ai-run-\d+-\d+-[0-9a-f]{8}$/)
  expect(other).toEqual(original)
  expect(second.list()).toEqual([original.target.chatId])
  expect(second.edit(other, draft('two')).status).toBe('stale')
  const taken = view(second.takeOver(other))
  expect(first.edit(original, draft('late')).status).toBe('stale')
  first.close()
  expect(view(second.edit(taken, draft('two'))).draft?.text).toBe('two')
  second.close()
  const reopened = view(open().reserve('project-1', draft('new input')), 'existing')
  expect(reopened.target.chatId).toBe(original.target.chatId)
  expect(reopened.draft).toEqual(draft('two'))
  expect(data.size).toBe(1)
})

test('closing, losing a window and restarting without close leave no persistent lock', () => {
  const { open } = device()
  let alive = true
  const owner = open(() => alive)
  const initial = view(owner.reserve('project-1', draft('unsent')))
  const { chatId } = initial.target
  alive = false
  const second = open()
  view(second.open(chatId))
  alive = true
  expect(owner.enqueue(initial).status).toBe('stale')
  second.close()
  view(open().open(chatId))
  const restarted = open(() => true, {})
  expect(view(restarted.open(chatId))).toEqual(initial)
})

test('a reentrant reservation cannot race the first write, and another vault remains independent', () => {
  const { storage, open, first } = device()
  const separate = device()
  const save = storage.saveLocalStorage
  let nested: ConversationResult | undefined
  storage.saveLocalStorage = (key, value) => {
    nested = first.reserve('project-1', draft('nested'))
    save(key, value)
  }
  const original = view(open().reserve('project-1', draft('owner')))
  expect(nested).toEqual({ status: 'stale' })
  expect(first.list()).toEqual([original.target.chatId])
  expect(view(first.reserve('project-1', draft('nested')), 'elsewhere')).toEqual(original)
  expect(view(separate.first.reserve('project-1', draft('independent'))).draft?.text).toBe('independent')
})

test('a stale takeover and an old edit cannot replace a newer draft', () => {
  const { first, open } = device()
  const original = view(first.reserve('project-1', draft('a')))
  const second = open()
  const old = view(second.open(original.target.chatId), 'elsewhere')
  const changed = view(first.edit(original, draft('b')))
  expect(second.takeOver(old).status).toBe('stale')
  expect(first.edit(original, draft('')).status).toBe('stale')
  changed.draft!.text = 'tampered'
  expect(first.enqueue(changed).status).toBe('stale')
  expect(view(first.open(original.target.chatId)).draft?.text).toBe('b')
})

test('one copy through draft, waiting, handoff and receipt, with no old keys or empty records', () => {
  const { first, data, target } = device()
  const words = 'unique unsent words'
  const once = () => {
    expect(data.size).toBe(1)
    expect([...data.values()][0].split(words)).toHaveLength(2)
  }
  const a = view(first.reserve('project-1', draft(words)))
  once()
  const b = view(first.enqueue(a))
  expect(b.draft).toBeUndefined()
  expect(b.rows[0]).toMatchObject({ text: words, state: 'waiting' })
  once()
  const rowId = b.rows[0].id
  const c = prepared(first.prepare(b, rowId))
  once()
  expect(view(first.open(a.target.chatId)).rows[0].state).toBe('unconfirmed')
  expect(c.take().status).toBe('stale')
  const current = view(first.open(a.target.chatId))
  const d = prepared(warning(first.prepare(current, rowId)).confirm())
  expect(d.take()).toMatchObject({ status: 'send', target: a.target, row: { text: words, attempt: 2 } })
  expect(d.take().status).toBe('stale')
  once()
  target.sessionId = 's1'
  target.history = 'h1'
  expect(first.received(d.view, { chatId: a.target.chatId, rowId, attempt: 2,
    sessionId: 's1', previousHistory: 'h0', history: 'h1' }).status).toBe('cleared')
  expect(data.size).toBe(0)
  expect(first.open(a.target.chatId).status).toBe('missing')
})

test('clearing a draft removes it and never clears a waiting message', () => {
  const { first, waiting, chatId, data } = queued()
  const edited = view(first.edit(waiting, draft('other')))
  const cleared = view(first.edit(edited, draft('')))
  expect(cleared.draft).toBeUndefined()
  expect(view(first.open(chatId)).rows).toEqual(waiting.rows)
  const other = device()
  const only = view(other.first.reserve('project-1', draft('draft')))
  expect(other.first.edit(only, draft('')).status).toBe('cleared')
  expect(other.data.size).toBe(0)
  expect(data.size).toBe(1)
})

test('after restart only the selected unconfirmed row can be retried, with fresh consent', () => {
  const { first, open, waiting, chatId, rowId, target, receipt } = queued()
  const both = view(first.enqueue(view(first.edit(waiting, draft('two')))))
  const send = prepared(first.prepare(both, rowId))
  expect(send.take().status).toBe('send')
  first.close()
  const next = open()
  const restored = view(next.open(chatId))
  expect(restored.rows.map(r => r.state)).toEqual(['unconfirmed', 'waiting'])
  const ask = warning(next.prepare(restored, rowId))
  const retry = prepared(ask.confirm())
  expect(ask.confirm().status).toBe('stale')
  expect(retry.take()).toMatchObject({ status: 'send', row: { text: 'one', attempt: 2 } })
  const newer = view(next.edit(retry.view, draft('third')))
  Object.assign(target, { sessionId: 's1', history: 'h1' })
  expect(next.received(newer, receipt).status).toBe('stale')
  const accepted = view(next.received(newer, { ...receipt, attempt: 2 }))
  expect(accepted.rows).toEqual([both.rows[1]])
  expect(accepted.draft).toEqual(draft('third'))
  expect(accepted.target).toMatchObject({ chatId, sessionId: 's1', history: 'h1' })
  expect(next.received(accepted, receipt).status).toBe('stale')
})

test('a verified first receipt after close and a history advance clears the last row', () => {
  const { first, open, waiting, rowId, chatId, target, receipt } = queued()
  const pending = prepared(first.prepare(waiting, rowId))
  expect(pending.take().status).toBe('send')
  first.close()
  Object.assign(target, { sessionId: 's1', history: 'h1' })
  const second = open(() => true, {})
  const restored = view(second.open(chatId), 'targetChanged')
  expect(second.received(restored, receipt).status).toBe('cleared')
  expect(second.open(chatId).status).toBe('missing')
})

test('the new owner can reconcile just the proven receipt without dispatching other words', () => {
  const { first, open, waiting, rowId, chatId, target, receipt } = queued()
  const both = view(first.enqueue(view(first.edit(waiting, draft('two')))))
  const pending = prepared(first.prepare(view(first.edit(both, draft('three'))), rowId))
  expect(pending.take().status).toBe('send')
  first.close()
  Object.assign(target, { sessionId: 's1', history: 'h1' })
  const second = open()
  const restored = view(second.open(chatId), 'targetChanged')
  expect(first.received(pending.view, receipt).status).toBe('stale')
  expect(second.enqueue(restored).status).toBe('stale')
  expect(second.prepare(restored, both.rows[1].id).status).toBe('stale')
  expect(second.received(restored, { ...receipt, attempt: 2 }).status).toBe('stale')
  expect(second.received(restored, { ...receipt, sessionId: 'wrong' }).status).toBe('stale')
  expect(second.received(restored, { ...receipt, previousHistory: 'other' }).status).toBe('stale')
  const checked = view(second.received(restored, receipt))
  expect(checked.rows).toEqual([both.rows[1]])
  expect(checked.draft).toEqual(draft('three'))
  expect(view(second.open(chatId))).toEqual(checked)
})

test('only the current owner can apply a late receipt, even if saving it fails once', () => {
  const { first, open, waiting, rowId, chatId, storage, target, receipt } = queued()
  const pending = prepared(first.prepare(waiting, rowId))
  expect(pending.take().status).toBe('send')
  Object.assign(target, { sessionId: 's1', history: 'h1' })
  const save = storage.saveLocalStorage
  storage.saveLocalStorage = () => undefined
  const second = open()
  const other = view(second.open(chatId), 'elsewhere')
  expect(second.received(other, receipt).status).toBe('stale')
  const taken = view(second.takeOver(other), 'targetChanged')
  expect(first.received(pending.view, receipt).status).toBe('stale')
  expect(second.received(taken, receipt).status).toBe('unsaved')
  second.close()
  storage.saveLocalStorage = save
  const retry = open()
  const restored = view(retry.open(chatId), 'targetChanged')
  expect(restored.rows).toEqual(pending.view.rows)
  expect(retry.prepare(restored, rowId).status).toBe('stale')
  expect(retry.received(restored, receipt).status).toBe('cleared')
})

test.each(['chatId', 'rowId', 'sessionId', 'previousHistory', 'history'])('a receipt with another %s cannot erase the row', field => {
  const { first, waiting, rowId, receipt, target, chatId } = queued()
  const send = prepared(first.prepare(waiting, rowId))
  expect(send.take().status).toBe('send')
  Object.assign(target, { sessionId: 's1', history: 'h1' })
  expect(first.received(send.view, { ...receipt, [field]: 'wrong' }).status).toBe('stale')
  expect(view(first.open(chatId), 'targetChanged').rows).toEqual(send.view.rows)
})

test('a takeover invalidates a late handoff, confirmation and receipt', () => {
  const { first, waiting, rowId, receipt, chatId, open } = queued()
  const pending = prepared(first.prepare(waiting, rowId))
  const ask = warning(first.prepare(pending.view, rowId))
  const other = open()
  const taken = view(other.takeOver(view(other.open(chatId), 'elsewhere')))
  expect(pending.take().status).toBe('stale')
  expect(ask.confirm().status).toBe('stale')
  expect(first.received(pending.view, receipt).status).toBe('stale')
  expect(view(other.open(chatId))).toEqual(taken)
})

test('rename follows stable identity, even after reopening', () => {
  const { first, waiting, rowId, target, chatId, open } = queued()
  first.close()
  target.path = 'renamed/One.md'
  const second = open()
  const reopened = view(second.reserve('project-1', draft('new')), 'existing')
  expect(reopened.rows).toEqual(waiting.rows)
  const pending = prepared(second.prepare(reopened, rowId))
  expect(pending.take()).toMatchObject({ status: 'send', target: { path: target.path, chatId } })
  expect(view(second.open(chatId)).target.path).toBe(target.path)
})

test.each(['deleted', 'subjectId', 'role', 'host', 'sessionId', 'history'])('a changed %s stops dispatch but leaves the text readable', field => {
  const { first, waiting, rowId, target, chatId, live } = queued()
  const pending = prepared(first.prepare(waiting, rowId))
  if (field === 'deleted') live.deleted = true
  else Object.assign(target, { [field]: field === 'host' ? 'codex' : 'different' })
  expect(pending.take().status).toBe('targetChanged')
  expect(first.edit(pending.view, draft('overwrite')).status).toBe('targetChanged')
  const readable = view(first.open(chatId), 'targetChanged')
  expect(readable.rows[0].text).toBe('one')
  expect(first.edit(readable, draft('overwrite')).status).toBe('stale')
})

test('returning from an older version keeps both sets of words apart and detects advanced history', () => {
  const { first, open, data, target } = device()
  const right = 'taskchute-plus.ai-chat-recovery.v1'
  const oldDraft = 'taskchute-plus.ai-chat-drafts.v1'
  data.set(right, '[]')
  target.sessionId = 's1'
  const saved = view(first.reserve('project-1', draft('keep mine'), 'existing-run'))
  first.close()
  data.set(oldDraft, JSON.stringify({ 'existing-run': 'right only' }))
  const second = open()
  expect(view(second.open('existing-run'))).toEqual(saved)
  target.history = 'advanced-in-old-version'
  const restored = view(second.open('existing-run'), 'targetChanged')
  expect(restored.draft?.text).toBe('keep mine')
  expect(second.enqueue(restored).status).toBe('stale')
  expect(data.get(right)).toBe('[]')
  expect(data.get(oldDraft)).toBe(JSON.stringify({ 'existing-run': 'right only' }))
})

test('an image-only message needs a new attachment and never stores its bytes', () => {
  const { first, data, open } = device()
  const input = { ...draft('', true), image: 'private bytes' }
  const initial = view(first.reserve('project-1', input))
  const saved = view(first.enqueue(initial))
  first.close()
  expect([...data.values()].join()).not.toContain(input.image)
  const second = open()
  const restored = view(second.open(saved.target.chatId))
  const row = restored.rows[0]
  expect(row.needsImage).toBe(true)
  expect(second.prepare(restored, row.id).status).toBe('needsImage')
  expect(prepared(second.prepare(restored, row.id, true)).take().status).toBe('send')
})

test('a malformed row cannot hide a different conversation or be overwritten by it', () => {
  const { first, waiting, chatId, data, target } = queued()
  const [key, raw] = [...data.entries()][0]
  data.set(key, raw.replace('"waiting"', '"broken"'))
  expect(first.open(chatId).status).toBe('corrupt')
  expect(first.enqueue(waiting).status).toBe('stale')
  target.subjectId = 'project-2'
  const other = view(first.reserve('project-2', draft('safe')))
  expect(view(first.open(other.target.chatId)).draft?.text).toBe('safe')
  expect(first.list()).toEqual([chatId, other.target.chatId])
  expect(data.get(key)).toContain('"broken"')
})

test.each(['throw', 'drop', 'readback'])('save failure (%s) returns no handoff, preserves the input and stops stale operations', failure => {
  const { waiting, rowId, chatId, storage, first, open } = queued()
  first.close()
  const save = storage.saveLocalStorage
  let failRead = false
  const load = storage.loadLocalStorage
  storage.loadLocalStorage = key => {
    if (failRead) throw new Error('no read')
    return load(key)
  }
  storage.saveLocalStorage = (key, value) => {
    if (failure === 'throw') throw new Error('quota')
    if (failure === 'readback') {
      save(key, value)
      failRead = true
    }
  }
  const next = open()
  const current = view(next.open(chatId))
  const result = next.prepare(current, rowId)
  expect(result).toEqual({ status: 'unsaved' })
  expect(current).toEqual(waiting)
  failRead = false
  expect(next.prepare(current, rowId).status).toBe('stale')
  const restored = view(next.open(chatId))
  expect(restored.rows[0]).toMatchObject({ text: 'one', state: failure === 'readback' ? 'unconfirmed' : 'waiting' })
})

test('failed first input and failed edits leave the screen text with the caller', () => {
  const { storage, open, data } = device()
  const save = storage.saveLocalStorage
  storage.saveLocalStorage = () => undefined
  const first = open()
  const input = draft('keep on screen')
  expect(first.reserve('project-1', input).status).toBe('unsaved')
  expect(data.size).toBe(0)
  expect(input.text).toBe('keep on screen')
  storage.saveLocalStorage = save
  const second = open()
  const saved = view(second.reserve('project-1', draft('original')))
  second.close()
  const current = view(first.open(saved.target.chatId))
  expect(first.edit(current, input).status).toBe('unsaved')
  expect(first.enqueue(current).status).toBe('stale')
  expect(view(first.open(saved.target.chatId)).draft?.text).toBe('original')
})
