import { t } from '@/i18n'
import { getAcpAgent, MANUAL_MODE_OPTION } from '@/features/ai-task/acp/acpAgents'
import { getAiAgent } from '@/features/ai-task/agents'
import type { ChatConversation } from '@/features/ai-task/chat/ChatConversation'
import { splitReply } from '@/features/ai-task/chat/replyBlocks'
import { choicesOf } from '@/features/ai-task/chat/chatLaunchSettings'
import { buildReasoningArgs, isSafeAiModelId } from '@/features/ai-task/config/AiTaskAdvancedOptions'
import type { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import type { AiRunRecord, AiStreamEvent } from '@/features/ai-task/types'
import { MAX_REPORT } from './botPrompt'
import type { BotJob, BotJobHost, BotJobPermission } from './botTypes'

export interface ScheduledTaskLiveState {
  status: 'running' | 'waiting'
  chatRunId: string | null
  detail: string
}

export interface ScheduledWaitingItem {
  botId: string
  jobId: string
  jobName: string
  chatRunId: string
  detail: string
}

/** A schedule's chat and the run it is in. */
export interface TaskChat {
  record: AiRunRecord
  conversation: ChatConversation
}

const ACTIVE_RUN_STATUSES: ReadonlySet<AiRunRecord['status']> = new Set(['starting', 'running'])

/**
 * Takes a lock that all windows of this vault share, and gives how to let go of
 * it; null while another window has it. It is let go of by itself when the
 * window ends. Without Web Locks each window is on its own.
 */
export async function takeLock(name: string): Promise<(() => void) | null> {
  const locks = (window.navigator as { locks?: LockManager }).locks
  if (!locks) return () => undefined
  return new Promise((resolve, reject) => {
    locks
      .request(name, { ifAvailable: true }, (lock) => {
        if (!lock) {
          resolve(null)
          return undefined
        }
        return new Promise<void>((release) => resolve(release))
      })
      .catch(reject)
  })
}

/** CLI arguments for `startAgentSession`, matching the AI task modal's shapes. */
export function buildScheduledTaskArgs(
  host: BotJobHost,
  job: Pick<BotJob, 'aiModel' | 'aiEffort'>,
  permission: BotJobPermission,
): string[] {
  const modeArgs = getAiAgent(host).execModes[permission]
  const model = job.aiModel && isSafeAiModelId(job.aiModel) ? job.aiModel : null
  const effortArgs =
    !model || !job.aiEffort
      ? []
      : job.aiEffort === 'ultra'
        ? buildReasoningArgs(host, 'ultra', '')
        : buildReasoningArgs(host, 'specified', job.aiEffort)
  return [...modeArgs, ...(model ? [`--model=${model}`] : []), ...effortArgs]
}

/** "Cleanup 9:00", "Cleanup 15:30". */
export function scheduledChatName(jobName: string, at: Date): string {
  return `${jobName} ${at.getHours()}:${String(at.getMinutes()).padStart(2, '0')}`
}

/** Waits until an opened conversation finishes initial client/session/settings setup. */
export async function waitUntilChatOpened(conversation: ChatConversation, signal: AbortSignal): Promise<void> {
  await waitWhile(conversation, ({ phase }) => phase.kind === 'opening' || (phase.kind === 'setup' && phase.checking), signal)
  if (!signal.aborted && conversation.phase.kind === 'idle') {
    await conversation.waitForSettings(signal)
  }
}

/** Waits until the agent has what the user wrote in it before the schedule did, or is not about to be given it. */
export async function waitUntilUserWasHeard(conversation: ChatConversation, signal: AbortSignal): Promise<void> {
  await waitWhile(conversation, ({ phase, deliveries }) => phase.kind === 'working' && !deliveries.some(wasGiven), signal)
}

async function waitWhile(conversation: ChatConversation, isSo: (conversation: ChatConversation) => boolean, signal: AbortSignal): Promise<void> {
  if (!isSo(conversation) || signal.aborted) return
  await new Promise<void>((resolve) => {
    const done = (): void => {
      signal.removeEventListener('abort', done)
      off()
      resolve()
    }
    const off = conversation.onChange(() => {
      if (!isSo(conversation)) done()
    })
    signal.addEventListener('abort', done, { once: true })
  })
}

/**
 * Whether the chat really has the permission that was asked for. The user's own
 * settings of the agent may allow more, and an agent that cannot change goes on
 * with those.
 */
export function holdsPermission(conversation: ChatConversation, host: BotJobHost, permission: BotJobPermission): boolean {
  const expected = getAcpAgent(host).modes?.[permission]
  if (!expected || conversation.allowsEverything || conversation.permissionChange !== undefined) return false
  const option = conversation.options.find(({ category }) => category === 'mode')
  return (
    option?.type === 'select' &&
    option !== MANUAL_MODE_OPTION &&
    option.currentValue === expected &&
    choicesOf(option).some(({ value }) => value === expected)
  )
}

export function permissionFailedText(): string {
  return t('bot.run.permissionFailed', 'Did not start because the chosen permission mode could not be set')
}

/** Failure message when an opened conversation is not in `idle` before the first send. */
export function openingFailureText(conversation: ChatConversation): string {
  if (conversation.phase.kind === 'signIn') return t('bot.run.signIn', 'The AI is signed out')
  if (conversation.phase.kind === 'setup') return t('bot.run.setup', 'The AI is not ready to use')
  if (conversation.phase.kind === 'interrupted') {
    const { message } = conversation.phase
    return message === conversation.unconfirmedModeLabel ? permissionFailedText() : (message ?? '')
  }
  return ''
}

/** Whether the user wrote in it too: all but the schedule's own message, which is `message`. */
export function userTookOver({ deliveries }: ChatConversation, message: symbol | undefined): boolean {
  return deliveries.some((delivery) => delivery.message !== message)
}

/** Whether the agent was given it, and may be at work. One that turned it down, as nobody was signed in, is given it again later. */
export function isHandedOver({ deliveries }: ChatConversation, message: symbol | undefined): boolean {
  return deliveries.some((delivery) => delivery.message === message && wasGiven(delivery))
}

function wasGiven({ handed, evidence }: ChatConversation['deliveries'][number]): boolean {
  return handed && evidence !== 'authRefused'
}

/** Whether the agent was given what the user wrote in it. */
export function hasUserWords({ deliveries }: ChatConversation, message: symbol | undefined): boolean {
  return deliveries.some((delivery) => delivery.message !== message && wasGiven(delivery))
}

/** Whether only the schedule was heard in it so far; what the user wrote meanwhile still waits. */
export function isFirstTurn({ items }: ChatConversation): boolean {
  return items.filter(({ kind }) => kind === 'user').length <= 1
}

/** The title of the open permission request waiting on the user, if any. */
export function openPermissionDetail(conversation: ChatConversation): string {
  for (let index = conversation.items.length - 1; index >= 0; index -= 1) {
    const item = conversation.items[index]
    if (item.kind === 'permission' && item.answer === undefined) return item.title.trim()
  }
  return ''
}

function resultOf({ events }: AiRunRecord): Extract<AiStreamEvent, { kind: 'result' }> | undefined {
  return events.find((event): event is Extract<AiStreamEvent, { kind: 'result' }> => event.kind === 'result')
}

/** The chat of a run while its agent is there, or can be asked for; undefined once it is over. */
export function activeChat(
  manager: Pick<AiTaskManager, 'getRun' | 'getConversation'> | undefined,
  chatRunId: string | null | undefined,
): TaskChat | undefined {
  const record = chatRunId ? manager?.getRun(chatRunId) : undefined
  if (!record || !ACTIVE_RUN_STATUSES.has(record.status)) return undefined
  const conversation = manager?.getConversation(record.id)
  return conversation && conversation.phase.kind !== 'ended' && conversation.phase.kind !== 'interrupted' ? { record, conversation } : undefined
}

/** Whether the schedule was answered. What the user goes on to say there is not part of it. */
export function hasFirstTurnEnded({ record, conversation }: TaskChat): boolean {
  return resultOf(record) !== undefined && (conversation.phase.kind !== 'working' || !isFirstTurn(conversation))
}

/** What its run says: the last thing the agent said, or what went wrong. */
export function firstTurnOutcome({ record, conversation: { items } }: TaskChat): { status: 'done' | 'failed'; text: string } {
  const result = resultOf(record)
  const isDone = result?.subtype === 'end_turn' && !result.isError
  const reply = items.flatMap((item) => (item.kind === 'reply' ? [splitReply(item.text).text.trim()] : [])).at(-1) ?? ''
  const error = items.flatMap((item) => (item.kind === 'notice' && item.tone === 'error' ? [item.text.trim()] : [])).at(-1)
  return { status: isDone ? 'done' : 'failed', text: ((!isDone && error) || reply).slice(0, MAX_REPORT) }
}

export function withDowngradeNote(text: string): string {
  const note = t('bot.run.skipDowngraded', 'Ran in auto mode because skip permissions is not allowed for this schedule on this computer.')
  return text ? `${note}\n\n${text}` : note
}
