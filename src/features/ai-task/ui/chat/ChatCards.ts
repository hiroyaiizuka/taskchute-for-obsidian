import { t } from '@/i18n'
import { createIconSpan } from '@/ui/icons'
import type { ChatConversation, ChatPhase, SignInProblem } from '@/features/ai-task/chat/ChatConversation'
import { agentText, chatAgentName, notFoundText } from '@/features/ai-task/chat/chatWording'
import type { PastRecord } from '@/features/ai-task/chat/PastChats'
import { setupProblem } from '../setup/setupWording'
import { textButton } from './chatDom'

export interface ChatCardHost {
  openSetup(): void
  /** Connects a chat that has ended, to see whether somebody is signed in. */
  connect?: () => void
  /** Undefined where there is no list. */
  openList?: () => void
}

type PhaseOf<Kind extends ChatPhase['kind']> = Extract<ChatPhase, { kind: Kind }>

/** The agent has something missing, or does not work. */
export function setupCard(parent: HTMLElement, conversation: ChatConversation, phase: PhaseOf<'setup'>, host: ChatCardHost): void {
  const agent = chatAgentName(conversation.host)
  const card = cardWith(parent, 'circle-x', t('aiChat.notReady.title', '{agent} is not ready to use', { agent }), 'is-setup')
  const problem = setupProblem(conversation.host, phase.items)
  const text = problem || (phase.checking ? t('aiChat.notReady.checking', 'Checking what is missing…') : '')
  if (text) card.createDiv({ text })
  const buttons = card.createDiv({ cls: 'ai-chat__card-buttons' })
  textButton(buttons, t('aiChat.openSetup', 'Open setup'), () => host.openSetup(), 'mod-cta')
  const recheck = textButton(buttons, t('aiChat.recheck', 'Check again'), () => void conversation.recheckSetup())
  recheck.disabled = phase.checking
}

export function signInCard(parent: HTMLElement, conversation: ChatConversation, phase: PhaseOf<'signIn'>, host: ChatCardHost): void {
  const agent = chatAgentName(conversation.host)
  const card = cardWith(parent, 'log-in', t('aiChat.signIn.title', 'You need to sign in to {agent}', { agent }), 'is-sign-in')
  if (phase.problem) {
    const text = signInProblem(phase.problem)
    card.createDiv({ cls: phase.problem.kind === 'cancelled' ? '' : 'ai-chat__card-problem', text })
    if (phase.problem.kind === 'failed') card.createDiv({ cls: 'ai-chat__card-cause', text: phase.problem.message })
  }
  if (phase.state === 'checking') {
    card.createDiv({ text: t('aiChat.signIn.checking', 'Checking…') })
    return
  }
  const waiting = phase.state === 'inBrowser'
  if (waiting) card.createDiv({ text: t('aiChat.signIn.waiting', 'Continue in your browser.') })
  const buttons = card.createDiv({ cls: 'ai-chat__card-buttons' })
  if (waiting) {
    textButton(buttons, t('aiChat.cancel', 'Cancel'), () => conversation.cancelSignIn())
    return
  }
  const { methods } = phase
  methods.forEach((method, index) => {
    const text = methods.length === 1 ? t('aiChat.signIn.button', 'Sign in') : agentText(method.name)
    textButton(buttons, text, () => void conversation.signIn(method), index === 0 ? 'mod-cta' : '')
  })
  textButton(buttons, t('aiChat.openSetup', 'Open setup'), () => host.openSetup(), methods.length === 0 ? 'mod-cta' : '')
  if (methods.length === 0) textButton(buttons, t('aiChat.recheck', 'Check again'), () => (host.connect ? host.connect() : void conversation.recheckSignIn()))
}

export function interruptedCard(parent: HTMLElement, message: string | undefined, goOn: () => void, host: ChatCardHost): void {
  const card = cardWith(parent, null, t('aiChat.interrupted.title', 'It stopped on the way'), 'is-interrupted')
  if (message !== undefined) card.createDiv({ text: t('aiChat.interrupted.cause', 'The connection was lost and the AI stopped.') })
  if (message) card.createDiv({ cls: 'ai-chat__card-cause', text: message })
  card.createDiv({ text: t('aiChat.interrupted.body', 'The conversation so far is kept. “Continue” goes on from here.') })
  const buttons = card.createDiv({ cls: 'ai-chat__card-buttons' })
  textButton(buttons, t('aiChat.interrupted.goOn', 'Continue'), goOn, 'mod-cta')
  if (host.openList) textButton(buttons, t('aiChat.interrupted.list', 'Open the list of chats'), host.openList)
}

/** Not all of a past chat could be read. `again` is undefined while it is being read. */
export function unreadCard(
  parent: HTMLElement,
  conversation: ChatConversation,
  { isPart, file, cause, isNotFound }: { isPart: boolean; file?: PastRecord['file']; cause?: string; isNotFound?: boolean },
  again: (() => void) | undefined,
  host: ChatCardHost,
): void {
  const gone = t('aiChat.unread.gone', 'No record of this conversation was found on this computer')
  const title = isPart
    ? t('aiChat.unread.part', 'Some of this conversation may be missing here')
    : file === 'gone' ? gone : t('aiChat.unread.title', 'This conversation could not be read here')
  const card = cardWith(parent, null, title, 'is-unread')
  if (isPart && file === 'gone') card.createDiv({ text: gone })
  if (isNotFound) card.createDiv({ text: notFoundText(conversation.host) })
  else if (cause) card.createDiv({ cls: 'ai-chat__card-cause', text: cause })
  const agent = chatAgentName(conversation.host)
  // To look once more was tried by now.
  const body = isNotFound ? (file === 'gone' ? t('aiChat.unread.goneWhy', '{agent} may have deleted its old record, or it may be from another computer.', { agent }) : '')
    : file === 'there'
    ? t('aiChat.unread.body', 'Nothing was deleted from it. “Read again” reads it once more, and connects to {agent} to show it if that fails. No message is sent.', { agent })
    : file === 'gone'
      ? t('aiChat.unread.goneBody', '{agent} may have deleted its old record, or it may be from another computer. “Read again” looks for it once more, and connects to {agent} to show it if it is not found. No message is sent.', { agent })
      : t('aiChat.unread.unknownBody', '“Read again” reads it once more, and connects to {agent} to show it if that fails. No message is sent.', { agent })
  if (body) card.createDiv({ text: body })
  const buttons = card.createDiv({ cls: 'ai-chat__card-buttons' })
  const button = textButton(buttons, again ? t('aiChat.unread.again', 'Read again') : t('aiChat.unread.reading', 'Reading…'), () => again?.(), 'mod-cta')
  button.disabled = !again
  if (host.openList) textButton(buttons, t('aiChat.back', 'Back to the list'), host.openList)
}

function signInProblem(problem: SignInProblem): string {
  switch (problem.kind) {
    case 'cancelled':
      return t('aiChat.signIn.cancelled', 'Signing in was stopped.')
    case 'stillSignedOut':
      return t('aiChat.signIn.still', 'You are not signed in yet.')
    case 'failed':
      return t('aiChat.signIn.failed', 'Could not sign in.')
  }
}

export function cardWith(parent: HTMLElement, icon: string | null, title: string, cls: string): HTMLElement {
  const card = parent.createDiv({ cls: `ai-chat__card ${cls}` })
  const heading = card.createDiv({ cls: 'ai-chat__card-title' })
  if (icon) createIconSpan(heading, icon)
  heading.createSpan({ text: title })
  return card
}
