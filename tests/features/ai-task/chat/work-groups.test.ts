import type { ChatItem, NewChatItem } from '@/features/ai-task/chat/ChatTranscript'
import { workGroups } from '@/features/ai-task/chat/workGroups'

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

test('all sequences of up to four items preserve order, failures, decisions and the last answer of each finished turn', () => {
  function check(items: ChatItem[]) {
    for (const working of [false, true]) {
      const { rows, lastReplies } = workGroups(items, working)
      const flat = rows.flatMap(r => r.kind === 'work' ? r.items : [r])
      const visible = rows.flatMap(r => r.kind === 'work' ? r.failures : [r])
      if (flat.length !== items.length || flat.some((item, i) => item !== items[i])) throw Error('Order changed')
      for (const item of items) {
        if (item.kind === 'thought' || (item.kind === 'tool' && item.status !== 'failed')) continue
        if (item.kind === 'reply') {
          const rest = items.slice(item.id + 1)
          const stop = rest.findIndex(next => next.kind === 'user')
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
    if (items.length < 4) for (const item of alphabet) check([...items, { ...item, id: items.length }])
  }
  check([])
})
