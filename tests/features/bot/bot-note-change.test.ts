import { changeLines, readNoteChanges } from '@/features/bot/botNoteChange'

describe('what a Bot writes into its notes', () => {
  test('only its own notes, and only what is a line or a skill', () => {
    const code = JSON.stringify({
      'AGENTS.md': { add: ['- Ask before you send', 'Ask before you send', '', 3, 'x'.repeat(201)] },
      'bot.json': { add: ['{}'] },
      'MEMORY.md': 'all of it',
      skills: [{ name: '../Weekly: report', text: 'First look.\n' }, { name: '..', text: 'No name' }, { name: 'Empty', text: ' ' }],
    })
    expect(readNoteChanges(code)).toEqual([
      { note: 'AGENTS.md', add: ['Ask before you send'], remove: [] },
      { note: 'skills/Weekly report.md', text: 'First look.\n' },
    ])
    expect(readNoteChanges('not JSON')).toBeNull()
  })

  test('lines go to the end, once each, and back out again', () => {
    const before = '# Mail\n\nYou sort the mail.\n\n- Ask first\n'
    const after = changeLines(before, ['Go ahead alone', 'You sort the mail.'], ['Ask first', 'Never there'])
    expect(after).toEqual({ text: '# Mail\n\nYou sort the mail.\n\n- Go ahead alone\n', added: ['Go ahead alone'], removed: ['Ask first'] })
    expect(changeLines(after.text, after.removed, after.added).text).toBe(before)
    expect(changeLines('- A\n', ['B'], []).text).toBe('- A\n- B\n')
    expect(changeLines('', ['B'], []).text).toBe('- B\n')
    expect(changeLines('- B\n', [], ['B']).text).toBe('')
  })
})
