import type { App, TFile } from 'obsidian'
import type { TaskChutePluginLike } from '@/types'
import type { AiRunRecord } from '@/features/ai-task/types'
import type { NavProjectInput } from './navModel'
import type { ProjectMemoryReader, ProjectRef } from './projectAi'

/**
 * What the middle of the command center can show, each drawn by its own
 * module: the frame (CommandCenterView) knows only this table. A bot's home
 * and a project's workspace register here; an AI's terminal is the AI pane.
 */
export interface CenterSlotContext {
  plugin: TaskChutePluginLike & { aiTaskManager?: unknown }
  app: App
  view: { refresh(): void }
  startAiIn: (project: ProjectRef) => Promise<void>
  openRun: (runId: string) => void
  runsFor: (projectPath: string) => AiRunRecord[]
  registerDisposer: (dispose: () => void) => void
}

export interface CenterSlots {
  project: (slot: HTMLElement, ctx: CenterSlotContext, input: { file: TFile; project: NavProjectInput }) => Promise<void> | void
  bot: (slot: HTMLElement, ctx: CenterSlotContext, botId: string) => Promise<void> | void
  /** LEV-422: reads a project's memory for the first message of its AIs. */
  memoryReader?: (plugin: CenterSlotContext['plugin']) => ProjectMemoryReader | undefined
}

export const commandCenterSlots: CenterSlots = {
  project: (slot, _ctx, { project }) => {
    slot.empty()
    slot.createEl('h3', { text: `📁 ${project.name}` })
  },
  bot: (slot) => {
    slot.empty()
    slot.createEl('h3', { text: '🤖' })
  },
}

/** Installs the real renderers (called once at load, so the frame has no import cycle). */
export function registerCenterSlots(slots: Partial<CenterSlots>): void {
  Object.assign(commandCenterSlots, slots)
}
