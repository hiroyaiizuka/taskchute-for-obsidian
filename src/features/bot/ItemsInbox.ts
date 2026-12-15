import { TFile, normalizePath, type App } from 'obsidian'
import { listFilesInFolder } from '@/utils/vaultFiles'

/**
 * LEV-505 / LEV-502: the shared mailbox, TaskChute/AI/Items/ — one note per
 * item. The command center's badge counts the items whose `status` is
 * `needs_you`; a bot's cards, a worker AI's questions and an approval all
 * land here, so the count means the same thing on every screen.
 *
 *   ---
 *   kind: card            # card | question | approval | suggestion
 *   status: needs_you     # needs_you | answered | done | dismissed
 *   bot: manager
 *   dedupeKey: stale:Tasks/FAQ.md
 *   title: "「FAQ を足す」は3日止まっています。今週やりますか？"
 *   choices: [今週やる, 来週に回す, やめる]
 *   answer: 今週やる
 *   created: 2026-12-16T07:30:00.000Z
 *   ---
 *   (body: why the bot asks)
 */
export type InboxItemKind = 'card' | 'question' | 'approval' | 'suggestion'
export type InboxItemStatus = 'needs_you' | 'answered' | 'done' | 'dismissed'

export interface InboxItem {
  path: string
  kind: InboxItemKind
  status: InboxItemStatus
  title: string
  bot?: string
  dedupeKey?: string
  choices: string[]
  answer?: string
  created?: string
  /** For a suggestion: the task it would make. */
  taskName?: string
  project?: string
  /** The bot run that asked (its conversation is resumed on this Mac with the answer). */
  runId?: string
  /** What the bot said back to the answer. */
  reply?: string
}

export interface NewInboxItem {
  kind: InboxItemKind
  title: string
  body?: string
  bot?: string
  dedupeKey?: string
  choices?: string[]
  taskName?: string
  project?: string
  status?: InboxItemStatus
  runId?: string
}

const KINDS: readonly InboxItemKind[] = ['card', 'question', 'approval', 'suggestion']
const STATUSES: readonly InboxItemStatus[] = ['needs_you', 'answered', 'done', 'dismissed']

type InboxApp = Pick<App, 'vault' | 'metadataCache' | 'fileManager'>

export function readInboxItem(path: string, fm: Record<string, unknown> | undefined): InboxItem | null {
  if (!fm) return null
  const kind = KINDS.find((k) => k === fm.kind)
  const status = STATUSES.find((s) => s === fm.status)
  if (!kind || !status) return null
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
  return {
    path,
    kind,
    status,
    title: str(fm.title) ?? path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/u, ''),
    bot: str(fm.bot),
    dedupeKey: str(fm.dedupeKey),
    choices: Array.isArray(fm.choices) ? fm.choices.filter((c): c is string => typeof c === 'string') : [],
    answer: str(fm.answer),
    created: str(fm.created),
    taskName: str(fm.taskName),
    project: str(fm.project),
    runId: str(fm.runId),
    reply: str(fm.reply),
  }
}

export class ItemsInbox {
  constructor(
    private readonly app: InboxApp,
    private readonly folder: () => string,
  ) {}

  /** Every item, newest first. */
  list(): InboxItem[] {
    const items: InboxItem[] = []
    for (const file of listFilesInFolder(this.app, this.folder(), { markdownOnly: true, recursive: false })) {
      const item = readInboxItem(file.path, this.app.metadataCache.getFileCache(file)?.frontmatter)
      if (item) items.push(item)
    }
    return items.sort((a, b) => (b.created ?? '').localeCompare(a.created ?? ''))
  }

  needsYouCount(): number {
    return this.list().filter((item) => item.status === 'needs_you').length
  }

  /** Whether a path is in the mailbox (to redraw a badge only when it matters). */
  contains(path: string): boolean {
    return path.startsWith(`${normalizePath(this.folder())}/`)
  }

  /**
   * Adds an item, unless one with the same `dedupeKey` is still open
   * (`needs_you`): a bot that looks twice does not ask twice. Returns the new
   * note, or null when it was a duplicate.
   */
  async add(input: NewInboxItem): Promise<TFile | null> {
    if (input.dedupeKey) {
      const open = this.list().find(
        (item) => item.dedupeKey === input.dedupeKey && (item.status === 'needs_you' || item.status === 'answered'),
      )
      if (open) return null
    }
    const folder = normalizePath(this.folder())
    await ensureFolder(this.app, folder)
    const stamp = new Date()
    const id = `${stamp.toISOString().slice(0, 19).replace(/[-:T]/gu, '')}-${Math.random().toString(36).slice(2, 6)}`
    const fm: Record<string, unknown> = {
      kind: input.kind,
      status: input.status ?? 'needs_you',
      ...(input.bot ? { bot: input.bot } : {}),
      ...(input.dedupeKey ? { dedupeKey: input.dedupeKey } : {}),
      title: input.title,
      ...(input.choices?.length ? { choices: input.choices } : {}),
      ...(input.taskName ? { taskName: input.taskName } : {}),
      ...(input.project ? { project: input.project } : {}),
      ...(input.runId ? { runId: input.runId } : {}),
      created: stamp.toISOString(),
    }
    const yaml = Object.entries(fm)
      .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
      .join('\n')
    return this.app.vault.create(`${folder}/${id}.md`, `---\n${yaml}\n---\n${input.body ?? ''}\n`)
  }

  /** Sets fields of an item (the bot's reply, a new status). */
  async update(path: string, fields: Record<string, unknown>): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path)
    if (!(file instanceof TFile)) return
    await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
      Object.assign(fm, fields)
    })
  }

  /** Records the person's answer: the bot picks it up on its next run. */
  async answer(path: string, answer: string, status: InboxItemStatus = 'answered'): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path)
    if (!(file instanceof TFile)) return
    await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
      fm.status = status
      fm.answer = answer
      fm.answeredAt = new Date().toISOString()
    })
  }
}

async function ensureFolder(app: Pick<App, 'vault'>, folder: string): Promise<void> {
  const parts = folder.split('/')
  for (let i = 1; i <= parts.length; i++) {
    const path = parts.slice(0, i).join('/')
    if (!app.vault.getAbstractFileByPath(path)) {
      await app.vault.createFolder(path).catch(() => undefined)
    }
  }
}
