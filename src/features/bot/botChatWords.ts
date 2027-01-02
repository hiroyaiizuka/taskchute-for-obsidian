import type { App } from 'obsidian'
import type { WrittenWords } from '@/features/ai-task/chat/ChatConversation'
import { putOnDisk } from '@/features/ai-task/services/AiRunSessionStateStore'
import { botWords, settledOwner, tellImagesLost, tellNotSaved } from './BotDrafts'
import type { BotWordChat, BotWordOwner } from './botWord'

/** The messages of one chat with a Bot, for as long as it is open. `isGiven`: its AI is being given one. */
export function botChatWords(app: App, chatOf: (isGiven: boolean) => BotWordChat, botOf: () => BotWordOwner): WrittenWords {
  const words = botWords(app)
  let entered: string | undefined
  const me = (): string => (entered ??= words.enter())
  const ownerOf = (id: string): string | undefined => {
    const state = words.find(id)?.state
    return state && 'by' in state ? state.by : undefined
  }
  const isMine = (id: string): boolean => entered !== undefined && ownerOf(id) === entered

  /** Its AI has the chat from now on. What waits in it is found by that number as well. */
  function number(): void {
    const { id, sessionId } = chatOf(true)
    if (sessionId && words.all().some(({ chat }) => chat.id === id && !chat.sessionId)) words.move(id, { id, sessionId })
  }

  return {
    take(draft, isTask) {
      // One that is gone meanwhile was sent or removed from another place. It is not written anew.
      if (draft.word !== undefined) {
        words.give(draft.word, me())
        return draft.word
      }
      const input = words.enter()
      const id = words.write(input, chatOf(false), draft, settledOwner(app, botOf()), isTask) ?? window.crypto.randomUUID()
      words.send(id, me())
      words.leave(input)
      return id
    },
    prepare(id, isAgain) {
      if (words.prepare(id, me(), isAgain)) return true
      const word = words.find(id)
      if (word && words.lacksPictures(word)) tellImagesLost()
      else tellNotSaved()
      return false
    },
    hand(id) {
      const isKept = words.hand(id, me())
      if (isKept) {
        number()
        // Killed right after this, Obsidian would offer it again.
        putOnDisk()
      } else tellNotSaved()
      return isKept
    },
    answered(id, isAnswered) {
      if (isMine(id)) words.answered(id, isAnswered)
    },
    settle(id, now) {
      if (now === 'received') {
        words.received(id)
        return
      }
      if (!isMine(id) && ownerOf(id) !== undefined) return
      if (now === 'unconfirmed' && words.unsure(id)) return
      words.notTaken(id)
      if (now === 'removed') words.remove(id)
      else if (now !== 'unconfirmed') words.give(id, now === 'queued' ? me() : undefined)
    },
    waits(id) {
      const state = words.find(id)?.state
      return state?.kind === 'unconfirmed' || (state?.kind === 'waiting' && (state.by === undefined || state.by === entered))
    },
    leave() {
      if (entered !== undefined) words.leave(entered)
      entered = undefined
    },
  }
}
