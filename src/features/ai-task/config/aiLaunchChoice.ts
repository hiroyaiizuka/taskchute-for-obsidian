import type { TaskChuteSettings } from '@/types'
import type { AiTaskHost, AiTaskConfig } from '../types'
import type { AiModelCatalog } from '../models/AiModelCatalog'
import { getAiAgent } from '../agents'
import { decodeAiTaskArgs, DEFAULT_AI_EXEC_MODE } from './AiTaskArgsCodec'
import {
  AI_REASONING_BUDGETS, buildReasoningArgs, getAvailableReasoningModes, isSafeAiModelId,
  type AiReasoningBudget,
} from './AiTaskAdvancedOptions'

// A retained runtime and the calling view may come from different bundles.
export class AiPickCancelledError extends Error {
  readonly name = 'AiPickCancelledError'
}

export type AiEffort = 'automatic' | AiReasoningBudget
export interface AiAgentDefaults {
  modelId: string
  effort: AiEffort
}
export type PickedReferencesCheck = (() => boolean) & {
  adopt?: (path: string | null, version?: number) => void
}

export interface AiLaunchChoice extends AiAgentDefaults {
  host: AiTaskHost
  mode: 'advance' | 'brainstorm'
  /** In-memory guard for the linked notes resolved when the picker opened. */
  referencesCurrent?: PickedReferencesCheck
  /** The run Obsidian cut off whose chat starts anew: the timer it left goes on. */
  cutOffRunId?: string
  /** The chat that starts anew was stopped before its AI got the task's own request: it is not asked by itself. */
  holdsRequest?: boolean
}

/**
 * A goal or project session started as an AI task (LEV-607): the plugin, not
 * the task note, chose its first message and the folder it runs in.
 */
export interface AiSessionStart {
  /** The first message; empty when it resumes a conversation. */
  readonly prompt: string
  readonly cwd: string
  /** The CLI's arguments that resume a past conversation, used in place of the launch arguments. */
  readonly resumeArgs?: readonly string[]
  /** The past conversation to go on with, for a run that is a chat. */
  readonly resumeSessionId?: string
}

export interface AiSessionLaunchChoice extends AiLaunchChoice {
  readonly session: AiSessionStart
}

export function isSessionChoice(choice: AiLaunchChoice): choice is AiSessionLaunchChoice {
  return (choice as Partial<AiSessionLaunchChoice>).session !== undefined
}

export function modelEfforts(host: AiTaskHost, modelId: string, catalog: AiModelCatalog): AiReasoningBudget[] {
  const listed = catalog.find(host, modelId)
  const levels = listed?.reasoningLevels
  const modes = getAvailableReasoningModes(host, modelId, { isUnlisted: !listed, levels })
  if (!modes.includes('specified')) return []
  return AI_REASONING_BUDGETS[host].filter(budget => !levels || levels.includes(budget))
}

export function agentDefaults(
  settings: Pick<TaskChuteSettings, 'aiTaskAgentDefaults'>,
  host: AiTaskHost,
  catalog: AiModelCatalog,
): AiAgentDefaults {
  const saved = settings.aiTaskAgentDefaults?.[host]
  const modelId = typeof saved?.modelId === 'string' && isSafeAiModelId(saved.modelId) ? saved.modelId : ''
  const effort = modelEfforts(host, modelId, catalog).find(level => level === saved?.effort) ?? 'automatic'
  return { modelId, effort }
}

export function supportsPickedEffort(
  { host, modelId, effort }: AiLaunchChoice,
  catalog: AiModelCatalog | undefined,
): boolean {
  return !catalog || !modelId || effort === 'automatic' || modelEfforts(host, modelId, catalog).includes(effort)
}

function modelArgs({ host, modelId, effort }: AiLaunchChoice): string[] {
  if (!modelId) return []
  if (!isSafeAiModelId(modelId)) throw new Error('Invalid model')
  return [`--model=${modelId}`, ...buildReasoningArgs(host, effort === 'automatic' ? 'automatic' : 'specified', effort)]
}

export function pickedLaunch(choice: AiLaunchChoice): { host: AiTaskHost; args: string[] } {
  const { host } = choice
  return { host, args: [...getAiAgent(host).execModes[DEFAULT_AI_EXEC_MODE], ...modelArgs(choice)] }
}

/** Only the same agent may inherit the note's execution mode or folder trust. */
export function pickedTaskConfig(note: AiTaskConfig, choice: AiLaunchChoice): AiTaskConfig {
  if (choice.host !== note.host) return { ...note, ...pickedLaunch(choice) }
  if (!choice.modelId) return note
  const decoded = decodeAiTaskArgs(note.host, note.args, isSafeAiModelId)
  const trust = decoded.trustFolder ? getAiAgent(note.host).trustFolderArgs ?? [] : []
  return { ...note, args: [...decoded.execModeTokens, ...trust, ...modelArgs(choice)] }
}
