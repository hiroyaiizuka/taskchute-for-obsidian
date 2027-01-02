/**
 * The permission the person last chose in each chat, kept on this device. The
 * agents only write down the one a message was sent in: a choice after which
 * nothing was said is known nowhere else. Read from the storage each time, so
 * that every window has the same one, and written only when the person chooses.
 */

import type { App } from 'obsidian'
import type { AiTaskHost } from '../types'
import type { LastMode } from '../sessions/AgentSessionTypes'
import { getAcpAgent } from '../acp/acpAgents'
import type { ChatChoice, NextMode } from './chatLaunchSettings'
import { modeNamed } from './chatWording'
import { threadKey } from './ChatThreadStore'
import { isWithin } from './startPermission'

export const CHOSEN_MODES_STORAGE_KEY = 'taskchute-plus.ai-chat-modes.v1'
const KEPT = 1000
/** An agent writes the time of a message a little after it was sent: within this, either can have come last. */
const CLOSE_MS = 5000

interface ChosenMode {
  mode: string
  at: number
}

type ChosenModeStorage = Partial<Pick<App, 'loadLocalStorage' | 'saveLocalStorage'>>

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

function isChosenMode(value: unknown): value is ChosenMode {
  return isRecord(value) && typeof value['mode'] === 'string' && Number.isFinite(value['at'])
}

/** The one that does less by itself. Of two that cannot be compared neither is: then it asks. */
function narrower(host: AiTaskHost, one: string, other: string): string {
  if (isWithin(host, one, other)) return other
  return isWithin(host, other, one) ? one : (getAcpAgent(host).modes?.manual ?? one)
}

export class ChosenModes {
  constructor(private readonly storage: ChosenModeStorage) {}

  choose(host: AiTaskHost, sessionId: string, mode: string): void {
    const chats = this.load()
    if (!chats) return
    const key = threadKey(host, sessionId)
    chats.delete(key)
    // One without a name is none: an agent with a single permission may tell of it in no way.
    if (modeNamed(host, mode)) chats.set(key, { mode, at: Date.now() })
    this.save(chats)
  }

  /** The one chosen last, whatever was said in the chat since. */
  chosenIn(host: AiTaskHost, sessionId: string): ChatChoice | undefined {
    const chosen = this.load()?.get(threadKey(host, sessionId))
    return isChosenMode(chosen) ? modeNamed(host, chosen.mode) : undefined
  }

  /** Its chat is gone. */
  forget(host: AiTaskHost, sessionId: string): void {
    const chats = this.load()
    if (chats?.delete(threadKey(host, sessionId))) this.save(chats)
  }

  /**
   * The permission a chat goes on in: the one of its last message as its record says, or the one chosen since. When it
   * cannot be told which came last, the one that does less without asking. `last` is undefined when nothing was said in it,
   * and empty when that cannot be read; `first` is the permission of a chat of which nothing is known.
   */
  modeAfter(host: AiTaskHost, sessionId: string, last: LastMode | undefined, first: string): string | undefined {
    const chats = this.load()
    const chosen = chats?.get(threadKey(host, sessionId))
    if (chats && chosen === undefined) return last?.mode
    if (!isChosenMode(chosen) || !modeNamed(host, chosen.mode)) return narrower(host, last?.mode ?? first, first)
    const { mode, at } = chosen
    if (at <= Date.now()) {
      if (!last) return mode
      const since = last.at === undefined ? 0 : at - last.at
      if (since > CLOSE_MS) return mode
      if (since < -CLOSE_MS) {
        this.forget(host, sessionId)
        return last.mode
      }
    }
    return narrower(host, mode, last?.mode ?? first)
  }

  /** For whoever shows the choice as it is now: the one made since, in another window. */
  recheckOf(host: AiTaskHost, sessionId: string): NonNullable<NextMode['recheck']> {
    const find = () => {
      const chosen = this.load()?.get(threadKey(host, sessionId))
      return isChosenMode(chosen) ? chosen : undefined
    }
    const shown = find()
    return () => {
      const now = find()
      return Promise.resolve(now && (now.at !== shown?.at || now.mode !== shown.mode) ? modeNamed(host, now.mode) : undefined)
    }
  }

  /** Null when it cannot be read, and is then left as it is. */
  private load(): Map<string, unknown> | null {
    try {
      const stored: unknown = this.storage.loadLocalStorage?.(CHOSEN_MODES_STORAGE_KEY) ?? { chats: {} }
      return isRecord(stored) && isRecord(stored['chats']) ? new Map(Object.entries(stored['chats'])) : null
    } catch {
      return null
    }
  }

  private save(chats: Map<string, unknown>): void {
    try {
      this.storage.saveLocalStorage?.(CHOSEN_MODES_STORAGE_KEY, { chats: Object.fromEntries([...chats].slice(-KEPT)) })
    } catch (error) {
      console.warn('[AiTask] Cannot keep the permission that was chosen in a chat', error)
    }
  }
}
