import { normalizePath, TFile, type Vault } from 'obsidian'

export interface ThreadMarks {
  pinnedAt?: number
  completedAt?: number
  closedAt?: number
  reopenedAt?: number
}

type MarksVault = Pick<Vault, 'getAbstractFileByPath' | 'read' | 'create' | 'process' | 'on' | 'offref'>

// Vault.process needs a file. Order the first creation and any edits that arrive before it finishes.
const pending = new WeakMap<MarksVault, Map<string, Promise<void>>>()

function timestamp(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 8.64e15) {
    throw new Error('Invalid thread mark time')
  }
  return value
}

function parseMarks(text: string, chatId: string): ThreadMarks {
  const data: unknown = JSON.parse(text)
  if (
    typeof data !== 'object' || data === null ||
    !('version' in data) || data.version !== 1 ||
    !('chatId' in data) || data.chatId !== chatId ||
    Object.keys(data).some((key) => !['version', 'chatId', 'pinnedAt', 'completedAt', 'closedAt', 'reopenedAt'].includes(key))
  ) {
    throw new Error('Invalid thread marks')
  }
  const marks: ThreadMarks = {}
  if ('pinnedAt' in data) marks.pinnedAt = timestamp(data.pinnedAt)
  if ('completedAt' in data) marks.completedAt = timestamp(data.completedAt)
  if ('closedAt' in data) marks.closedAt = timestamp(data.closedAt)
  if ('reopenedAt' in data) marks.reopenedAt = timestamp(data.reopenedAt)
  return marks
}

export class ThreadMarkStore {
  constructor(
    private readonly vault: MarksVault,
    private readonly folder: () => string,
    private readonly ensureFolder: (path: string) => Promise<void>,
  ) {}

  async read(chatId: string): Promise<ThreadMarks> {
    const { path } = this.location(chatId)
    let saving = pending.get(this.vault)?.get(path)
    while (saving) {
      await saving
      saving = pending.get(this.vault)?.get(path)
    }
    const file = this.fileAt(path)
    return file ? parseMarks(await this.vault.read(file), chatId) : {}
  }

  watch(chatId: string, onChange: (marks: ThreadMarks) => void, onError: (error: unknown) => void): () => void {
    const { path } = this.location(chatId)
    let revision = 0
    const refresh = (): void => {
      const current = ++revision
      void this.read(chatId).then(
        (marks) => {
          if (current === revision) onChange(marks)
        },
        (error: unknown) => {
          if (current === revision) onError(error)
        },
      )
    }
    const affects = (changed: string) => changed === path || path.startsWith(`${changed}/`)
    const heard = (file: { path: string }): void => {
      if (affects(file.path)) refresh()
    }
    const refs = [
      this.vault.on('create', heard),
      this.vault.on('modify', heard),
      this.vault.on('delete', heard),
      this.vault.on('rename', (file, from) => {
        if (affects(from) || affects(file.path)) refresh()
      }),
    ]
    refresh()
    return () => {
      revision++
      refs.forEach((ref) => this.vault.offref(ref))
    }
  }

  setPinned(chatId: string, at: number | null): Promise<void> {
    return this.update(chatId, (marks) => {
      if (at === null) delete marks.pinnedAt
      else marks.pinnedAt = timestamp(at)
    })
  }

  complete(chatId: string, at: number): Promise<void> {
    return this.update(chatId, (marks) => {
      marks.completedAt ??= timestamp(at)
    })
  }

  close(chatId: string, at: number): Promise<void> {
    return this.update(chatId, (marks) => {
      marks.closedAt = Math.max(marks.closedAt ?? 0, timestamp(at))
    })
  }

  /** Call only after a confirmed user send. For tasks the caller must match the completed execution to this chat. */
  reopenAfterSend(
    chatId: string,
    sentAt: number,
    target: { kind: 'chat' } | { kind: 'task'; completedAt: number },
  ): Promise<void> {
    return this.update(chatId, (marks) => {
      timestamp(sentAt)
      if (marks.closedAt !== undefined && sentAt <= marks.closedAt) return
      if (target.kind === 'chat') {
        delete marks.closedAt
      } else if (sentAt > timestamp(target.completedAt) && sentAt > (marks.reopenedAt ?? 0)) {
        marks.reopenedAt = sentAt
      }
    })
  }

  private location(chatId: string): { folder: string; path: string } {
    // Runs before LEV-562 had no random suffix.
    if (typeof chatId !== 'string' || !/^ai-run-\d{1,16}-\d{1,16}(?:-[0-9a-f]{8})?$/u.test(chatId)) {
      throw new Error('Invalid chat id')
    }
    const folder = normalizePath(`${this.folder()}/marks`)
    return { folder, path: `${folder}/${chatId}.json` }
  }

  private fileAt(path: string): TFile | null {
    const file = this.vault.getAbstractFileByPath(path)
    if (file === null) return null
    if (!(file instanceof TFile) || file.path !== path) throw new Error('Unexpected thread marks path')
    return file
  }

  private async update(chatId: string, change: (marks: ThreadMarks) => void): Promise<void> {
    const { folder, path } = this.location(chatId)
    const writes = pending.get(this.vault) ?? new Map<string, Promise<void>>()
    pending.set(this.vault, writes)
    const previous = writes.get(path) ?? Promise.resolve()
    const save = () => this.write(chatId, folder, path, change)
    const next = previous.then(save, save)
    writes.set(path, next)
    try {
      await next
    } finally {
      if (writes.get(path) === next) writes.delete(path)
    }
  }

  private async write(chatId: string, folder: string, path: string, change: (marks: ThreadMarks) => void): Promise<void> {
    const encode = (marks: ThreadMarks): string => JSON.stringify({ version: 1, chatId, ...marks })
    let file = this.fileAt(path)
    if (!file) {
      const marks: ThreadMarks = {}
      change(marks)
      if (Object.keys(marks).length === 0) return
      await this.ensureFolder(folder)
      file = this.fileAt(path)
      if (!file) {
        await this.vault.create(path, encode(marks))
        return
      }
    }
    await this.vault.process(file, (text) => {
      const marks = parseMarks(text, chatId)
      const before = encode(marks)
      change(marks)
      const after = encode(marks)
      return after === before ? text : after
    })
  }
}
