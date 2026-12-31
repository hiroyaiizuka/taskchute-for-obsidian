import { ConversationStore, type ConversationResult } from '@/features/ai-task/chat/ConversationStore'
import type { ConversationRecord, ConversationTarget } from '@/features/ai-task/chat/ConversationRecord'

function* combinations() {
  for (const saved of [null, 's1'] as const)
    for (const current of [null, 's1', 's2'] as const)
      for (const history of ['h0', 'h1', ''] as const)
        for (const row of ['none', 'waiting', 'sent', 'uncertain'] as const)
          for (const draft of [false, true])
            for (const owner of ['self', 'other', 'closed'] as const)
              for (const event of ['crash', 'discard', 'receipt', 'takeover'] as const)
                yield { saved, current, history, row, draft, owner, event }
}

type Scenario = ReturnType<typeof combinations> extends Generator<infer T> ? T : never
type Check = (step: string, expected: unknown, actual: unknown) => void
const words = (text: string) => ({ text, needsImage: false })
const subjectId = 'project-1'

function device(c: Scenario, data = new Map<string, string>()) {
  const vault = {}
  const live: Omit<ConversationTarget, 'chatId'> = {
    subjectId, path: 'Project.md', role: 'center', host: 'claude', sessionId: c.saved, history: 'h0',
  }
  const storage = {
    loadLocalStorage(key: string): unknown { return JSON.parse(data.get(key) ?? 'null') },
    saveLocalStorage(key: string, value: unknown) {
      if (value === null) data.delete(key)
      else data.set(key, JSON.stringify(value))
    },
  }
  const screen = () => new ConversationStore(vault, storage, chatId => ({ chatId, ...live }), () => true)
  const now = () => Object.assign(live, { sessionId: c.current, history: c.history })
  return { data, screen, now, live }
}

function read(result: ConversationResult) {
  if (!('view' in result)) throw new Error('Expected readable record, got ' + result.status)
  return result.view
}

function seed(c: Scenario, check: Check) {
  const disk = device(c)
  const store = disk.screen()
  const hasRow = c.row !== 'none'
  const start = store.reserve(subjectId, words(hasRow ? 'row' : c.draft ? 'draft' : ''), c.saved ? 'chat' : undefined)
  if (!hasRow && !c.draft) {
    check('empty storage', [0, []], [disk.data.size, store.list()])
    check('empty input', 'empty', start.status)
    return { disk, store, id: 'chat', rowId: 'absent' }
  }
  let record = read(start)
  if (hasRow) {
    record = read(store.enqueue(record))
    if (c.draft) record = read(store.edit(record, words('draft')))
  }
  const id = record.target.chatId
  const rowId = record.rows[0]?.id ?? 'absent'
  if (c.row === 'sent' || c.row === 'uncertain') {
    const pending = store.prepare(record, rowId)
    if (pending.status !== 'prepared') throw new Error('Initial preparation: ' + pending.status)
    const sent = pending.take()
    check('initial dispatch', ['send', id, subjectId, c.saved, rowId, 1], sent.status === 'send'
      ? [sent.status, sent.target.chatId, sent.target.subjectId, sent.target.sessionId, sent.row.id, sent.row.attempt]
      : sent.status)
    check('initial ticket reused', 'stale', pending.take().status)
    // "sent" still has its live sender. "uncertain" has lost it before the event.
    if (c.row === 'uncertain') {
      store.close()
      const restored = device(c, disk.data)
      return { disk: restored, store: restored.screen(), id, rowId }
    }
    if (sent.status === 'send') return { disk, store, id, rowId, sent, pending }
  }
  return { disk, store, id, rowId }
}

type Seed = ReturnType<typeof seed>

function checkWords(check: Check, step: string, result: ConversationResult, row: Scenario['row'], draft?: string) {
  const rows = row === 'none' ? [] : [['row', row === 'waiting' ? 'waiting' : 'unconfirmed', row === 'waiting' ? 0 : 1]]
  const expected = !draft && !rows.length ? 'missing' : [draft, rows]
  check(step, expected, 'view' in result
    ? [result.view.draft?.text, result.view.rows.map(r => [r.text, r.state, r.attempt])]
    : result.status)
}

function remove(store: ConversationStore, view: ConversationRecord, rowId: string | undefined, check: Check) {
  const prompt = store.discard(view, rowId ? { rowId } : 'record')
  check('discard prompt', 'confirmDiscard', prompt.status)
  if (prompt.status === 'confirmDiscard') {
    check('discard selection', rowId ? { rowId } : 'record', prompt.selection)
    check('original words', view, prompt.original)
    prompt.confirm()
    check('discard consent reused', 'stale', prompt.confirm().status)
  }
}

function blocked(store: ConversationStore, view: ConversationRecord, rowId: string, check: Check) {
  check('non-owner edit', 'stale', store.edit(view, words('wrong')).status)
  check('non-owner discard', 'stale', store.discard(view, 'record').status)
  const receipt = { chatId: view.target.chatId, rowId, attempt: 1, previousHistory: 'h0', sessionId: 's1', history: 'h1' }
  check('non-owner receipt', 'stale', store.received(view, receipt).status)
  const attempt = store.prepare(view, rowId)
  const result = attempt.status === 'warnDuplicate' ? attempt.confirm() : attempt
  check('non-owner send', false, result.status === 'prepared' || result.status === 'send')
}

function transfer(next: ConversationStore, old: ConversationStore, id: string, rowId: string, check: Check) {
  const previous = read(old.open(id))
  const other = next.open(id)
  check('read-only screen', 'elsewhere', other.status)
  const copy = read(other)
  check('copy before takeover', previous, copy)
  blocked(next, copy, rowId, check)
  const taken = next.takeOver(copy)
  check('takeover', 'same record', 'view' in taken && taken.view.revision === previous.revision ? 'same record' : taken.status)
  blocked(old, previous, rowId, check)
}

function exerciseEvent(c: Scenario, seed: Seed, check: Check) {
  let { disk, store } = seed
  const { id, rowId } = seed
  let row = c.row
  let draft = c.draft ? 'draft' : undefined
  const exists = row !== 'none' || !!draft
  disk.now()
  const start = store.open(id)
  checkWords(check, 'initial reread', start, row, draft)
  if (c.owner === 'closed') {
    store.close()
    if (exists) blocked(store, read(start), rowId, check)
    store = disk.screen()
  } else if (c.owner === 'other') {
    const next = disk.screen()
    if (exists) transfer(next, store, id, rowId, check)
    store = next
  }
  const before = store.open(id)
  checkWords(check, 'owner reread', before, row, draft)
  // No record means no takeover or discard. No dispatched row means no receipt.
  // These events must leave storage unchanged, including an absent record.
  if (c.event === 'crash') {
    disk = device(c, disk.data)
    disk.now()
    store = disk.screen()
  } else if (c.event === 'takeover' && exists) {
    const next = disk.screen()
    transfer(next, store, id, rowId, check)
    store = next
  } else if (c.event === 'discard' && exists) {
    remove(store, read(before), row === 'none' ? undefined : rowId, check)
    if (row === 'none') draft = undefined
    row = 'none'
  } else if (c.event === 'receipt' && (row === 'sent' || row === 'uncertain')) {
    const receipt = { chatId: id, rowId, attempt: 1, previousHistory: 'h0', sessionId: 's1', history: 'h1' }
    store.received(read(before), { ...receipt, attempt: 2 })
    checkWords(check, 'wrong receipt', store.open(id), row, draft)
    store.received(read(store.open(id)), receipt)
    if (c.current === 's1' && c.history === 'h1') row = 'none'
  }
  const after = store.open(id)
  checkWords(check, 'event reread', after, row, draft)
  if (row === 'none' && !draft) {
    check('no empty record', 0, store.list()?.length)
    const next = store.reserve(subjectId, words('next'), c.current || c.saved ? id : undefined)
    check('first input', 'editable', next.status)
    if ('view' in next) {
      const fresh = next.view.target.chatId
      const reread = store.open(fresh)
      checkWords(check, 'first input reread', reread, 'none', 'next')
      const observer = disk.screen()
      const copy = observer.open(fresh)
      check('first input ownership', 'elsewhere', copy.status)
      blocked(observer, read(copy), rowId, check)
      check('removed row stays absent', 'stale', store.prepare(read(reread), rowId).status)
    }
  } else if ('view' in after) {
    const original = after.view
    const edited = store.edit(original, words('edited'))
    check('edit', 'editable', edited.status)
    checkWords(check, 'edit reread', store.open(id), row, 'edited')
    check('stale revision', 'stale', store.edit(original, words('obsolete')).status)
    const saved = read(store.open(id))
    const observer = disk.screen()
    const copy = observer.open(id)
    check('ownership after event', 'elsewhere', copy.status)
    blocked(observer, read(copy), rowId, check)
    const received = c.event === 'receipt' && (c.row === 'sent' || c.row === 'uncertain') && row === 'none'
    check('edit retains evidence', [id, subjectId, received ? 's1' : c.saved, received ? 'h1' : 'h0'],
      [saved.target.chatId, saved.target.subjectId, saved.target.sessionId, saved.target.history])
    const auto = store.prepare(saved, rowId)
    const attempt = auto.status === 'prepared' ? auto.take() : auto
    check('automatic dispatch after event', row === 'waiting' && c.current === c.saved && c.history === 'h0',
      attempt.status === 'send')
    if (auto.status === 'prepared') check('event ticket reused', 'stale', auto.take().status)
    if (attempt.status === 'send') {
      check('event destination', [id, subjectId, rowId, 'row', c.current, c.history],
        [attempt.target.chatId, attempt.target.subjectId, attempt.row.id, attempt.row.text,
          attempt.target.sessionId, attempt.target.history])
    } else if (row !== 'none') {
      let manual: ConversationResult = attempt
      if (manual.status === 'confirmHistory') {
        check('confirmation after event', rowId, manual.rowId)
        manual = manual.confirm()
      }
      if (row !== 'waiting' && !(c.saved && !c.current)) check('retry after event', 'warnDuplicate', manual.status)
      if (manual.status === 'warnDuplicate') manual = manual.confirm()
      const delivery = manual.status === 'prepared' ? manual.take() : manual
      check('explicit delivery after event', c.saved && !c.current ? 'sessionMissing' : 'send', delivery.status)
      if (manual.status === 'prepared') check('explicit event ticket reused', 'stale', manual.take().status)
      if (delivery.status === 'send') {
        check('explicit event destination', [id, subjectId, rowId, c.current, c.history, row === 'waiting' ? 1 : 2],
          [delivery.target.chatId, delivery.target.subjectId, delivery.row.id,
            delivery.target.sessionId, delivery.target.history, delivery.row.attempt])
      }
    }
  }
}

function fork(c: Scenario, seed: Seed) {
  const disk = device(c, new Map(seed.disk.data))
  disk.now()
  const store = disk.screen()
  const opened = store.open(seed.id)
  return { disk, store, view: read(opened), opened }
}

function send(c: Scenario, seed: Seed, manual: boolean, check: Check) {
  const { store, opened } = fork(c, seed)
  let view = read(opened)
  const same = c.saved === c.current && c.history === 'h0'
  const uncertain = c.row === 'sent' || c.row === 'uncertain'
  const mode = manual ? 'explicit' : 'automatic'
  // A missing established session cannot be replaced by silently starting a new chat.
  // A reservation with no session at either end can still make its first send.
  const allowed = manual ? c.current !== null || c.saved === null : same && c.row === 'waiting'
  const target = { chatId: seed.id, subjectId, sessionId: c.current, history: c.history }
  const text = c.row === 'none' ? 'draft' : 'row'
  let result: ConversationResult = opened
  let reviewed = false
  if (manual && c.row === 'none') {
    result = store.enqueue(view)
    if ('view' in result) view = result.view
  }
  const chosen = view.rows[0]?.id ?? seed.rowId
  if (c.row !== 'none' || !manual || view.rows.length) result = store.prepare(view, chosen)
  if (manual && result.status === 'confirmHistory') {
    const shown = result.target
    check('selected for confirmation', chosen, result.rowId)
    check('current progress shown', target, {
      chatId: shown.chatId, subjectId: shown.subjectId, sessionId: shown.sessionId, history: shown.history,
    })
    reviewed = true
    const accepted = result.confirm()
    check('history consent reused', 'stale', result.confirm().status)
    result = accepted
  }
  if (manual && !allowed) check('missing session', 'sessionMissing', result.status)
  if (manual && allowed && !same) check('progress consent', true, reviewed)
  if (manual && uncertain && allowed) check('duplicate warning', 'warnDuplicate', result.status)
  if (manual && result.status === 'warnDuplicate') {
    const warning = result
    result = warning.confirm()
    check('duplicate consent reused', 'stale', warning.confirm().status)
  }
  if (result.status === 'prepared') {
    const ticket = result
    result = ticket.take()
    check(mode + ' ticket reused', 'stale', ticket.take().status)
    const repeat = store.prepare(ticket.view, chosen)
    check(mode + ' repeat without consent', false, repeat.status === 'prepared' || repeat.status === 'send')
    const persisted = read(store.open(seed.id))
    check(mode + ' pending attempt', [[true, 'unconfirmed', uncertain ? 2 : 1]],
      persisted.rows.map(r => [r.id === chosen, r.state, r.attempt]))
    check(mode + ' remaining draft', c.row !== 'none' && c.draft ? 'draft' : undefined, persisted.draft?.text)
  }
  if (allowed) check(mode + ' dispatch', 'send', result.status)
  else check(mode + ' must wait', false, result.status === 'send')
  if (!manual && !same && c.row !== 'none') {
    const reason = c.saved && !c.current ? 'sessionMissing' : c.saved !== c.current ? 'sessionChanged' :
      c.history ? 'historyChanged' : 'historyUnknown'
    check('reason for holding', reason, result.status === 'confirmHistory' ? result.reason : result.status)
  }
  if (result.status === 'send') {
    const { chatId, subjectId, sessionId, history } = result.target
    check(mode + ' destination', target, { chatId, subjectId, sessionId, history })
    check(mode + ' selected row', [true, text, uncertain ? 2 : 1], [result.row.id === chosen, result.row.text, result.row.attempt])
  } else {
    checkWords(check, mode + ' held words', store.open(seed.id), c.row, c.draft ? 'draft' : undefined)
  }
}

function sibling(c: Scenario, seed: Seed, check: Check) {
  const { disk, store, view } = fork({ ...c, current: c.saved, history: 'h0' }, seed)
  const second = read(store.enqueue(read(store.edit(view, words('other row'))))).rows[1]
  disk.live.sessionId = c.current
  disk.live.history = c.history
  const changed = read(store.open(seed.id))
  const review = store.prepare(changed, seed.rowId)
  if (review.status === 'confirmHistory') {
    const ticket = review.confirm()
    check('selected row prepared', 'prepared', ticket.status)
    if (ticket.status === 'prepared') {
      check('selected row sent', 'send', ticket.take().status)
      check('sibling before receipt', 'awaitingReceipt', store.prepare(ticket.view, second.id).status)
      const sessionId = c.current ?? 'issued'
      Object.assign(disk.live, { sessionId, history: 'h2' })
      const accepted = store.received(ticket.view, {
        chatId: seed.id, rowId: seed.rowId, attempt: 1, sessionId, previousHistory: c.history, history: 'h2',
      })
      if (c.history) check('selected receipt', 'editable', accepted.status)
      else {
        check('unproven receipt', 'stale', accepted.status)
        remove(store, read(store.open(seed.id)), seed.rowId, check)
      }
    }
  } else check('unavailable destination', 'sessionMissing', review.status)
  const auto = store.prepare(read(store.open(seed.id)), second.id)
  const actual = auto.status === 'prepared' ? auto.take().status : auto.status
  check('unselected row after confirmation', 'held', actual === 'send' ? actual : 'held')
  check('sibling remains usable', c.saved && !c.current ? 'sessionMissing' : 'confirmHistory', actual)
}

function wrongDestination(c: Scenario, seed: Seed, field: 'chatId' | 'subjectId' | 'role' | 'host', check: Check) {
  // Start with matching evidence, then swap just one identity before consuming the ticket.
  const { disk, store, view } = fork({ ...c, current: c.saved, history: 'h0' }, seed)
  const ready = c.row === 'none' ? read(store.enqueue(view)) : view
  let ticket = store.prepare(ready, ready.rows[0].id)
  if (ticket.status === 'warnDuplicate') ticket = ticket.confirm()
  check(field + ' control', 'prepared', ticket.status)
  Object.assign(disk.live, { [field]: field === 'host' ? 'codex' : 'another' })
  if (ticket.status === 'prepared') {
    check(field + ' changed before dispatch', 'targetChanged', ticket.take().status)
    check(field + ' rejected ticket reused', 'stale', ticket.take().status)
  }
}

function controls(c: Scenario, seed: Seed, check: Check) {
  const { store, disk, view } = fork(c, seed)
  const next = disk.screen()
  transfer(next, store, seed.id, seed.rowId, check)
  const taken = read(next.open(seed.id))
  const edit = next.edit(taken, words('taken over'))
  check('edit after takeover', 'editable', edit.status)
  const persisted = next.open(seed.id)
  checkWords(check, 'takeover edit reread', persisted, c.row, 'taken over')
  const evidence = read(persisted).target
  check('takeover evidence', [c.saved, 'h0'], [evidence.sessionId, evidence.history])
  const copy = fork(c, seed)
  remove(copy.store, copy.view, c.row === 'none' ? undefined : seed.rowId, check)
  checkWords(check, 'confirmed discard', copy.store.open(seed.id), 'none', c.row !== 'none' && c.draft ? 'draft' : undefined)
  check('same chat', seed.id, view.target.chatId)
  send(c, seed, false, check)
  send(c, seed, true, check)
  for (const field of ['chatId', 'subjectId', 'role', 'host'] as const) wrongDestination(c, seed, field, check)
  if (c.row === 'waiting' && (c.saved !== c.current || c.history !== 'h0')) sibling(c, seed, check)
}

test.each(['closed', 'taken', 'typing'])('late receipt with the sender %s across 36 session, history and draft combinations', mode => {
  let tested = 0
  const failures: string[] = []
  for (const c of combinations()) {
    if (c.row !== 'sent' || c.owner !== 'self' || c.event !== 'receipt') continue
    tested++
    const label = [c.saved ?? '-', c.current ?? '-', c.history || '?', c.draft].join('/')
    const check: Check = (step, expected, actual) => {
      if (JSON.stringify(expected) !== JSON.stringify(actual)) {
        failures.push(`${label} ${step}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
      }
    }
    const { disk, store, id, rowId, sent, pending } = seed(c, check)
    if (!sent || !pending) throw new Error('No dispatch')
    const other = disk.screen()
    let draft = c.draft ? 'draft' : undefined
    if (mode === 'closed') store.close()
    else {
      const taken = read(other.takeOver(read(other.open(id))))
      if (mode === 'typing') {
        draft = '  writing\n'
        check('typing', 'editable', other.edit(taken, words(draft)).status)
      }
    }
    const receipt = { chatId: id, rowId, attempt: 1, previousHistory: 'h0', sessionId: 's1', history: 'h1' }
    Object.assign(disk.live, { sessionId: 's1', history: 'h1' })
    const result = store.recordReceipt(sent.target, receipt)
    check('late receipt', draft ? 'editable' : 'cleared', result.status)
    disk.now()
    const restored = other.open(id)
    checkWords(check, 'persisted after receipt', restored, 'none', draft)
    if ('view' in restored) {
      check('no second dispatch', 'stale', other.prepare(restored.view, rowId).status)
      check('keep typing', 'editable', other.edit(restored.view, words('continued')).status)
      checkWords(check, 'continued input', other.open(id), 'none', 'continued')
    }
    check('ticket consumed', 'stale', pending.take().status)
  }
  expect(tested).toBe(36)
  if (failures.length) {
    const count = new Set(failures.map(message => message.split(' ')[0])).size
    throw new Error([`${count}/${tested} failing combinations`, ...failures.slice(0, 3)].join('\n'))
  }
})

test('conversation ownership, recovery and delivery across all 1,728 combinations', () => {
  const tested = new Set<string>()
  const failed = new Set<string>()
  const problems = new Map<string, Set<string>>()
  for (const c of combinations()) {
    const label = [c.saved ?? '-', c.current ?? '-', c.history || '?', c.row, c.draft ? 'draft' : '-', c.owner, c.event].join('/')
    tested.add(label)
    const check: Check = (step, expected, actual) => {
      if (JSON.stringify(expected) === JSON.stringify(actual)) return
      failed.add(label)
      const key = `${step}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
      const cases = problems.get(key) ?? new Set<string>()
      cases.add(label)
      problems.set(key, cases)
    }
    const original = seed(c, check)
    // Independent copies keep a successful discard or receipt from masking delivery defects.
    // With no saved text the controls begin at the first keystroke, never a fabricated empty record.
    if (c.row === 'none' && !c.draft) {
      const typed = { ...c, draft: true }
      controls(typed, seed(typed, check), check)
    } else controls(c, original, check)
    exerciseEvent(c, original, check)
  }
  expect(tested.size).toBe(1728)
  if (failed.size) {
    const details = [...problems].map(([problem, cases]) => `${cases.size} × ${problem} (e.g. ${[...cases][0]})`)
    const groups = new Map<string, number>()
    for (const label of failed) {
      const group = label.split('/').slice(0, 3).join('/')
      groups.set(group, (groups.get(group) ?? 0) + 1)
    }
    throw new Error([`${failed.size}/${tested.size} failing combinations`,
      'saved/current/history/row/draft/owner/event (- absent, ? unknown)',
      [...groups].map(([group, count]) => `${group}: ${count}/96`).join(', '), ...details].join('\n'))
  }
})
