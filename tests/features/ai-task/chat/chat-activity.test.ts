import { chatActivity } from '@/features/ai-task/chat/chatActivity'
import type { ChatPhase } from '@/features/ai-task/chat/ChatConversation'

describe('what a chat is doing (LEV-563)', () => {
  test.each<[ChatPhase, boolean, string]>([
    [{ kind: 'opening' }, false, 'working'],
    [{ kind: 'working' }, false, 'working'],
    [{ kind: 'working' }, true, 'waiting'],
    [{ kind: 'signIn', methods: [], state: 'choosing' }, true, 'waiting'],
    [{ kind: 'setup', items: [], checking: false }, true, 'waiting'],
    [{ kind: 'interrupted', message: '' }, true, 'waiting'],
    [{ kind: 'idle' }, false, 'idle'],
    [{ kind: 'ended' }, false, 'idle'],
  ])('%j, waiting for the person: %s → %s', (phase, needsUser, activity) => {
    expect(chatActivity({ phase, needsUser })).toBe(activity)
  })
})
