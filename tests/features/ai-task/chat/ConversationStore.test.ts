import { ConversationStore, type ConversationResult } from '@/features/ai-task/chat/ConversationStore'
import type { ConversationTarget } from '@/features/ai-task/chat/ConversationRecord'
import type { ChatDraft } from '@/features/ai-task/chat/ChatConversation'
import type { Row } from '@/features/ai-task/types'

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

function progress(result: ConversationResult) {
  expect(result.status).toBe('confirmHistory')
  if (result.status !== 'confirmHistory') throw new Error(result.status)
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
    resolve: (chatId: string) => live.deleted ? undefined : { chatId, ...target },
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

function dispatched() {
  const fixture = twoRows()
  const { first, both, rowId } = fixture
  const pending = prepared(first.prepare(both, rowId))
  const sent = pending.take()
  if (sent.status !== 'send') throw new Error(sent.status)
  return { ...fixture, pending, sent }
}

test('the new owner can refresh synchronously and continue typing without losing other rows', () => {
  const { first, open, sent, both, chatId, receipt, target } = dispatched()
  const other = open()
  const taken = view(other.takeOver(view(other.open(chatId), 'elsewhere')))
  const input = draft('  writing\n', true)
  const typing = view(other.edit(taken, input))
  const detached = jest.fn()
  other.onReceipt(detached)()
  open(() => true, {}).onReceipt(detached)
  first.onReceipt(() => { throw new Error('window gone') })
  const refreshed: ConversationResult[] = []
  const refresh = jest.fn((id: string) => { refreshed.push(other.open(id)) })
  const off = other.onReceipt(refresh)
  Object.assign(target, { sessionId: 's1', history: 'h1' })
  expect(first.recordReceipt(sent.target, receipt).status).toBe('editable')
  expect(first.recordReceipt(sent.target, receipt).status).toBe('stale')
  expect(detached).not.toHaveBeenCalled()
  expect(refresh.mock.calls).toEqual([[chatId]])
  const latest = view(refreshed[0])
  expect(latest).toMatchObject({ target, draft: input, rows: [both.rows[1]] })
  expect(other.edit(typing, draft('obsolete')).status).toBe('stale')
  const continued = view(other.edit(latest, draft('continued')))
  expect(continued.rows).toEqual([both.rows[1]])
  expect(view(first.open(chatId), 'elsewhere').draft).toEqual(draft('continued'))
  off()
})

test('a detached sender needs no live screen or resolver and cannot claim ownership', () => {
  const { first, open, sent, receipt, chatId, live } = dispatched()
  const next = open()
  first.close()
  const mounted = jest.fn(() => false)
  live.resolve = jest.fn(() => { throw new Error('disposed') })
  const detached = open(mounted)
  expect(detached.recordReceipt(sent.target, receipt).status).toBe('editable')
  expect(mounted).not.toHaveBeenCalled()
  expect(live.resolve).not.toHaveBeenCalled()
  expect(first.open(chatId).status).toBe('stale')
  expect(next.open(chatId).status).toBe('editable')
})

test('delivery proof must match the entire destination, original session, history, row and attempt', () => {
  const { first, sent, receipt, chatId, pending, secondId, data } = dispatched()
  const saved = [...data]
  const notify = jest.fn()
  first.onReceipt(notify)
  for (const field of ['subjectId', 'role', 'host', 'sessionId', 'history'] as const) {
    const changed = { ...sent.target, [field]: field === 'host' ? 'codex' : 'other' }
    expect(first.recordReceipt(changed, {
      ...receipt, sessionId: changed.sessionId ?? receipt.sessionId, previousHistory: changed.history,
    }).status).toBe('stale')
  }
  for (const mismatch of [
    { chatId: 'other' }, { rowId: secondId }, { attempt: 2 }, { previousHistory: 'other' },
    { sessionId: '' }, { history: '' }, { history: 'h0' },
  ]) expect(first.recordReceipt(sent.target, { ...receipt, ...mismatch }).status).toBe('stale')
  expect([...data]).toEqual(saved)
  expect(notify).not.toHaveBeenCalled()
  expect(view(first.open(chatId))).toEqual(pending.view)
})

test('an established session cannot switch on receipt and clearing its last row notifies once', () => {
  const { first, target, open } = device()
  target.sessionId = 's1'
  const waiting = view(first.enqueue(view(first.reserve('project-1', draft('one'), 'chat'))))
  const rowId = waiting.rows[0].id
  const sent = prepared(first.prepare(waiting, rowId)).take()
  if (sent.status !== 'send') throw new Error(sent.status)
  const receipt = { chatId: 'chat', rowId, attempt: 1, sessionId: 's1', previousHistory: 'h0', history: 'h1' }
  first.close()
  const other = open()
  const results: string[] = []
  other.onReceipt(id => results.push(other.open(id).status))
  expect(first.recordReceipt(sent.target, { ...receipt, sessionId: 's2' }).status).toBe('stale')
  expect(first.recordReceipt(sent.target, receipt).status).toBe('cleared')
  expect(first.recordReceipt(sent.target, receipt).status).toBe('stale')
  expect(results).toEqual(['missing'])
})

test.each(['discard', 'resend'])('a late receipt after %s cannot erase any new attempt or sibling', action => {
  const { first, sent, pending, receipt, chatId, rowId, data, storage, open } = dispatched()
  storage.saveLocalStorage = () => undefined
  expect(open().recordReceipt(sent.target, receipt).status).toBe('unsaved')
  if (action === 'discard') {
    const prompt = first.discard(pending.view, { rowId })
    if (prompt.status !== 'confirmDiscard') throw new Error(prompt.status)
    view(prompt.confirm())
  } else {
    const retry = prepared(warning(first.prepare(pending.view, rowId)).confirm())
    expect(retry.take()).toMatchObject({ status: 'send', row: { attempt: 2 } })
  }
  const saved = [...data]
  expect(view(first.open(chatId)).rows.map(row => row.attempt)).toEqual(action === 'discard' ? [0] : [2, 0])
  expect(first.recordReceipt(sent.target, receipt).status).toBe('stale')
  expect([...data]).toEqual(saved)
})

test.each(['read', 'write', 'drop'])('a failed receipt %s preserves the record and retries only in this vault', fault => {
  const { first, open, sent, receipt, pending, storage, data, chatId, both } = dispatched()
  first.close()
  const saved = [...data]
  const healthy = open()
  const restarted = open(() => true, {})
  const notify = jest.fn()
  healthy.onReceipt(notify)
  if (fault === 'read') storage.loadLocalStorage = () => { throw new Error('read') }
  else storage.saveLocalStorage = () => { if (fault === 'write') throw new Error('quota') }
  const broken = open()
  expect(broken.recordReceipt(sent.target, receipt).status).toBe('unsaved')
  expect([...data]).toEqual(saved)
  expect(notify).not.toHaveBeenCalled()
  receipt.attempt++
  sent.target.role = 'changed'
  expect(view(restarted.open(chatId))).toEqual(pending.view)
  expect(view(healthy.open(chatId)).rows).toEqual([both.rows[1]])
  expect(notify.mock.calls).toEqual([[chatId]])
})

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
  const changed = view(next.open(chatId))
  expect(changed).toEqual(accepted)
  expect(open().open(chatId).status).toBe('elsewhere')
  const edited = view(next.edit(changed, draft('new')))
  expect(edited.target.history).toBe('h1')
  const review = progress(next.prepare(edited, secondId))
  expect(review.target).toEqual({ ...target, chatId })
  expect(review.reason).toBe('historyChanged')
  expect(review.rowId).toBe(secondId)
  const aligned = prepared(review.confirm())
  expect(aligned.take()).toMatchObject({ status: 'send', target: { history: 'h2' }, row: { id: secondId } })
  expect(aligned.view.draft).toEqual({ ...draft('new'), requiresConfirmation: true })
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

test('a reserved conversation keeps its number before the first session and after clearing the draft', () => {
  const { first, open } = device()
  const id = 'ai-run-123-1-01234567'
  const initial = view(first.reserve('project-1', draft('first'), undefined, id))
  expect(first.list()).toEqual([id])
  expect(initial.target.chatId).toBe(id)
  expect(first.edit(initial, draft('')).status).toBe('cleared')
  expect(first.list()).toEqual([])
  first.close()
  const next = open()
  const restored = view(next.reserve('project-1', draft('second'), undefined, id))
  const latest = view(next.open(id))
  expect(latest).toEqual(restored)
  const waiting = view(next.enqueue(latest))
  expect(prepared(next.prepare(waiting, waiting.rows[0].id)).take()).toMatchObject({
    status: 'send', target: { chatId: id, sessionId: null }, row: { text: 'second' },
  })
})

test('a reserved number cannot replace a different reservation or cross projects', () => {
  const { first, open, target, data } = device()
  const id = crypto.randomUUID()
  const original = view(first.reserve('project-1', draft('private'), undefined, id))
  const saved = [...data]
  const other = open()
  expect(view(other.reserve('project-1', draft('second'), undefined, id), 'elsewhere')).toEqual(original)
  expect(other.reserve('project-1', draft('second'), undefined, 'different').status).toBe('stale')
  target.subjectId = 'project-2'
  expect(other.reserve('project-2', draft('second'), undefined, id).status).toBe('stale')
  expect(other.reserve('project-3', draft('second'), undefined, 'unused').status).toBe('stale')
  expect([...data]).toEqual(saved)
})

test.each(['host', 'role'])('a reserved number does not authorize a different %s', field => {
  const { first, open, target } = device()
  const original = view(first.reserve('project-1', draft('private'), undefined, 'reserved'))
  first.close()
  Object.assign(target, { [field]: field === 'host' ? 'codex' : 'different' })
  const next = open()
  const changed = view(next.reserve('project-1', draft('other'), undefined, 'reserved'), 'targetChanged')
  expect(changed).toEqual(original)
  expect(next.enqueue(changed).status).toBe('stale')
})

test('a reservation cannot combine with an existing chat or stand in for an issued session', () => {
  const { first, target } = device()
  expect(first.reserve('project-1', draft('one'), 'existing', 'reserved').status).toBe('stale')
  expect(first.reserve('project-1', draft('one'), undefined, ' ').status).toBe('stale')
  target.sessionId = 's1'
  expect(first.reserve('project-1', draft('one'), undefined, 'reserved').status).toBe('stale')
  expect(first.list()).toEqual([])
})

test('an existing conversation without its session keeps local input separate from a fresh reservation', () => {
  const { first, open, target } = device()
  const saved = view(first.reserve('project-1', draft('not a new chat'), 'existing'))
  expect(first.reserve('project-1', draft('new'), undefined, 'existing').status).toBe('stale')
  first.close()
  const next = open()
  const restored = view(next.open('existing'))
  expect(restored).toEqual(saved)
  expect(next.enqueue(restored).status).toBe('sessionMissing')
  const fresh = view(open().reserve('project-1', draft('other')))
  expect(fresh.target.chatId).not.toBe('existing')
  target.sessionId = 's1'
  const queued = view(next.enqueue(restored))
  expect(queued.target.sessionId).toBeNull()
  const prompt = progress(next.prepare(queued, queued.rows[0].id))
  expect(prepared(prompt.confirm()).take()).toMatchObject({
    status: 'send', target: { chatId: 'existing', sessionId: 's1' }, row: { text: 'not a new chat' },
  })
})

test('consent to send one row into a new session survives only for that attempt', () => {
  const { first, target, open } = device()
  target.sessionId = 's1'
  const one = view(first.enqueue(view(first.reserve('project-1', draft('one'), 'chat'))))
  const sent = prepared(first.prepare(one, one.rows[0].id))
  expect(sent.take().status).toBe('send')
  const two = view(first.enqueue(view(first.edit(sent.view, draft('two')))))
  const original = view(first.edit(two, draft('three')))
  Object.assign(target, { sessionId: 's2', history: 'h1' })
  const [a, b] = original.rows
  const stale = warning(progress(first.prepare(original, a.id)).confirm())
  target.history = 'h2'
  expect(stale.confirm().status).toBe('stale')
  const retry = warning(progress(first.prepare(original, a.id)).confirm())
  const pending = prepared(retry.confirm())
  expect(pending.take()).toMatchObject({
    status: 'send', target: { sessionId: 's2', history: 'h2' }, row: { id: a.id, attempt: 2 },
  })
  first.close()
  target.history = 'h3'
  const next = open()
  const resumed = view(next.open('chat'))
  const receipt = { chatId: 'chat', rowId: a.id, attempt: 2, sessionId: 's2', previousHistory: 'h2', history: 'h3' }
  expect(next.received(resumed, { ...receipt, sessionId: 's1' }).status).toBe('stale')
  expect(next.received(resumed, { ...receipt, previousHistory: 'h0' }).status).toBe('stale')
  expect(next.received(resumed, { ...receipt, attempt: 1 }).status).toBe('stale')
  view(next.received(resumed, receipt))
  const left = view(next.open('chat'))
  expect(left.rows).toEqual([{ ...b, requiresConfirmation: true }])
  expect(progress(next.prepare(left, b.id)).reason).toBe('otherRowConfirmed')
  const three = view(next.enqueue(view(next.edit(left, draft('three edited')))))
  expect(progress(next.prepare(three, three.rows[1].id)).reason).toBe('otherRowConfirmed')
  const selected = prepared(progress(next.prepare(three, b.id)).confirm())
  expect(selected.take()).toMatchObject({ status: 'send', row: { id: b.id, text: 'two' } })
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
  const changed = view(first.open('chat'))
  expect(changed).toEqual(written)
  return { ...fixture, changed, id }
}

test('accepting newer history preserves image requirements, duplicate warning and draft', () => {
  const { first, changed, id } = changedHistory()
  expect(first.prepare(changed, id).status).toBe('needsImage')
  const review = progress(first.prepare(changed, id, true))
  const retry = warning(review.confirm())
  expect(review.confirm().status).toBe('stale')
  expect(changed.draft).toEqual(draft('keep'))
  expect(changed.rows[0]).toMatchObject({ state: 'unconfirmed', attempt: 1, needsImage: true })
  const next = view(first.edit(changed, draft('another')))
  expect(retry.confirm().status).toBe('stale')
  expect(first.prepare(next, id).status).toBe('needsImage')
  const fresh = warning(progress(first.prepare(next, id, true)).confirm())
  expect(prepared(fresh.confirm()).take()).toMatchObject({
    status: 'send', row: { id, text: 'picture', attempt: 2 }, target: { history: 'h2' },
  })
})

test.each(['history', 'host', 'sessionId', 'role', 'subjectId', 'path', 'deleted', 'proof'])(
  'a change to %s during history confirmation invalidates consent', field => {
    const { first, target, changed, live, data, id } = changedHistory()
    const before = [...data]
    const review = progress(first.prepare(changed, id, true))
    if (field === 'deleted') live.deleted = true
    else if (field === 'proof') target.history = ''
    else Object.assign(target, { [field]: field === 'host' ? 'codex' : 'different' })
    expect(review.confirm().status).toBe('stale')
    expect([...data]).toEqual(before)
    expect(review.confirm().status).toBe('stale')
  })

test.each(['host', 'subjectId', 'role', 'chatId', 'deleted'])(
  'a changed %s allows copying or confirmed disposal but no transfer', field => {
    const { first, target, live, id } = changedHistory()
    if (field === 'deleted') live.deleted = true
    else Object.assign(target, { [field]: field === 'host' ? 'codex' : 'different' })
    const original = view(first.open('chat'), 'targetChanged')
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
  const { first, changed, open, id } = changedHistory()
  const align = first.prepare(changed, id, true)
  const remove = first.discard(changed, 'record')
  if (align.status !== 'confirmHistory' || remove.status !== 'confirmDiscard') throw new Error('missing prompt')
  const second = open()
  const other = view(second.open('chat'), 'elsewhere')
  expect(second.discard(other, 'record').status).toBe('stale')
  expect(second.prepare(other, id, true).status).toBe('stale')
  view(second.takeOver(other))
  expect(align.confirm().status).toBe('stale')
  expect(remove.confirm().status).toBe('stale')
  expect(view(second.open('chat'))).toEqual(changed)
})

test('discard rechecks the displayed target and revision and never widens a row selection', () => {
  const { first, both, rowId, secondId, target, chatId } = twoRows()
  expect(first.discard(both, { rowId: 'missing' }).status).toBe('stale')
  const old = first.discard(both, 'record')
  if (old.status !== 'confirmDiscard') throw new Error(old.status)
  target.subjectId = 'replacement'
  expect(old.confirm().status).toBe('stale')
  target.subjectId = 'project-1'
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
  Object.assign(target, { sessionId: 's1', history: 'h1' })
  const left = view(row.confirm())
  expect(left.rows).toEqual([both.rows[1]])
  expect(left.target).toEqual(both.target)
  expect(left.draft).toEqual(draft('third'))
  expect(view(first.open(chatId))).toEqual(left)
})

test('failed discard and history saves leave the original words and evidence intact', () => {
  const { first, open, changed, storage, id } = changedHistory()
  first.close()
  storage.saveLocalStorage = () => undefined
  const next = open()
  const current = () => view(next.open('chat'))
  const align = progress(next.prepare(current(), id, true))
  expect(warning(align.confirm()).confirm().status).toBe('unsaved')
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
  const restored = view(second.open(chatId))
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
  const restored = view(second.open(chatId))
  expect(first.received(pending.view, receipt).status).toBe('stale')
  expect(second.prepare(restored, both.rows[1].id).status).toBe('awaitingReceipt')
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
  const taken = view(second.takeOver(other))
  expect(first.received(pending.view, receipt).status).toBe('stale')
  expect(second.received(taken, receipt).status).toBe('unsaved')
  second.close()
  storage.saveLocalStorage = save
  const retry = open()
  const restored = view(retry.open(chatId))
  expect(restored.rows).toEqual(pending.view.rows)
  expect(progress(retry.prepare(restored, rowId)).reason).toBe('sessionChanged')
  expect(retry.received(restored, receipt).status).toBe('cleared')
})

test.each(['chatId', 'rowId', 'sessionId', 'previousHistory', 'history'])('a receipt with another %s cannot erase the row', field => {
  const { first, waiting, rowId, receipt, target, chatId } = queued()
  const send = prepared(first.prepare(waiting, rowId))
  expect(send.take().status).toBe('send')
  Object.assign(target, { sessionId: 's1', history: 'h1' })
  expect(first.received(send.view, { ...receipt, [field]: 'wrong' }).status).toBe('stale')
  expect(view(first.open(chatId)).rows).toEqual(send.view.rows)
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
  if (field === 'sessionId' || field === 'history') {
    const updated = view(first.edit(pending.view, draft('new words')))
    expect(updated.target).toEqual(pending.view.target)
    const readable = view(first.open(chatId))
    expect(readable.rows[0].text).toBe('one')
    expect(readable.draft).toEqual(draft('new words'))
    expect(first.prepare(readable, rowId).status).toBe('confirmHistory')
  } else {
    expect(first.edit(pending.view, draft('overwrite')).status).toBe('targetChanged')
    const readable = view(first.open(chatId), 'targetChanged')
    expect(readable.rows[0].text).toBe('one')
    expect(first.edit(readable, draft('overwrite')).status).toBe('stale')
  }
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
  const restored = view(second.open('existing-run'))
  expect(restored.draft?.text).toBe('keep mine')
  const waiting = view(second.enqueue(restored))
  expect(waiting.target.history).toBe(saved.target.history)
  expect(progress(second.prepare(waiting, waiting.rows[0].id)).reason).toBe('historyChanged')
  expect(data.get(right)).toBe('[]')
  expect(data.get(oldDraft)).toBe(JSON.stringify({ 'existing-run': 'right only' }))
})

const note = { kind: 'note' as const, path: 'Plans/A.md', name: 'A' }

test('a note-only draft survives reopening, enqueue and take until receipt', () => {
  const { first, open, target, data } = device()
  const attachment = { ...note, content: 'private note' }
  const input: ChatDraft = { text: '', attachments: [attachment] }
  const initial = view(first.reserve('project-1', input))
  const { chatId } = initial.target
  attachment.path = 'Changed.md'
  expect(initial.draft).toEqual({ ...draft(''), notes: [note] })
  first.close()
  const second = open()
  const reopened = view(second.open(chatId))
  expect(reopened.draft).toEqual(initial.draft)
  const waiting = view(second.enqueue(reopened))
  expect(waiting.draft).toBeUndefined()
  const rowId = waiting.rows[0].id
  const pending = prepared(second.prepare(waiting, rowId))
  expect(pending.take()).toMatchObject({ status: 'send', row: { text: '', notes: [note] } })
  expect([...data.values()].join().split(note.path)).toHaveLength(2)
  Object.assign(target, { sessionId: 's1', history: 'h1' })
  expect(second.received(pending.view, {
    chatId, rowId, attempt: 1, sessionId: 's1', previousHistory: 'h0', history: 'h1',
  }).status).toBe('cleared')
  expect(data.size).toBe(0)
})

test('a waiting row keeps its file and folder with the text at take', () => {
  const { first } = device()
  const row: Row = {
    text: 'see both', id: 'source', attempt: 1, evidence: 'queued', intent: 'closed',
    notes: [
      { kind: 'note', path: 'doc.pdf', name: 'doc.pdf' },
      { kind: 'note', path: 'Plans', name: 'Plans', folder: true },
    ],
  }
  const initial = view(first.reserve('project-1', draft('before')))
  const waiting = view(first.enqueue(view(first.edit(initial, row))))
  const pending = prepared(first.prepare(waiting, waiting.rows[0].id))
  expect(pending.take()).toMatchObject({ status: 'send', row: { text: row.text, notes: row.notes } })
})

test('mixed attachments keep only note references and require fresh images after reopen', () => {
  const { first, open, data } = device()
  const image = { kind: 'image' as const, name: 'private.jpg', mimeType: 'image/jpeg', data: 'private bytes' }
  const file = { ...note, content: 'private note' }
  const input: ChatDraft = { text: 'look', attachments: [image, file] }
  const expected = { ...draft('look', true), notes: [note] }
  const initial = view(first.reserve('project-1', input))
  expect(initial.draft).toEqual(expected)
  const waiting = view(first.enqueue(initial))
  first.close()
  expect([...data.values()].join()).not.toMatch(/private|image\/jpeg|attachments/)
  const second = open()
  const reopened = view(second.open(waiting.target.chatId))
  const rowId = reopened.rows[0].id
  expect(reopened.rows[0]).toMatchObject(expected)
  expect(second.prepare(reopened, rowId).status).toBe('needsImage')
  expect(prepared(second.prepare(reopened, rowId, true)).take()).toMatchObject({ status: 'send', row: expected })
})

test.each([
  { text: '', attachments: [note], hadImages: true },
  { text: '', notes: [note], hasImage: true },
])('restored image flags still block a note-only send (%j)', input => {
  const { first } = device()
  const initial = view(first.reserve('project-1', input))
  const waiting = view(first.enqueue(initial))
  expect(waiting.rows[0]).toMatchObject({ notes: [note], needsImage: true })
  expect(first.prepare(waiting, waiting.rows[0].id).status).toBe('needsImage')
})

test('changing a displayed note invalidates take and leaves the saved reference alone', () => {
  const { first } = device()
  const initial = view(first.reserve('project-1', { text: '', notes: [note] }))
  const waiting = view(first.enqueue(initial))
  const pending = prepared(first.prepare(waiting, waiting.rows[0].id))
  Object.assign(pending.view.rows[0].notes![0], { path: 'other.md' })
  expect(pending.take().status).toBe('stale')
  expect(view(first.open(initial.target.chatId)).rows[0].notes).toEqual([note])
})

test.each([
  { attachments: null }, { notes: 'bad' }, { attachments: [note, { ...note, path: '' }] },
  { notes: [{ ...note, name: null }] }, { attachments: [{ ...note, folder: false }] },
  { notes: [{ kind: 'image' }] }, { attachments: [note], notes: [{ ...note, path: 'other.md' }] },
])('invalid attachment input cannot replace the draft or queue partial text (%j)', broken => {
  const { first } = device()
  const initial = view(first.reserve('project-1', { text: 'before', attachments: [note] }))
  const input = draft('after')
  Object.assign(input, broken)
  expect(first.edit(initial, input).status).toBe('unavailable')
  expect(first.enqueue(initial).status).toBe('stale')
  expect(view(first.open(initial.target.chatId))).toEqual(initial)
})

test.each([
  { notes: [] }, { notes: [null] }, { notes: [{ ...note, path: ' ' }] },
  { notes: [{ ...note, folder: false }] }, { notes: [{ ...note, data: 'bytes' }] },
])('corrupt persisted notes prevent sending the row (%j)', ({ notes }) => {
  const { first, data } = device()
  const initial = view(first.reserve('project-1', { text: 'see', attachments: [note] }))
  const waiting = view(first.enqueue(initial))
  const [key, raw] = [...data.entries()][0]
  data.set(key, raw.replace(JSON.stringify([note]), JSON.stringify(notes)))
  expect(first.prepare(waiting, waiting.rows[0].id).status).toBe('stale')
  expect(first.open(initial.target.chatId).status).toBe('corrupt')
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
