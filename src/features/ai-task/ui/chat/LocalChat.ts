import type { ChatCommandStore } from '@/features/ai-task/chat/ChatCommandStore'
import { ChatConversation, type ChatDraft, type ChatPhase, type WrittenWords } from '@/features/ai-task/chat/ChatConversation'
import type { NextMode } from '@/features/ai-task/chat/chatLaunchSettings'
import type { ChosenModes } from '@/features/ai-task/chat/ChosenModes'
import type { AiTaskHost } from '@/features/ai-task/types'
import type { ChatModelSelection } from './ChatModelPicker'

function unavailable(): never {
  throw new Error('Only the manager can start a chat')
}

export interface LocalChat extends ChatConversation {
  starting: boolean
  attempted: boolean
  submitted: ChatDraft[]
}

/** A composer and cached model choices, with no agent or permission to launch one. */
export function localChat(host: AiTaskHost, settings?: ChatModelSelection, sessionId?: string, context?: { cwd: string; commandStore: ChatCommandStore; chosenModes: ChosenModes; mode?: NextMode }, words?: WrittenWords): LocalChat {
  class LocalConversation extends ChatConversation {
    starting = false
    attempted = false
    submitted: ChatDraft[] = []

    override get phase(): ChatPhase {
      return this.sessionId === undefined ? { kind: 'opening' } : { kind: 'ended' }
    }
  }

  const chat = new LocalConversation({
    host, sessionId, cwd: '', ...context, words, clientVersion: '',
    gateway: { spawnProcess: unavailable }, resolveLaunch: unavailable, checkSetup: unavailable,
    noteUri: unavailable, readNote: unavailable, noticeText: unavailable,
  })
  if (settings) chat.setWantedSettings(settings, false)
  return chat
}
