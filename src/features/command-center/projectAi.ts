import { FileSystemAdapter, Notice, TFile, type App } from 'obsidian'
import { t } from '@/i18n'
import type { TaskChutePluginLike } from '@/types'
import type { AiRunRecord, AiTaskHost } from '@/features/ai-task/types'
import { defaultAiLaunch } from '@/features/goal/defaultAiLaunch'
import { ProjectInstructionsStore, aiRoomsRoot } from '@/features/project/instructions/ProjectInstructionsStore'

export type ProjectAiPlugin = Pick<TaskChutePluginLike, 'app' | 'settings' | 'pathManager'> & {
  aiTaskManager?: unknown
}

interface AgentStarter {
  startAgentSession(options: {
    host: AiTaskHost
    cwd: string
    name: string
    prompt: string
    extraArgs?: readonly string[]
    projectPath?: string
    projectName?: string
    promptInstructionsNote?: string
    promptMemoryNote?: string
    sessionId?: string
  }): Promise<AiRunRecord>
}

export interface ProjectRef {
  path: string
  name: string
}

/** A provider of the project's memory (LEV-422); absent: the prompt has none. */
export type ProjectMemoryReader = (project: TFile) => Promise<{ text: string; notePath: string } | null>

function starter(manager: unknown): AgentStarter | null {
  const candidate = manager as Partial<AgentStarter> | null | undefined
  return typeof candidate?.startAgentSession === 'function' ? (candidate as AgentStarter) : null
}

function vaultBase(app: App): string {
  const adapter = app.vault.adapter
  return adapter instanceof FileSystemAdapter ? adapter.getBasePath().replace(/[\\/]+$/u, '') : ''
}

/**
 * LEV-434 (B): an AI started from a project's + — it works for that project,
 * so the project's instructions open its first message (LEV-419), followed by
 * the project's memory as "reference memory" (LEV-422). The run carries the
 * project mark, which puts it under the project in the command center.
 */
export async function startProjectAi(
  plugin: ProjectAiPlugin,
  project: ProjectRef,
  readMemory?: ProjectMemoryReader,
): Promise<AiRunRecord | null> {
  const manager = starter(plugin.aiTaskManager)
  if (!manager) {
    new Notice(t('commandCenter.aiUnavailable', 'Turn on AI tasks to start an AI here.'))
    return null
  }
  const file = plugin.app.vault.getAbstractFileByPath(project.path)
  const store = new ProjectInstructionsStore(plugin.app, aiRoomsRoot(plugin.pathManager))
  const instructions = file instanceof TFile ? await store.read(file) : ''
  const instructionsNote = instructions && file instanceof TFile ? store.findNote(file)?.path : undefined
  const memoryRead = file instanceof TFile && readMemory ? await readMemory(file) : null
  const memory = memoryRead?.text.trim() ?? ''
  const prompt = composeProjectPrompt(project.name, instructions, memory)
  const launch = defaultAiLaunch(plugin.settings)
  // Claude Code takes its session id up front, so the conversation can be
  // found again (LEV-423) and resumed (LEV-422 memory, a bot's answer).
  const sessionId = launch.host === 'claude' ? crypto.randomUUID() : undefined
  try {
    return await manager.startAgentSession({
      host: launch.host,
      extraArgs: sessionId ? [...launch.args, '--session-id', sessionId] : launch.args,
      ...(sessionId ? { sessionId } : {}),
      cwd: vaultBase(plugin.app),
      name: project.name,
      prompt,
      projectPath: project.path,
      projectName: project.name,
      ...(instructionsNote ? { promptInstructionsNote: instructionsNote } : {}),
      ...(memory && memoryRead ? { promptMemoryNote: memoryRead.notePath } : {}),
    })
  } catch (error) {
    console.error('[CommandCenter] Could not start the AI', error)
    new Notice(t('commandCenter.startFailed', 'Could not start the AI.'))
    return null
  }
}

/** The first message of a project's AI: instructions first, then memory, then the ask. */
export function composeProjectPrompt(name: string, instructions: string, memory: string): string {
  const parts = [t('commandCenter.prompt.intro', 'You are working on the project "{name}".', { name })]
  if (instructions) {
    parts.push(`## ${t('commandCenter.prompt.instructions', 'Project instructions')}\n\n${instructions}`)
  }
  if (memory) {
    parts.push(`## ${t('commandCenter.prompt.memory', 'Reference memory')}\n\n${memory}`)
  }
  parts.push(t('commandCenter.prompt.ask', 'Say in one line that you have read the above, then ask what to work on.'))
  return parts.join('\n\n')
}
