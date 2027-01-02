/**
 * A run's model, effort and way of asking, as the settings of its
 * conversation. Task notes keep them as CLI arguments (`ai_task_args`); over
 * ACP each is an option the agent offers once the conversation is open.
 */

import type { SessionConfigOption } from '@agentclientprotocol/sdk'
import { getAcpAgent } from '../acp/acpAgents'
import { isSafeAiModelId } from '../config/AiTaskAdvancedOptions'
import { decodeAiTaskArgs, leavesExecMode } from '../config/AiTaskArgsCodec'
import { getAiAgent } from '../agents'
import type { AiTaskHost } from '../types'

/** The kinds of setting a conversation starts with, in the order they are set: a model decides the efforts there are. */
const CATEGORIES = ['model', 'thought_level', 'mode'] as const

export type ChatSettingCategory = (typeof CATEGORIES)[number]
export type ChatLaunchSettings = Partial<Record<ChatSettingCategory, string>>

export function chatLaunchSettings(host: AiTaskHost, args: readonly string[]): ChatLaunchSettings {
  const decoded = decodeAiTaskArgs(host, args, isSafeAiModelId)
  const effort =
    decoded.reasoningMode === 'specified'
      ? decoded.reasoningBudget
      : decoded.reasoningMode === 'ultra'
        ? getAiAgent(host).reasoning?.ultraValue
        : undefined
  const { modes } = getAcpAgent(host)
  // One without modes always asks: `allowsEverything` answers for the user, and that "auto" is missing is said.
  const named = modes ? modes[decoded.execModeId] : decoded.execModeId === 'auto' ? decoded.execModeId : undefined
  const mode = leavesExecMode(host, decoded) ? undefined : named
  return {
    ...(decoded.modelId ? { model: decoded.modelId } : {}),
    ...(effort ? { thought_level: effort } : {}),
    ...(mode ? { mode } : {}),
  }
}

/** Whether the user's choice to skip permissions has to be carried out here, for an agent that has no such mode. */
export function allowsEverything(host: AiTaskHost, args: readonly string[]): boolean {
  return !getAcpAgent(host).modes && decodeAiTaskArgs(host, args, isSafeAiModelId).execModeId === 'skip-permissions'
}

export interface ChatChoice {
  value: string
  name: string
  description?: string | null
}

/** The permission a past chat goes on in. */
export interface NextMode extends ChatChoice {
  /** Looks at its record again before the message goes: another window can have changed it since. */
  recheck?(): Promise<ChatChoice | undefined>
  /** Asked for while the chat ran, and refused: it is still in a wider one. */
  isRefused?: true
  /** The person chose it while nothing was connected, for this chat alone. */
  isPicked?: true
}

/** How much is done without asking, from the least. Claude Code asks before each change in both of its first two. */
const WIDTHS: Readonly<Record<string, number>> = {
  'read-only': 0, plan: 1, default: 1, 'workspace-write': 1, acceptEdits: 2, auto: 3, agent: 3, bypassPermissions: 4, 'agent-full-access': 4,
}

export function isNarrowerMode(mode: string, than: string): boolean {
  return WIDTHS[mode] < WIDTHS[than]
}

/** The choices of a setting, without the headings some agents group them under. */
export function choicesOf(option: SessionConfigOption): ChatChoice[] {
  if (option.type !== 'select') return []
  return option.options.flatMap((entry) => ('options' in entry ? entry.options : [entry]))
}

/** The next setting to change so that the conversation has `wanted`; null when it is as close as it gets. */
export function nextSetting(
  options: readonly SessionConfigOption[],
  wanted: ChatLaunchSettings,
  tried: ReadonlySet<ChatSettingCategory>,
): { category: ChatSettingCategory; id: string; value: string } | null {
  for (const category of CATEGORIES) {
    const value = wanted[category]
    if (value === undefined || tried.has(category)) continue
    const setting = findSetting(options, category, value)
    if (setting) {
      if (setting.option.currentValue !== setting.value) return { category, id: setting.option.id, value: setting.value }
      continue
    }
    // An agent may take the full id of a model that it does not list.
    const model = category === 'model' ? options.find((option) => option.category === category) : undefined
    if (model) return { category, id: model.id, value }
  }
  return null
}

/** Settings of `wanted` that the agent has no choice for. */
export function missingSettings(
  options: readonly SessionConfigOption[],
  wanted: ChatLaunchSettings,
): ChatSettingCategory[] {
  return CATEGORIES.filter((category) => {
    const value = wanted[category]
    return value !== undefined && !findSetting(options, category, value)
  })
}

function findSetting(
  options: readonly SessionConfigOption[],
  category: ChatSettingCategory,
  value: string,
): { option: SessionConfigOption; value: string } | undefined {
  for (const option of options) {
    if (option.category !== category) continue
    const choices = choicesOf(option)
    // An agent may list `opus` with what comes after it, such as `opus[1m]`.
    const choice =
      choices.find((candidate) => candidate.value === value) ??
      choices.find((candidate) => candidate.value.startsWith(`${value}[`))
    if (choice) return { option, value: choice.value }
  }
  // Claude has `ultracode` as a switch of its own rather than as an effort.
  const own = options.find((option) => option.id === value)
  return own && choicesOf(own).some((choice) => choice.value === 'on') ? { option: own, value: 'on' } : undefined
}
