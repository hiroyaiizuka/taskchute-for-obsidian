import {
  draftOf, matches, present, sameDestination, validRecord, validTarget,
  type ConversationInput, type ConversationRecord, type ConversationRow, type ConversationTarget,
} from './ConversationRecord'

const key = 'taskchute-plus.conversations.v1'
const registry = Symbol.for(key)

interface Storage {
  loadLocalStorage(key: string): unknown
  saveLocalStorage(key: string, value: unknown): void
}

interface Lease {
  alive(): boolean
}

interface Windows {
  busy: boolean
  owners: Map<string, Lease>
  sequence: number
  listeners: Set<(chatId: string) => void>
  pending: Map<string, { sent: ConversationTarget; receipt: ConversationReceipt }>
}

function shared(vault: object): Windows {
  const scope: { [registry]?: Windows } = vault
  if (!scope[registry]) Object.defineProperty(scope, registry, {
    value: { busy: false, owners: new Map<string, Lease>(), sequence: 0 },
  })
  const windows = scope[registry]!
  // A previous plugin version may already have installed this vault's registry.
  windows.listeners ??= new Set()
  windows.pending ??= new Map()
  return windows
}

type Records = Record<string, unknown>

/** The caller verifies the history transition belongs to this exact delivery attempt. */
export interface ConversationReceipt {
  chatId: string
  rowId: string
  attempt: number
  previousHistory: string
  sessionId: string
  history: string
}

export type ConversationResult =
  | { status: 'editable' | 'existing' | 'elsewhere' | 'targetChanged'; view: ConversationRecord }
  | { status: 'missing' | 'corrupt' | 'unavailable' | 'unsaved' | 'stale' | 'needsImage' | 'empty' }
  | { status: 'cleared' | 'awaitingReceipt' | 'sessionMissing' }
  | { status: 'confirmHistory'; target: ConversationTarget; rowId: string; confirm: () => ConversationResult
      reason: 'sessionChanged' | 'historyChanged' | 'historyUnknown' | 'otherRowConfirmed' }
  | { status: 'confirmDiscard'; original: ConversationRecord; selection: 'record' | { rowId: string }; confirm: () => ConversationResult }
  | { status: 'warnDuplicate'; confirm: () => ConversationResult }
  | { status: 'prepared'; view: ConversationRecord; take: () => ConversationResult }
  | { status: 'send'; target: ConversationTarget; row: ConversationRow }

function once(action: () => ConversationResult): () => ConversationResult {
  let used = false
  return () => {
    if (used) return { status: 'stale' }
    used = true
    return action()
  }
}

function address(slot: string): [string, string] | undefined {
  try {
    const pair: unknown = JSON.parse(slot)
    if (Array.isArray(pair) && pair.length === 2 && present(pair[0]) && present(pair[1]) &&
        JSON.stringify(pair) === slot) return [pair[0], pair[1]]
  } catch {
    return undefined
  }
}

function locate(all: Records, id: string): string | undefined {
  const slots = Object.keys(all).filter(k => address(k)?.[1] === id)
  if (slots.length > 1) throw new Error('Ambiguous conversation')
  return slots[0]
}

function at(all: Records, slot: string): ConversationRecord | undefined {
  const pair = address(slot)
  const record = all[slot]
  if (pair && validRecord(record, pair[1]) && record.target.subjectId === pair[0]) return record
}

/** One instance per open screen. All windows must pass the same vault object and synchronous vault storage. */
export class ConversationStore {
  private readonly windows: Windows
  private closed = false
  private seen?: { view: ConversationRecord; owner: Lease; snapshot: string; live: ConversationTarget | null }

  constructor(
    vault: object,
    private readonly storage: Storage,
    private readonly resolve: (chatId: string) => ConversationTarget | undefined,
    private readonly isOpen: () => boolean,
  ) {
    this.windows = shared(vault)
  }

  private run(action: (all: Records) => ConversationResult, scope: 'screen' | 'receipt' = 'screen'): ConversationResult {
    if (this.windows.busy) return { status: scope === 'receipt' ? 'unsaved' : 'stale' }
    this.windows.busy = true
    try {
      if (scope === 'screen' && !this.alive()) return { status: 'stale' }
      return action(this.load())
    } catch {
      if (scope === 'receipt') return { status: 'unsaved' }
      this.seen = undefined
      return { status: 'unavailable' }
    } finally {
      this.windows.busy = false
    }
  }

  private load(): Records {
    const raw = this.storage.loadLocalStorage(key)
    if (raw == null) return {}
    if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Unreadable conversations')
    return JSON.parse(JSON.stringify(raw)) as Records
  }

  list(): string[] | undefined {
    try {
      return Object.keys(this.load()).flatMap(k => address(k)?.slice(1) ?? [])
    } catch {
      return undefined
    }
  }

  private owner(id: string): Lease | undefined {
    const owner = this.windows.owners.get(id)
    if (owner && !owner.alive()) this.windows.owners.delete(id)
    return this.windows.owners.get(id)
  }

  close(): void {
    this.closed = true
    for (const [id, owner] of this.windows.owners) if (this.mine(owner)) this.windows.owners.delete(id)
    this.seen = undefined
  }

  private readonly alive = () => !this.closed && this.isOpen()
  private mine(owner: Lease): boolean {
    return owner.alive === this.alive
  }

  private show(record: ConversationRecord, takeOver = false): ConversationResult {
    const { chatId } = record.target
    this.seen = undefined
    let live: ConversationTarget | undefined
    try {
      live = this.resolve(chatId)
    } catch {
      return { status: 'targetChanged', view: record }
    }
    if (!this.alive()) return { status: 'stale' }
    if (live !== undefined && !validTarget(live)) return { status: 'targetChanged', view: record }
    let owner = this.owner(chatId)
    if (!owner || takeOver) {
      owner = { alive: this.alive }
      this.windows.owners.set(chatId, owner)
    }
    this.seen = { view: record, owner, snapshot: JSON.stringify(record), live: live ? { ...live } : null }
    if (!this.mine(owner)) return { status: 'elsewhere', view: record }
    return { status: live && sameDestination(record.target, live) ? 'editable' : 'targetChanged', view: record }
  }

  open(id: string): ConversationResult {
    for (const { sent, receipt } of [...this.windows.pending.values()]) {
      if (sent.chatId === id) this.recordReceipt(sent, receipt)
    }
    return this.run(all => {
      const slot = locate(all, id)
      if (!slot) return { status: 'missing' }
      const record = at(all, slot)
      return record ? this.show(record) : { status: 'corrupt' }
    })
  }

  /** Only "editable" saved this input. Keep the screen text on every other result. */
  reserve(subjectId: string, input: ConversationInput, existingChatId?: string, reservedId?: string): ConversationResult {
    if (reservedId !== undefined && (existingChatId !== undefined || !present(reservedId))) return { status: 'stale' }
    return this.run(all => {
      if (existingChatId === undefined) {
        for (const slot of Object.keys(all)) {
          if (address(slot)?.[0] !== subjectId) continue
          const record = at(all, slot)
          if (!record) return { status: 'corrupt' }
          if (record.target.sessionId === null && !record.needsSession) {
            if (reservedId !== undefined && record.target.chatId !== reservedId) return { status: 'stale' }
            return this.existing(record)
          }
        }
      }
      const id = existingChatId ?? reservedId ?? this.runId()
      const slot = locate(all, id)
      if (slot) {
        if (reservedId !== undefined) return { status: 'stale' }
        const record = at(all, slot)
        if (!existingChatId || !record || record.target.subjectId !== subjectId) return { status: 'corrupt' }
        return this.existing(record)
      }
      const target = this.resolve(id)
      if (!validTarget(target) || target.chatId !== id || target.subjectId !== subjectId ||
          (existingChatId === undefined && target.sessionId !== null)) return { status: 'stale' }
      const draft = draftOf(input)
      if (!draft) return { status: 'empty' }
      const record: ConversationRecord = { target: { ...target }, draft, revision: crypto.randomUUID(), rows: [] }
      if (existingChatId && target.sessionId === null) record.needsSession = true
      return this.save(all, record, 'local')
    })
  }

  private existing(record: ConversationRecord): ConversationResult {
    const result = this.show(record)
    return result.status === 'editable' ? { status: 'existing', view: result.view } : result
  }

  private runId(): string {
    const [random] = crypto.getRandomValues(new Uint32Array(1))
    return `ai-run-${Date.now()}-${++this.windows.sequence}-${random.toString(16).padStart(8, '0')}`
  }

  private current(all: Records, view: ConversationRecord,
    operation: 'edit' | 'takeOver' | 'receipt' | 'review' = 'edit'): ConversationRecord | undefined {
    const seen = this.seen
    if (seen?.view !== view || seen.snapshot !== JSON.stringify(view)) return
    if (operation === 'edit' && (!seen.live || !sameDestination(view.target, seen.live))) return
    if (operation === 'receipt' && (!seen.live || !sameDestination(view.target, seen.live) ||
        (view.target.sessionId !== null && view.target.sessionId !== seen.live.sessionId))) return
    const id = view.target.chatId
    const owner = this.owner(id)
    if (operation === 'takeOver') {
      if (this.mine(seen.owner) || (owner && owner !== seen.owner)) return
    } else if (owner !== seen.owner || !this.mine(seen.owner)) return
    const slot = locate(all, id)
    const record = slot && at(all, slot)
    if (record && JSON.stringify(record) === seen.snapshot) return record
  }

  takeOver(view: ConversationRecord): ConversationResult {
    return this.run(all => {
      const record = this.current(all, view, 'takeOver')
      return record ? this.show(record, true) : { status: 'stale' }
    })
  }

  private stillAt(chatId: string, expected: ConversationTarget | null, local: boolean): boolean {
    const live = this.resolve(chatId)
    if (!expected) return live === undefined
    if (!validTarget(live)) return false
    return local ? sameDestination(expected, live) : matches(expected, live) && expected.path === live.path
  }

  private save(all: Records, next: ConversationRecord, scope: 'local' | 'delivery' | 'receipt',
    expected: ConversationTarget | null = next.target): ConversationResult {
    const { chatId, subjectId } = next.target
    const slot = JSON.stringify([subjectId, chatId])
    const updated = { ...all }
    const clear = !next.draft && !next.rows.length
    if (clear) delete updated[slot]
    else {
      if (!validRecord(next, chatId)) return { status: 'unsaved' }
      updated[slot] = next
    }
    const written = JSON.stringify(updated)
    if (JSON.stringify(this.load()) !== JSON.stringify(all)) return { status: scope === 'receipt' ? 'unsaved' : 'stale' }
    if (scope !== 'receipt') {
      if (!this.stillAt(chatId, expected, scope === 'local') || !this.alive()) return { status: 'stale' }
      this.seen = undefined
    }
    try {
      this.storage.saveLocalStorage(key, clear && !Object.keys(updated).length ? null : JSON.parse(written))
      if (JSON.stringify(this.load()) !== written) return { status: 'unsaved' }
    } catch {
      return { status: 'unsaved' }
    }
    if (clear) {
      this.windows.owners.delete(chatId)
      return { status: 'cleared' }
    }
    return scope === 'receipt' ? { status: 'editable', view: next } : this.show(next)
  }

  discard(view: ConversationRecord, selection: 'record' | { rowId: string }): ConversationResult {
    return this.run(all => {
      const record = this.current(all, view, 'review')
      const live = this.seen?.live
      if (!record || live === undefined || !this.stillAt(record.target.chatId, live, true)) return { status: 'stale' }
      const rowId = selection === 'record' ? null : selection.rowId
      if (selection !== 'record' && !record.rows.some(row => row.id === rowId)) return { status: 'stale' }
      return {
        status: 'confirmDiscard', original: view, selection: rowId === null ? 'record' : Object.freeze({ rowId }),
        confirm: once(() => this.run(latest => {
          const current = this.current(latest, view, 'review')
          if (!current) return { status: 'stale' }
          const revision = crypto.randomUUID()
          const next = rowId === null ? { target: current.target, revision, rows: [] } :
            { ...current, revision, rows: current.rows.filter(row => row.id !== rowId) }
          return this.save(latest, next, 'local', live)
        })),
      }
    })
  }

  private change(view: ConversationRecord, edit: (next: ConversationRecord, live: ConversationTarget) => ConversationResult | void,
    receipt?: ConversationReceipt): ConversationResult {
    return this.run(all => {
      const record = this.current(all, view, receipt ? 'receipt' : 'edit')
      if (!record) return { status: 'stale' }
      const live = this.resolve(record.target.chatId)
      if (!validTarget(live) || !sameDestination(record.target, live)) return { status: 'targetChanged', view }
      if (receipt) {
        if (!present(receipt.sessionId) || !present(receipt.previousHistory) || !present(receipt.history) ||
            receipt.chatId !== live.chatId || receipt.previousHistory !== record.target.history ||
            receipt.history !== live.history || receipt.sessionId !== live.sessionId ||
            (record.target.sessionId !== null && record.target.sessionId !== live.sessionId)) return { status: 'stale' }
      }
      const next = { ...record, revision: crypto.randomUUID(), rows: [...record.rows] }
      if (receipt) next.target = { ...live }
      return edit(next, live) ?? this.save(all, next, receipt ? 'delivery' : 'local')
    })
  }

  edit(view: ConversationRecord, input: ConversationInput): ConversationResult {
    return this.change(view, next => {
      const draft = draftOf(input)
      if (draft && next.draft?.requiresConfirmation) draft.requiresConfirmation = true
      next.draft = draft
    })
  }

  enqueue(view: ConversationRecord): ConversationResult {
    return this.change(view, (next, live) => {
      const draft = next.draft
      if (!draft || (!present(draft.text) && !draft.needsImage && !draft.notes)) return { status: 'empty' }
      if (!live.sessionId && (next.target.sessionId || next.needsSession)) return { status: 'sessionMissing' }
      next.rows.push({ ...draft, id: crypto.randomUUID(), state: 'waiting', attempt: 0 })
      delete next.draft
    })
  }

  prepare(view: ConversationRecord, rowId: string, imageReattached = false): ConversationResult {
    const proceed = (shown?: ConversationTarget, retry = false): ConversationResult => this.run(all => {
      const record = this.current(all, view)
      const row = record?.rows.find(r => r.id === rowId)
      if (!record || !row) return { status: 'stale' }
      const live = this.resolve(record.target.chatId)
      if (shown && (!validTarget(live) || !matches(shown, live) || shown.path !== live.path)) return { status: 'stale' }
      if (!validTarget(live) || !sameDestination(record.target, live)) return { status: 'targetChanged', view }
      if (record.rows.some(r => r !== row && r.state === 'unconfirmed')) return { status: 'awaitingReceipt' }
      if (row.needsImage && !imageReattached) return { status: 'needsImage' }
      if (!live.sessionId && (record.target.sessionId || record.needsSession)) return { status: 'sessionMissing' }

      const target = Object.freeze({ ...live })
      const reason = record.target.sessionId !== target.sessionId ? 'sessionChanged' :
        !target.history || !record.target.history ? 'historyUnknown' :
        record.target.history !== target.history ? 'historyChanged' :
        row.requiresConfirmation ? 'otherRowConfirmed' : undefined
      if (reason && !shown) {
        return { status: 'confirmHistory', target, rowId, reason, confirm: once(() => proceed(target)) }
      }
      if (row.state === 'unconfirmed' && !retry) {
        return { status: 'warnDuplicate', confirm: once(() => proceed(target, true)) }
      }

      const next = { ...record, target, revision: crypto.randomUUID(), rows: record.rows.map(r => ({ ...r })) }
      delete next.needsSession
      for (const item of next.rows) {
        if (item.id === rowId) {
          item.state = 'unconfirmed'
          item.attempt++
          delete item.requiresConfirmation
        } else if (reason) item.requiresConfirmation = true
      }
      if (reason && record.draft) next.draft = { ...record.draft, requiresConfirmation: true }
      const saved = this.save(all, next, 'delivery')
      if (saved.status !== 'editable') return saved
      return { status: 'prepared', view: saved.view, take: this.handoff(saved.view, rowId) }
    })
    return proceed()
  }

  /** Finish authentication before prepare and consume immediately in the same synchronous turn. */
  private handoff(view: ConversationRecord, rowId: string): () => ConversationResult {
    let expired = false
    window.queueMicrotask(() => { expired = true })
    return once(() => this.run(all => {
      if (expired) return { status: 'stale' }
      const record = this.current(all, view)
      const row = record?.rows.find(r => r.id === rowId)
      if (!record || !row) return { status: 'stale' }
      const live = this.resolve(record.target.chatId)
      if (!validTarget(live) || !matches(record.target, live) || !this.alive()) return { status: 'targetChanged', view }
      return { status: 'send', target: { ...live }, row }
    }))
  }

  onReceipt(listener: (chatId: string) => void): () => void {
    this.windows.listeners.add(listener)
    return () => { this.windows.listeners.delete(listener) }
  }

  recordReceipt(sent: ConversationTarget, receipt: ConversationReceipt): ConversationResult {
    if (!validTarget(sent) || !present(receipt.rowId) || !Number.isSafeInteger(receipt.attempt) || receipt.attempt < 1 ||
        !present(receipt.sessionId) || !present(receipt.history) || receipt.history === sent.history ||
        !present(receipt.previousHistory) || receipt.previousHistory !== sent.history ||
        receipt.chatId !== sent.chatId || (sent.sessionId !== null && sent.sessionId !== receipt.sessionId)) {
      return { status: 'stale' }
    }
    const { chatId, rowId, attempt, sessionId, history } = receipt
    const result = this.run(all => {
      const slot = locate(all, chatId)
      if (!slot) return { status: 'stale' }
      const record = at(all, slot)
      if (!record) return { status: 'unsaved' }
      if (!matches(record.target, sent) ||
          !record.rows.some(row => row.id === rowId && row.attempt === attempt && row.state === 'unconfirmed')) {
        return { status: 'stale' }
      }
      return this.save(all, {
        ...record, revision: crypto.randomUUID(), target: { ...record.target, sessionId, history },
        rows: record.rows.filter(row => row.id !== rowId),
      }, 'receipt')
    }, 'receipt')
    const proof = JSON.stringify([chatId, rowId, attempt, sent.subjectId, sent.role, sent.host, sent.sessionId, sent.history])
    if (result.status === 'unsaved') {
      this.windows.pending.set(proof, {
        sent: { ...sent }, receipt: { chatId, rowId, attempt, sessionId, history, previousHistory: sent.history },
      })
    } else {
      this.windows.pending.delete(proof)
    }
    if (result.status === 'cleared' || result.status === 'editable') {
      for (const listener of [...this.windows.listeners]) {
        try { listener(chatId) } catch { /* One window cannot prevent the others from refreshing. */ }
      }
    }
    return result
  }

  received(view: ConversationRecord, receipt: ConversationReceipt): ConversationResult {
    return this.change(view, next => {
      const index = next.rows.findIndex(r => r.id === receipt.rowId &&
        r.attempt === receipt.attempt && r.state === 'unconfirmed')
      if (index < 0) return { status: 'stale' }
      next.rows.splice(index, 1)
    }, receipt)
  }
}
