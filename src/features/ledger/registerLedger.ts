import { Notice, TAbstractFile, TFile, setIcon, type App } from 'obsidian'
import { t } from '@/i18n'
import { extractTaskIdFromFrontmatter } from '@/services/TaskIdManager'
import { watchAiManager } from '@/features/ai-task/watchAiManager'
import type { StructuredRunner } from '@/features/ai-task/structured/StructuredRunner'
import type { AiRunRecord, AiTaskHost } from '@/features/ai-task/types'
import { projectWorkspaceExtras } from '@/features/command-center/ProjectWorkspace'
import { aiRootPath } from '@/features/bot/aiPaths'
import { addMemoryLines } from '@/features/project/project-memory/registerProjectMemory'
import { validateMemoryProposal } from '@/features/project/project-memory/ProjectMemoryStore'
import { ConversationLedger, runAi, type AppThread } from './ConversationLedger'

type LedgerPlugin = {
  app: App
  settings: object
  pathManager: {
    getAiProjectsPath?: () => string
    getTaskFolderPath(): string
    getLogDataPath(): string
    getReviewDataPath(): string
  }
  aiTaskManager?: unknown
  getStructuredRunner?(): StructuredRunner | null
  registerInterval(id: number): number
  register(cb: () => void): void
  registerEvent(ref: ReturnType<App['vault']['on']>): void
}

interface Resumer {
  resumeAgentSession(options: {
    host: AiTaskHost
    sessionId: string
    cwd: string
    name: string
    projectPath?: string
    projectName?: string
  }): Promise<AiRunRecord>
}

const DONE = new Set(['succeeded', 'stopped', 'failed', 'interrupted'])
const HANDLED_KEY = 'taskchute-plus.ledger.closed'

export interface Reflection {
  summary: string
  lines: string[]
}

export const REFLECTION_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string', maxLength: 160 },
    lines: { type: 'array', maxItems: 3, items: { type: 'string', maxLength: 200 } },
  },
  required: ['summary', 'lines'],
}

/** The AI's look back on its work: a one-line summary and up to 3 lines for the memory. */
export function validateReflection(value: unknown): Reflection {
  const v = value as { summary?: unknown; lines?: unknown } | null
  if (typeof v?.summary !== 'string') throw new Error('No summary')
  const summary = v.summary.replace(/\s+/gu, ' ').trim().slice(0, 160)
  if (Array.isArray(v.lines) && v.lines.length > 3) throw new Error('Too many lines')
  const { lines } = validateMemoryProposal({ lines: v.lines })
  return { summary, lines }
}

export function reflectionPrompt(projectName: string): string {
  return t(
    'ledger.reflectionPrompt',
    'Look back on this conversation for the project "{name}". Answer only with JSON: {"summary": "<what was done, in one line>", "lines": ["<at most 3 short lines worth remembering the next time an AI works on this project: facts, decisions, preferences; none that only matter today>"]}.',
    { name: projectName },
  )
}

/**
 * LEV-423: keeps the ledger of every AI conversation of a project. A thread
 * note opens when the AI starts; while it runs, the notes it makes or changes
 * are its artifacts; when it ends, its conversation is asked (reply-only, in a
 * copy) for a one-line summary and what is worth remembering (LEV-422).
 */
export function registerLedger(plugin: LedgerPlugin): void {
  const app = plugin.app
  const ledger = new ConversationLedger(app, plugin.pathManager)
  const appStorage = app as unknown as {
    loadLocalStorage?(key: string): unknown
    saveLocalStorage?(key: string, value: unknown): void
  }
  const stored = appStorage.loadLocalStorage?.(HANDLED_KEY)
  const closed = new Set<string>(Array.isArray(stored) ? stored.filter((v): v is string => typeof v === 'string') : [])
  const markClosed = (id: string) => {
    closed.add(id)
    appStorage.saveLocalStorage?.(HANDLED_KEY, [...closed].slice(-300))
  }

  // What each open conversation made: notes created or changed while it ran.
  const artifacts = new Map<string, Set<string>>()
  const internalRoot = aiRootPath(plugin.pathManager)
  // TaskChute's own folders (tasks, logs, reviews) change while any run goes on.
  const ownRoots = [
    internalRoot,
    plugin.pathManager.getTaskFolderPath(),
    plugin.pathManager.getLogDataPath(),
    plugin.pathManager.getReviewDataPath(),
  ]
  const noteArtifact = (file: TAbstractFile) => {
    if (!(file instanceof TFile) || artifacts.size === 0) return
    const path = file.path
    if (file.extension !== 'md' || path.startsWith('.')) return
    if (ownRoots.some((root) => path.startsWith(`${root}/`))) return
    for (const set of artifacts.values()) set.add(path)
  }
  plugin.registerEvent(app.vault.on('create', noteArtifact))
  plugin.registerEvent(app.vault.on('modify', noteArtifact))

  watchAiManager(plugin, (manager) => {
    const opening = new Set<string>()
    const onChange = () => {
      for (const run of manager.getRuns()) {
        if (!run.projectPath || run.parentRunId !== undefined) continue
        const ai = runAi(run)
        if (!DONE.has(run.status)) {
          if (!artifacts.has(run.id)) artifacts.set(run.id, new Set())
          if (ai && run.sessionId && run.cwd) ledger.saveProvider(run.id, { host: ai, sessionId: run.sessionId, cwd: run.cwd })
          if (!opening.has(run.id) && !closed.has(run.id)) {
            opening.add(run.id)
            void ledger.open(run, { taskId: taskIdOf(app, run.taskPath) }).catch((error: unknown) => {
              console.warn('[Ledger] Could not open the thread', error)
            })
          }
          continue
        }
        if (!artifacts.has(run.id) || closed.has(run.id)) continue
        markClosed(run.id)
        const made = [...(artifacts.get(run.id) ?? [])]
        artifacts.delete(run.id)
        void finish(plugin, ledger, run, made)
      }
    }
    onChange()
    return manager.onChange(onChange)
  })

  projectWorkspaceExtras.push((parent, ctx, project) => {
    const threads = ledger.listForProject(project.path)
    const box = parent.createDiv({ cls: 'tc-pw__threads', attr: { 'data-testid': 'tc-pw-threads' } })
    box.createDiv({ cls: 'tc-pw__threads-head', text: `💬 ${t('ledger.title', 'Past conversations')}` })
    if (threads.length === 0) box.createDiv({ cls: 'tc-pw__empty', text: '—' })
    for (const thread of threads.slice(0, 8)) renderThread(box, ctx.app, plugin, ledger, thread, project.name)
  })
}

function taskIdOf(app: App, taskPath: string): string | null {
  if (!taskPath) return null
  const file = app.vault.getAbstractFileByPath(taskPath)
  const fm = file instanceof TFile ? app.metadataCache.getFileCache(file)?.frontmatter : undefined
  return fm ? extractTaskIdFromFrontmatter(fm) ?? null : null
}

async function finish(plugin: LedgerPlugin, ledger: ConversationLedger, run: AiRunRecord, made: string[]): Promise<void> {
  await ledger.close(run.id, { ended: new Date(run.endedAt ?? Date.now()), artifacts: made }).catch((error: unknown) => {
    console.warn('[Ledger] Could not close the thread', error)
  })
  const runner = plugin.getStructuredRunner?.() ?? null
  if (!runner || !run.sessionId || runAi(run) !== 'claude') return
  const project = run.projectPath ? plugin.app.vault.getAbstractFileByPath(run.projectPath) : null
  const projectName = run.projectName ?? (project instanceof TFile ? project.basename : '')
  try {
    const { value } = await runner.replyOnly({
      prompt: reflectionPrompt(projectName),
      cwd: run.cwd,
      resumeSessionId: run.sessionId,
      forkSession: true,
      schema: REFLECTION_SCHEMA,
      validate: validateReflection,
    })
    if (!value) return
    await ledger.close(run.id, { ended: new Date(run.endedAt ?? Date.now()), summary: value.summary })
    if (project instanceof TFile) await addMemoryLines(plugin, project, projectName, value.lines)
  } catch (error) {
    console.warn('[Ledger] No reflection for the conversation', error)
  }
}

function renderThread(
  parent: HTMLElement,
  app: App,
  plugin: LedgerPlugin,
  ledger: ConversationLedger,
  thread: AppThread,
  projectName: string,
): void {
  const row = parent.createDiv({ cls: 'tc-pw__thread', attr: { 'data-testid': 'tc-pw-thread' } })
  const main = row.createDiv({ cls: 'tc-pw__thread-main' })
  const when = thread.started ? new Date(thread.started) : null
  main.createSpan({
    cls: 'tc-pw__thread-date',
    text: when ? `${when.getMonth() + 1}/${when.getDate()} ${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}` : '',
  })
  main.createSpan({ cls: 'tc-pw__thread-text', text: thread.summary || thread.name })
  const provider = ledger.provider(thread.runId)
  const manager = plugin.aiTaskManager as Partial<Resumer> | undefined
  if (provider && typeof manager?.resumeAgentSession === 'function') {
    const resume = row.createEl('button', {
      cls: 'clickable-icon',
      attr: { type: 'button', 'aria-label': t('ledger.resume', 'Continue this conversation'), 'data-testid': 'tc-pw-thread-resume' },
    })
    setIcon(resume, 'play')
    resume.addEventListener('click', (event) => {
      event.stopPropagation()
      void manager
        .resumeAgentSession!({
          host: provider.host,
          sessionId: provider.sessionId,
          cwd: provider.cwd,
          name: thread.name,
          projectPath: thread.projectPath ?? undefined,
          projectName,
        })
        .catch((error: unknown) => {
          console.warn('[Ledger] Could not resume', error)
          new Notice(t('ledger.resumeFailed', 'Could not continue the conversation.'))
        })
    })
  }
  row.addEventListener('click', () => void app.workspace.openLinkText(thread.path, '', false))
  if (thread.artifacts.length > 0) {
    const made = row.createDiv({ cls: 'tc-pw__thread-artifacts' })
    for (const path of thread.artifacts.slice(0, 5)) {
      const chip = made.createSpan({ cls: 'tc-pw__artifact', text: `📄 ${path.split('/').pop()?.replace(/\.md$/u, '') ?? path}` })
      chip.addEventListener('click', (event) => {
        event.stopPropagation()
        void app.workspace.openLinkText(path, thread.path, false)
      })
    }
  }
}
