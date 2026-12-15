import { TFile, normalizePath, type App } from 'obsidian'
import { formatDate } from '@/utils/date'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { readWikilinkPath } from '@/utils/wikilink'
import { aiRootPath, type AiPathSource } from '@/features/bot/aiPaths'
import type { AiRunRecord, AiTaskHost } from '@/features/ai-task/types'

/**
 * LEV-423: the conversation ledger. Each AI conversation of a project (or a
 * task) leaves two records:
 *
 * - an AppThread, a note in the vault (`TaskChute/AI/Threads/`), so every
 *   device sees it: which project and task, which run, a one-line summary,
 *   and links to what it made. It holds no absolute path and no session id;
 * - a ProviderThread, kept on this Mac only: which AI, its session id and the
 *   folder it ran in — what "resume" needs, and nothing another device could use.
 */
export interface AppThread {
  path: string
  threadId: string
  runId: string
  name: string
  projectPath: string | null
  taskId: string | null
  ai: AiTaskHost | null
  started: string
  ended: string | null
  summary: string
  artifacts: string[]
}

export interface ProviderThread {
  host: AiTaskHost
  sessionId: string
  cwd: string
}

const PROVIDER_KEY = 'taskchute-plus.provider-threads'

export function threadsFolderPath(paths: AiPathSource | null | undefined): string {
  return normalizePath(`${aiRootPath(paths)}/Threads`)
}

/** The AI a run talks to: its own host, or the agent in a session's terminal. */
export function runAi(run: Pick<AiRunRecord, 'host' | 'agentHost'>): AiTaskHost | null {
  if (run.agentHost) return run.agentHost
  return run.host === 'shell' ? null : run.host
}

function fileName(name: string, started: Date, threadId: string): string {
  const safe = name.replace(/[\\/:*?"<>|#^[\]]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 60) || 'AI'
  return `${formatDate(started)} ${safe} ${threadId.slice(-6)}.md`
}

type LedgerApp = Pick<App, 'vault' | 'metadataCache' | 'fileManager'> & {
  loadLocalStorage?(key: string): unknown
  saveLocalStorage?(key: string, value: unknown): void
}

export class ConversationLedger {
  constructor(
    private readonly app: LedgerApp,
    private readonly paths: AiPathSource,
  ) {}

  private folder(): string {
    return threadsFolderPath(this.paths)
  }

  /** The thread note of a run, or null. */
  findByRun(runId: string): TFile | null {
    for (const file of listFilesInFolder(this.app, this.folder(), { markdownOnly: true })) {
      if (this.app.metadataCache.getFileCache(file)?.frontmatter?.['run_id'] === runId) return file
    }
    return null
  }

  /** Opens a thread for a run (once). */
  async open(run: AiRunRecord, extra: { taskId?: string | null }): Promise<TFile> {
    const existing = this.findByRun(run.id)
    if (existing) return existing
    const folder = this.folder()
    const parts = folder.split('/')
    for (let i = 1; i <= parts.length; i += 1) {
      const current = parts.slice(0, i).join('/')
      if (!this.app.vault.getAbstractFileByPath(current)) await this.app.vault.createFolder(current)
    }
    const started = new Date(run.startedAt)
    const threadId = `thread-${run.startedAt.toString(36)}-${run.id.slice(-4)}`
    const projectLink = run.projectPath ? `"[[${run.projectPath.replace(/\.md$/u, '')}]]"` : '""'
    // An agent session's tab title can be its shell's; its own name is the one it was started with.
    const name = run.host === 'shell' && !run.agentHost ? run.terminalLabel?.trim() || run.taskName : run.taskName
    const lines = [
      '---',
      'taskchute_kind: ai-thread',
      `thread_id: ${threadId}`,
      `run_id: ${run.id}`,
      `name: ${JSON.stringify(name)}`,
      `project: ${projectLink}`,
      `task_id: ${JSON.stringify(extra.taskId ?? '')}`,
      `ai: ${runAi(run) ?? ''}`,
      `started: ${started.toISOString()}`,
      'ended: ""',
      'summary: ""',
      'artifacts: []',
      '---',
      '',
    ]
    return this.app.vault.create(normalizePath(`${folder}/${fileName(name, started, threadId)}`), lines.join('\n'))
  }

  /** Writes how the conversation ended: when, its summary, and what it made. */
  async close(runId: string, update: { ended: Date; summary?: string; artifacts?: readonly string[] }): Promise<void> {
    const file = this.findByRun(runId)
    if (!file) return
    await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
      fm['ended'] = update.ended.toISOString()
      if (update.summary !== undefined) fm['summary'] = update.summary
      if (update.artifacts) {
        const known = Array.isArray(fm['artifacts']) ? (fm['artifacts'] as unknown[]).filter((v): v is string => typeof v === 'string') : []
        const links = update.artifacts.map((path) => `[[${path}]]`)
        fm['artifacts'] = [...new Set([...known, ...links])]
      }
    })
  }

  /** The project's threads, newest first. */
  listForProject(projectPath: string): AppThread[] {
    const threads: AppThread[] = []
    for (const file of listFilesInFolder(this.app, this.folder(), { markdownOnly: true })) {
      const thread = this.read(file)
      if (thread?.projectPath === projectPath) threads.push(thread)
    }
    return threads.sort((a, b) => b.started.localeCompare(a.started))
  }

  read(file: TFile): AppThread | null {
    const fm = this.app.metadataCache.getFileCache(file)?.frontmatter
    if (!fm || fm['taskchute_kind'] !== 'ai-thread') return null
    const linkpath = readWikilinkPath(fm['project'])
    const project = linkpath ? this.app.metadataCache.getFirstLinkpathDest(linkpath, file.path) : null
    const str = (key: string) => (typeof fm[key] === 'string' ? (fm[key]) : '')
    const artifacts = Array.isArray(fm['artifacts'])
      ? (fm['artifacts'] as unknown[])
          .map((v) => (typeof v === 'string' ? readWikilinkPath(v) ?? v : null))
          .filter((v): v is string => !!v)
      : []
    const ai = str('ai')
    return {
      path: file.path,
      threadId: str('thread_id'),
      runId: str('run_id'),
      name: str('name'),
      projectPath: project?.path ?? null,
      taskId: str('task_id') || null,
      ai: (ai || null) as AiTaskHost | null,
      started: str('started'),
      ended: str('ended') || null,
      summary: str('summary'),
      artifacts,
    }
  }

  // ProviderThreads: this Mac only.
  private providerMap(): Record<string, ProviderThread> {
    const stored = this.app.loadLocalStorage?.(PROVIDER_KEY)
    return stored && typeof stored === 'object' ? (stored as Record<string, ProviderThread>) : {}
  }

  saveProvider(runId: string, thread: ProviderThread): void {
    const map = this.providerMap()
    map[runId] = thread
    const entries = Object.entries(map).slice(-300)
    this.app.saveLocalStorage?.(PROVIDER_KEY, Object.fromEntries(entries))
  }

  provider(runId: string): ProviderThread | null {
    return this.providerMap()[runId] ?? null
  }
}
