import { splitReply } from '@/features/ai-task/chat/replyBlocks'

const fence = '```'

test('what a Bot wrote for the pane is taken out of its reply', () => {
  const text = `Here.\n${fence}taskchute-schedule\n{"a":1}\n${fence}\nAnd then.\n${fence}taskchute-choices\n["Yes"]\n${fence}`
  expect(splitReply(text)).toEqual({
    text: 'Here.\n\nAnd then.',
    blocks: [{ kind: 'schedule', code: '{"a":1}' }, { kind: 'choices', code: '["Yes"]' }],
  })
})

test('one that is still being written is not shown, and not acted on', () => {
  expect(splitReply(`Here.\n${fence}taskchute-schedule\n{"a":`)).toEqual({ text: 'Here.', blocks: [] })
})

test('other code stays', () => {
  const text = `Look:\n${fence}js\nlet a\n${fence}\n`
  expect(splitReply(text)).toEqual({ text, blocks: [] })
})
