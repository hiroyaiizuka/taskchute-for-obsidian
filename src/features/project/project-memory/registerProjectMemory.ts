import { Notice, TFile, setIcon, type App } from 'obsidian'
import { t } from '@/i18n'
import { formatDate } from '@/utils/date'
import { registerCenterSlots } from '@/features/command-center/centerSlots'
import { projectWorkspaceExtras } from '@/features/command-center/ProjectWorkspace'
import { aiRoomsRoot } from '@/features/project/instructions/ProjectInstructionsStore'
import { ProjectMemoryStore } from './ProjectMemoryStore'

type MemoryPlugin = {
  app: App
  settings: object
  pathManager: { getAiProjectsPath?: () => string }
}


function memoryStore(plugin: MemoryPlugin): ProjectMemoryStore {
  return new ProjectMemoryStore(plugin.app, aiRoomsRoot(plugin.pathManager))
}

/**
 * LEV-422: each project AI gets the project's memory, and the workspace shows
 * it. What an AI proposes to keep is appended after its run (see the ledger).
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

}

/** Appends the AI's lines to the project's memory and says so (LEV-422). */
export async function addMemoryLines(
  plugin: Pick<MemoryPlugin, 'app' | 'pathManager'>,
  project: TFile,
  projectName: string,
  lines: readonly string[],
): Promise<number> {
  if (lines.length === 0) return 0
  const added = await memoryStore(plugin as MemoryPlugin).appendAiLines(project, lines, {
    title: t('projectMemory.title', 'Memory'),
    heading: t('projectMemory.aiHeading', 'Added by AI'),
    date: formatDate(new Date()),
  })
  if (added > 0) {
    new Notice(t('projectMemory.added', 'Added {count} lines to the memory of "{name}".', { count: String(added), name: projectName }))
  }
  return added
}
