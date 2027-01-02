import type { Leave } from '@tests/features/ai-task/chatTabs/chatTabsWorld'

/**
 * What beta.20 had on this device when Obsidian went away while its AI was at FIRST, and SECOND and THIRD waited.
 * Written down from a run of that release, and not made with this one, which leaves something else.
 */
const RUNS = 'taskchute-plus.ai-run-session-state.v1'
const CHAT = 'ai-run-1767603600500-1-75904d75'
const ROOM = 'Bots/Coach'
export const BOT_OF_BETA_20 = { id: 'bot-1', room: ROOM, createdAt: '2025-12-01' }

const said = (text: string): object => ({ kind: 'user-text', text })
const row = (id: string, text: string): object => ({ id, attempt: 1, text, evidence: 'notDelivered', intent: 'stopped' })
function runs(more: object, events: readonly object[] = []): object {
  return { version: 1, runs: [{
    record: { id: CHAT, taskPath: '', taskName: '', host: 'claude', status: 'running', mode: 'chat', startedAt: 1767603600500,
      events: [{ kind: 'init', sessionId: 'new-1' }, said('FIRST'), ...events], cwd: '/vault', sessionId: 'new-1', usedAt: 1767603601500, ...more },
    extraArgs: ['--permission-mode', 'auto'],
  }] }
}

export const LEFT_BY_BETA_20: Record<Leave, Record<string, unknown>> = (() => {
  const kept = {
    'taskchute-plus.ai-chat-threads': { version: 1, threads: [
      { bot: ROOM, id: CHAT, host: 'claude', sessionId: 'new-1', name: 'FIRST', startedAt: 1767603600500, learned: 0 },
    ] },
    'taskchute-plus.bot-home-chat.v1': [{ botId: 'bot-1', createdAt: '2025-12-01', id: CHAT, defaultHost: 'claude' }],
    'taskchute-plus.bot-chat-tabs.v1': { 'bot-1': { ids: [CHAT], active: CHAT } },
    'taskchute-plus.bot-unsaid-chats-found.v1': ['bot-1'],
  }
  const waiting = [row('56f1b8f2-d209-43ef-abbd-b8d2c472320e', 'SECOND'), row('ecd2fe21-9063-48b2-9423-3e07b213d8d0', 'THIRD')]
  const returned = { ...kept, [RUNS]: runs({ undelivered: { text: 'SECOND\nTHIRD', attachments: [] } }, [said('SECOND'), said('THIRD')]) }
  return { killed: { ...kept, [RUNS]: runs({ waiting }) }, quit: returned, handled: returned }
})()

/** The same device after this release, where SECOND was removed, and beta.20 again, which was opened and quit. */
export const LEFT_BY_BETA_20_AGAIN: Record<string, unknown> = {
  [RUNS]: runs({ status: 'interrupted', endedAt: 1767603600000, exitCode: null, undelivered: { text: 'THIRD', attachments: [] } }),
}
