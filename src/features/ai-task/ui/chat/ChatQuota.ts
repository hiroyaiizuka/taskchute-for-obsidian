import type { ChatConversation } from '@/features/ai-task/chat/ChatConversation'
import { choicesOf } from '@/features/ai-task/chat/chatLaunchSettings'
import type { AiQuotas } from '@/features/ai-task/quota/AiQuotas'
import { lowLimit } from '@/features/ai-task/quota/aiQuota'
import { drawQuota } from '../quotaRow'

/** Over the box a message is written in: that little is left of the AI's plan. Empty until then. */
export class ChatQuota {
  private readonly el: HTMLElement

  constructor(
    parent: HTMLElement,
    private readonly quotas: AiQuotas,
  ) {
    this.el = parent.createDiv({ cls: 'ai-chat__quota' })
  }

  /** Returns whether there is something to tell. */
  draw(conversation: ChatConversation): boolean {
    const now = new Date()
    const limit = lowLimit(this.quotas.get(conversation.host), now, modelOf(conversation))
    this.el.empty()
    if (limit) drawQuota(this.el, conversation.host, limit, now)
    return limit !== null
  }
}

/** Everything the agent says of the model in use: one that is only the default names itself in the description. */
function modelOf({ options }: ChatConversation): string {
  const option = options.find(({ category }) => category === 'model')
  const choice = option && choicesOf(option).find(({ value }) => value === option.currentValue)
  return choice ? [choice.value, choice.name, choice.description].join(' ') : ''
}
