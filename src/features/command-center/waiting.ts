import { getFrontMatterInfo, parseYaml, TFile, TFolder, type Vault } from 'obsidian'
import type { TaskChutePluginLike } from '@/types'

function text(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function utc(value: unknown): boolean {
  if (value instanceof Date) return Number.isFinite(value.getTime())
  if (!text(value) || !/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d.*(?:Z|[+-]00:?00)$/u.test(value)) return false
  const date = new Date(value)
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value.slice(0, 10))
}

export function isWaiting(id: string, note: string): boolean {
  if (!/^[a-z]-[a-z0-9_-]{1,126}$/u.test(id)) return false
  try {
    const info = getFrontMatterInfo(note)
    if (!info.exists) return false
    const data = parseYaml(info.frontmatter) as Record<string, unknown> | null
    if (!data || data.schemaVersion !== 1 || data.itemId !== id || data.status !== 'needs_you'
      || !utc(data.createdAt) || !text(data.dedupeKey) || !text(data.question)
      || !Array.isArray(data.options) || !data.options.length || !data.options.every(text)
      || 'answer' in data || 'answeredAt' in data || 'answeredVia' in data) return false
    if (data.kind === 'card') return text(data.bot)
    if (data.kind !== 'question' || !text(data.runId) || data.options.length < 2) return false
    const fromTask = text(data.taskId) && data.bot === undefined
    const fromBot = text(data.bot) && data.taskId === undefined
    return (fromTask || fromBot)
      && (data.recommend === undefined || (text(data.recommend) && data.options.includes(data.recommend)))
      && (data.project === undefined || text(data.project))
  } catch {
    return false
  }
}

function itemsPath(plugin: TaskChutePluginLike): string {
  const logs = plugin.pathManager.getAiLogsPath?.() || 'TaskChute/AI/Logs'
  return logs.slice(0, logs.lastIndexOf('/')) + '/Items'
}

// Read the note itself: vault events can precede metadata cache updates.
export async function waitingCount(vault: Vault, path: string): Promise<number> {
  const folder = vault.getAbstractFileByPath(path)
  if (!(folder instanceof TFolder)) return 0
  let count = 0
  for (const file of [...folder.children]) {
    if (!(file instanceof TFile) || file.extension !== 'md') continue
    try {
      if (isWaiting(file.basename, await vault.read(file))) count++
    } catch {
      // The file may already be gone, or unreadable. Keep the other items.
    }
  }
  return count
}

// One reader per plugin, shared by all open headers. Serialize scans so an
// earlier read cannot overwrite the result of a later answer or move.
export class WaitingCount {
  private readonly listeners = new Set<(count: number) => void>()
  private count = 0
  private pending = false
  private scanning = false

  constructor(private readonly plugin: TaskChutePluginLike) {}

  subscribe(listener: (count: number) => void): () => void {
    this.listeners.add(listener)
    listener(this.count)
    this.refresh()
    return () => this.listeners.delete(listener)
  }

  changed(path: string): void {
    const folder = itemsPath(this.plugin)
    if (path === folder || path.startsWith(folder + '/') || folder.startsWith(path + '/')) this.refresh()
  }

  refresh(): void {
    if (!this.listeners.size) return
    this.pending = true
    if (!this.scanning) void this.scan()
  }

  private async scan(): Promise<void> {
    this.scanning = true
    try {
      while (this.pending && this.listeners.size) {
        this.pending = false
        const count = await waitingCount(this.plugin.app.vault, itemsPath(this.plugin))
        if (this.pending) continue
        this.count = count
        this.listeners.forEach((listener) => listener(count))
      }
    } finally {
      this.scanning = false
    }
  }
}
