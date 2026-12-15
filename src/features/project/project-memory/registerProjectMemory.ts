import { Notice, TFile, setIcon, type App } from 'obsidian'
import { t } from '@/i18n'
import { formatDate } from '@/utils/date'
import { registerCenterSlots } from '@/features/command-center/centerSlots'
import { projectWorkspaceExtras } from '@/features/command-center/ProjectWorkspace'
import { aiRoomsRoot } from '@/features/project/instructions/ProjectInstructionsStore'
import { watchAiManager } from '@/features/ai-task/watchAiManager'
import type { StructuredRunner } from '@/features/ai-task/structured/StructuredRunner'
import type { AiRunRecord } from '@/features/ai-task/types'
import {
  MEMORY_PROPOSAL_SCHEMA,
  ProjectMemoryStore,
  validateMemoryProposal,
} from './ProjectMemoryStore'

type MemoryPlugin = {
  app: App
  settings: object
  pathManager: { getAiProjectsPath?: () => string }
  aiTaskManager?: unknown
  getStructuredRunner?(): StructuredRunner | null
  registerInterval(id: number): number
  register(cb: () => void): void
}

const DONE_STATUSES = new Set(['succeeded', 'stopped'])
const HANDLED_KEY = 'taskchute-plus.project-memory.handled'

function memoryStore(plugin: MemoryPlugin): ProjectMemoryStore {
  return new ProjectMemoryStore(plugin.app, aiRoomsRoot(plugin.pathManager))
}

/** The question asked after an AI's work, in a copy of its conversation, with no tools. */
export function memoryProposalPrompt(projectName: string): string {
  return t(
    'projectMemory.proposalPrompt',
    'Looking back on this conversation for the project "{name}": what is worth remembering the next time an AI works on it? Give at most 3 short lines (facts, decisions, preferences), none that only matter today. If nothing is worth keeping, give none. Answer only with JSON: {"lines": ["..."]}.',
    { name: projectName },
  )
}

/**
 * LEV-422: each project AI gets the project's memory; when an AI of a project
 * has finished, its conversation is asked (reply-only, in a copy) what is
 * worth keeping, and TaskChute appends those lines to the memory.
 */
export function registerProjectMemory(plugin: MemoryPlugin): void {
  registerCenterSlots({
    memoryReader: () => async (project: TFile) => {
      const store = memoryStore(plugin)
      const note = store.findNote(project)
      if (!note) return null
      const text = await store.read(project)
      return text ? { text, notePath: note.path } : null
    },
  })

  // The workspace shows the memory under the AI part, with a pencil to open it.
  projectWorkspaceExtras.push(async (parent, ctx, project) => {
    const file = plugin.app.vault.getAbstractFileByPath(project.path)
    if (!(file instanceof TFile)) return
    const store = memoryStore(plugin)
    const text = await store.read(file)
    const box = parent.createDiv({ cls: 'tc-pw__memory', attr: { 'data-testid': 'tc-pw-memory' } })
    const head = box.createDiv({ cls: 'tc-pw__memory-head' })
    head.createSpan({ text: `🧠 ${t('projectMemory.title', 'Memory')}` })
    const edit = head.createEl('button', {
      cls: 'clickable-icon',
      attr: { type: 'button', 'aria-label': t('projectMemory.open', 'Open the memory') },
    })
    setIcon(edit, 'pencil')
    edit.addEventListener('click', () => {
      void store.ensure(file, t('projectMemory.title', 'Memory')).then((note) => {
        void ctx.app.workspace.getLeaf('tab').openFile(note)
      })
    })
    const lines = text
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'))
    const list = box.createDiv({ cls: 'tc-pw__memory-lines' })
    if (lines.length === 0) list.createDiv({ cls: 'tc-pw__empty', text: '—' })
    for (const line of lines.slice(-6)) list.createDiv({ cls: 'tc-pw__memory-line', text: line })
  })

  const appStorage = plugin.app as unknown as {
    loadLocalStorage?(key: string): unknown
    saveLocalStorage?(key: string, value: unknown): void
  }
  const stored = appStorage.loadLocalStorage?.(HANDLED_KEY)
  const handled = new Set<string>(Array.isArray(stored) ? stored.filter((v): v is string => typeof v === 'string') : [])
  const remember = (id: string) => {
    handled.add(id)
    appStorage.saveLocalStorage?.(HANDLED_KEY, [...handled].slice(-200))
  }

  watchAiManager(plugin, (manager) => {
    const seenOpen = new Set<string>()
    const onChange = () => {
      for (const run of manager.getRuns()) {
        if (!run.projectPath || !run.sessionId) continue
        if (!DONE_STATUSES.has(run.status)) {
          seenOpen.add(run.id)
          continue
        }
        // Only runs this session watched finish, so a reload does not ask again.
        if (!seenOpen.has(run.id) || handled.has(run.id)) continue
        remember(run.id)
        void proposeMemory(plugin, run)
      }
    }
    onChange()
    return manager.onChange(onChange)
  })
}

async function proposeMemory(plugin: MemoryPlugin, run: AiRunRecord): Promise<void> {
  const runner = plugin.getStructuredRunner?.() ?? null
  const project = run.projectPath ? plugin.app.vault.getAbstractFileByPath(run.projectPath) : null
  if (!runner || !(project instanceof TFile) || !run.sessionId) return
  try {
    const { value } = await runner.replyOnly({
      prompt: memoryProposalPrompt(run.projectName ?? project.basename),
      cwd: run.cwd,
      resumeSessionId: run.sessionId,
      forkSession: true,
      schema: MEMORY_PROPOSAL_SCHEMA,
      validate: validateMemoryProposal,
    })
    const lines = value?.lines ?? []
    if (lines.length === 0) return
    const added = await memoryStore(plugin).appendAiLines(project, lines, {
      title: t('projectMemory.title', 'Memory'),
      heading: t('projectMemory.aiHeading', 'Added by AI'),
      date: formatDate(new Date()),
    })
    if (added > 0) {
      new Notice(t('projectMemory.added', 'Added {count} lines to the memory of "{name}".', { count: String(added), name: run.projectName ?? project.basename }))
    }
  } catch (error) {
    console.warn('[ProjectMemory] No memory proposal', error)
  }
}
