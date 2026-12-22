import type { AiTaskHost } from '../types'
import type { ChatConversation, ChatConversationDeps } from './ChatConversation'

/** Longer than any answer takes; an agent that hangs is not waited for all day. */
const ANSWER_TIMEOUT_MS = 15 * 60_000

export interface AiAskOptions extends Pick<ChatConversationDeps, 'env' | 'settings' | 'instructions'> {
  host: AiTaskHost
  cwd: string
  message: string
  signal?: AbortSignal
}

/** Why there is no answer. `host`, `setup` and `signIn` are for the user to put right. */
export type AiAskProblem = 'host' | 'setup' | 'signIn' | 'stopped' | 'failed'

export class AiAskError extends Error {
  constructor(
    readonly problem: AiAskProblem,
    message: string = problem,
  ) {
    super(message)
    this.name = 'AiAskError'
  }
}

/** Sends `message` as the only one of a new conversation, and gives the last thing the agent said. */
export function answerOf(conversation: ChatConversation, message: string, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const fail = (problem: AiAskProblem, text?: string): void => done(() => reject(new AiAskError(problem, text)))
    const stop = (): void => fail('stopped')
    const timer = window.setTimeout(() => fail('failed', 'No answer in time'), ANSWER_TIMEOUT_MS)
    // It is idle before it starts, too.
    let hasStarted = false
    const unwatch = conversation.onChange(() => {
      const { phase, items } = conversation
      hasStarted ||= phase.kind !== 'idle'
      if (!hasStarted) return
      if (phase.kind === 'signIn') fail('signIn')
      else if (phase.kind === 'setup' && !phase.checking) fail('setup')
      else if (phase.kind === 'interrupted') fail('failed', phase.message)
      else if (phase.kind === 'ended') stop()
      else if (phase.kind === 'idle') {
        const reply = items.reduce<string | null>((last, item) => (item.kind === 'reply' ? item.text : last), null)
        const notice = items[items.length - 1]
        if (reply?.trim()) done(() => resolve(reply))
        else fail('failed', notice?.kind === 'notice' ? notice.text : 'No answer')
      }
    })
    function done(settle: () => void): void {
      window.clearTimeout(timer)
      unwatch()
      signal?.removeEventListener('abort', stop)
      settle()
    }
    if (signal?.aborted) {
      stop()
      return
    }
    signal?.addEventListener('abort', stop)
    conversation.start({ text: message, attachments: [] })
  })
}
