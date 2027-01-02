import type { ChatItem, NewChatItem } from '@/features/ai-task/chat/ChatTranscript'
import { workGroups } from '@/features/ai-task/chat/workGroups'
import { fakeConversation } from './fakeAcpClient'

const reply = { kind: 'reply', text: 'Checking.' } as const
const tool = { kind: 'tool', title: 'Read', callId: 'x', toolKind: 'read', content: [], status: 'completed' } as const
const permission = { kind: 'permission', title: 'Allow?', content: [], options: [] } as const
const alphabet: NewChatItem[] = [
  reply, { kind: 'thought', text: 'Think' }, tool, { ...tool, status: 'failed' }, { ...tool, status: 'in_progress' },
  permission, { ...permission, answer: 'yes' }, { kind: 'plan', entries: [] }, { kind: 'notice', tone: 'info', text: 'Note' },
  { kind: 'image', mimeType: 'image/png', data: 'x' }, { kind: 'user', text: 'Hi', attachments: [] },
  { ...reply, text: 'x'.repeat(301) }, { ...reply, text: '# Answer' },
]
const rowsOf = (items: NewChatItem[], working = false) =>
  workGroups(items.map((item, id) => ({ ...item, id })), working).rows

test('work stays together without swallowing the answer or the question it explains', () => {
  expect(rowsOf([reply, tool, reply]).map(r => r.kind)).toEqual(['work', 'reply'])
  expect(rowsOf([reply, tool], true).map(r => r.kind)).toEqual(['work'])
  expect(rowsOf([reply, tool]).map(r => r.kind)).toEqual(['reply', 'work'])
  expect(rowsOf([reply, tool, permission, reply], true).map(r => r.kind)).toEqual(['reply', 'work', 'permission', 'reply'])
  expect(rowsOf([reply, tool, { ...permission, answer: 'yes' }, reply]).map(r => r.kind)).toEqual(['work', 'permission', 'reply'])
  expect(rowsOf([reply, reply, tool, reply], true).map(r => r.kind)).toEqual(['work', 'reply'])
  expect(rowsOf([reply, reply], true).map(r => r.kind)).toEqual(['reply', 'reply'])
})

test.each(['・項目。', '①項目。', '②項目。', '1）項目。', '（1）項目。', '• 項目。', '理由は会場の'])('preserves lists and fragments: %s', text => {
  expect(rowsOf([{ ...reply, text }, tool, reply], true)[0].kind).toBe('reply')
})

test.each(['「確認します。」', 'Checking…', 'Checking:\n', 'Checking\n'])('folds a finished aside: %s', text => {
  expect(rowsOf([{ ...reply, text }, tool, reply], true)[0].kind).toBe('work')
})

test.each(['# Heading', 'Heading\n===', '* item', '2. list', '| a | b |', '~~~code', '```taskchute-note', '![[pic]]', '![alt](img)', '<img src="img">', 'a'.repeat(301)])('keeps formatted or long text: %#', text => {
  expect(rowsOf([{ ...reply, text }, tool, reply], true)[0].kind).toBe('reply')
})

test('all sequences of up to four items preserve order, failures, decisions and the last answer of each finished turn', async () => {
  const { chat, clients } = fakeConversation({ shown: [{ kind: 'user', id: 10, text: 'seed', attachments: [] }] })
  chat.start({ text: 'start', attachments: [] })
  await new Promise(resolve => setTimeout(resolve, 0))
  clients[0].finish()
  await new Promise(resolve => setTimeout(resolve, 0))
  const idleReplies: ChatItem[] = []
  for (let i = 0; i < 4; i++) {
    clients[0].say(reply.text)
    chat.finishReply()
    idleReplies.push(chat.items[chat.items.length - 1])
  }
  const idleSet = new Set(idleReplies)

  function verify(items: ChatItem[]) {
    for (const working of [false, true]) {
      const { rows, lastReplies } = workGroups(items, working)
      const flat = rows.flatMap(r => r.kind === 'work' ? r.items : [r])
      const visible = rows.flatMap(r => r.kind === 'work' ? r.failures : [r])
      if (flat.length !== items.length || flat.some((item, i) => item !== items[i])) throw Error('Order changed')
      for (const [index, item] of items.entries()) {
        if (item.kind === 'thought' || (item.kind === 'tool' && item.status !== 'failed')) continue
        if (item.kind === 'reply') {
          if (idleSet.has(item)) {
            if (!visible.includes(item)) throw Error('Hidden idle reply: ' + JSON.stringify({ items, item, working }))
            if (!lastReplies.has(item.id)) throw Error('Wrong idle copy target')
            continue
          }
          const rest = items.slice(index + 1)
          const stop = rest.findIndex(next => next.kind === 'user' || idleSet.has(next))
          const turn = stop < 0 ? rest : rest.slice(0, stop)
          const last = !turn.some(next => next.kind === 'reply')
          if (lastReplies.has(item.id) !== last) throw Error('Wrong copy target')
          if ((!last || (working && stop < 0)) && item.text === reply.text &&
            turn.some(next => next.kind === 'thought' || next.kind === 'tool') &&
            !turn.some(next => next.kind === 'permission' && next.answer === undefined)) continue
        }
        if (!visible.includes(item)) throw Error('Hidden: ' + JSON.stringify({ items, item, working }))
      }
    }
  }

  function check(items: ChatItem[]) {
    verify(items)
    const positions = items.flatMap((item, i) => item.kind === 'reply' && item.text === reply.text ? [i] : [])
    for (let mask = 1; mask < (1 << positions.length); mask++) {
      verify(items.map((item, i) => {
        const bit = positions.indexOf(i)
        return bit >= 0 && (mask & (1 << bit)) ? idleReplies[i] : item
      }))
    }
    if (items.length < 4) for (const item of alphabet) check([...items, { ...item, id: items.length }])
  }
  check([])
})

describe('reopened conversations with and without background tools', () => {
  test('keeps replies after a background tool or subagent visible on reload while folding replies before it', async () => {
    const { pastItems } = await import('@/features/ai-task/chat/ChatTranscript')
    const items = pastItems([
      { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'テストとビルドをお願い' } },
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '先に確認します。' } },
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'bg-1',
        title: 'npm run build',
        kind: 'execute',
        status: 'completed',
        rawInput: { command: 'npm run build', run_in_background: true },
      },
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'テストは失敗しました。' } },
      { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'ビルドを確認' } },
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ビルドは成功です。' } },
      { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '次のターン' } },
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '見ます。' } },
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'fg-agent',
        title: 'Check sync',
        kind: 'think',
        status: 'completed',
        _meta: { claudeCode: { toolName: 'Agent' } },
        rawInput: { description: 'Check sync', prompt: 'Look', run_in_background: false },
      },
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '同期の下請けなので畳みます。' } },
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'title-only',
        title: 'Agent Task run_in_background',
        kind: 'execute',
        status: 'completed',
        rawInput: { command: 'echo Agent' },
      },
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '完了しました。' } },
    ])
    const { rows } = workGroups(items, false)
    const visibleReplies = rows.flatMap(r => r.kind === 'reply' ? [r.text] : [])
    expect(visibleReplies).toEqual(['テストは失敗しました。', 'ビルドは成功です。', '完了しました。'])
  })

  test('folds 12 progress notes between ordinary tools on reload and preserves all 7 existing past-conversation fixtures', async () => {
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const { pastItems } = await import('@/features/ai-task/chat/ChatTranscript')
    const { claudeUpdates } = await import('@/features/ai-task/sessions/claudeConversation')
    const { codexUpdates } = await import('@/features/ai-task/sessions/codexConversation')

    const updates = [
      { sessionUpdate: 'user_message_chunk' as const, content: { type: 'text' as const, text: '12個のファイルを見て' } },
      ...Array.from({ length: 12 }, (_, i) => [
        { sessionUpdate: 'agent_message_chunk' as const, content: { type: 'text' as const, text: `${i + 1}件目を確認します。` } },
        {
          sessionUpdate: 'tool_call' as const,
          toolCallId: `read-${i}`,
          title: `Read file-${i}.md`,
          kind: 'read' as const,
          status: 'completed' as const,
          rawInput: { file_path: `/vault/file-${i}.md` },
        },
      ]).flat(),
      { sessionUpdate: 'agent_message_chunk' as const, content: { type: 'text' as const, text: '12件すべて確認しました。' } },
    ]
    const reloaded = workGroups(pastItems(updates), false)
    expect(reloaded.rows.map(r => r.kind)).toEqual(['user', 'work', 'reply'])
    expect(reloaded.rows.flatMap(r => r.kind === 'reply' ? [r.text] : [])).toEqual(['12件すべて確認しました。'])

    const dir = join(__dirname, '../fixtures/past-conversations')
    const expected: Record<string, { work: number; replies: number }> = {
      'claude-branched': { work: 1, replies: 2 },
      'claude-compacted': { work: 1, replies: 3 },
      'claude-tools': { work: 25, replies: 26 },
      'claude-words': { work: 1, replies: 8 },
      'codex-commands': { work: 1, replies: 0 },
      'codex-compacted': { work: 2, replies: 3 },
      'codex-rich': { work: 10, replies: 13 },
    }
    for (const [name, counts] of Object.entries(expected)) {
      const lines = readFileSync(join(dir, `${name}.jsonl`), 'utf8')
        .trim()
        .split('\n')
        .map(line => JSON.parse(line) as Record<string, unknown>)
      const sessionUpdates = name.startsWith('claude-') ? claudeUpdates(lines, '/work/vault') : codexUpdates(lines)
      const { rows } = workGroups(pastItems(sessionUpdates), false)
      expect({
        name,
        work: rows.filter(r => r.kind === 'work').length,
        replies: rows.filter(r => r.kind === 'reply').length,
      }).toEqual({ name, ...counts })
    }
  })
})
