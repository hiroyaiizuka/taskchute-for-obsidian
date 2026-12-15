import { AUTOMATIONS, isQuietHour, validatePatrol, validateReply, validateTidy } from '@/features/bot/automations'
import { replaceAiSection } from '@/features/bot/ManagerBot'

const def = (id: string) => AUTOMATIONS.find((a) => a.id === id)!

describe('manager bot (LEV-502)', () => {
  test('the morning patrol is due once after 8:30', () => {
    const patrol = def('patrol')
    const morning = new Date(2026, 11, 16, 8, 45)
    expect(patrol.isDue(new Date(2026, 11, 16, 8, 0), null)).toBe(false)
    expect(patrol.isDue(morning, null)).toBe(true)
    expect(patrol.isDue(new Date(2026, 11, 16, 12, 0), morning)).toBe(false)
    expect(patrol.isDue(new Date(2026, 11, 17, 9, 0), morning)).toBe(true)
    expect(patrol.nextRun(morning)).toEqual(new Date(2026, 11, 17, 8, 30))
  })

  test('the weekly meeting is Monday 9:00', () => {
    const weekly = def('weekly')
    const monday = new Date(2026, 11, 14, 9, 30) // Monday
    expect(weekly.isDue(monday, null)).toBe(true)
    expect(weekly.isDue(monday, new Date(2026, 11, 14, 9, 5))).toBe(false)
    expect(weekly.nextRun(monday)).toEqual(new Date(2026, 11, 21, 9, 0))
  })

  test('no notices at night or before 8:30', () => {
    expect(isQuietHour(new Date(2026, 11, 16, 8, 0))).toBe(true)
    expect(isQuietHour(new Date(2026, 11, 16, 12, 0))).toBe(false)
    expect(isQuietHour(new Date(2026, 11, 16, 22, 30))).toBe(true)
  })

  test('the patrol answer is checked before anything is written', () => {
    const ok = validatePatrol({
      summary: 'Two things stalled',
      cards: [{ title: 'FAQ stalled 3 days. This week?', body: 'why', choices: ['This week', 'Next week'], dedupeKey: 'stale:Tasks/FAQ.md' }],
      suggestions: [{ title: 'Draft the FAQ', reason: 'r', project: 'Site' }],
    })
    expect(ok.cards[0]?.choices).toEqual(['This week', 'Next week'])
    expect(ok.suggestions[0]?.project).toBe('Site')
    expect(() => validatePatrol({ summary: 's', cards: [{ title: 't', body: '', choices: ['one'], dedupeKey: 'k' }], suggestions: [] })).toThrow()
    expect(() => validatePatrol({ summary: 's', cards: [], suggestions: [{}, {}, {}, {}] })).toThrow()
    expect(() => validatePatrol('nope')).toThrow()
    expect(validateReply({ reply: 'OK' })).toEqual({ reply: 'OK', cards: [] })
    expect(validateTidy({ summary: 's', lines: ['a', '# b'] }).lines).toEqual(['a'])
  })

  test('the nightly tidy rewrites only the AI section', () => {
    const note = '# Memory\n\n- human line\n\n## Added by AI\n\n- old 1\n- old 2\n\n## Later\n\n- keep\n'
    expect(replaceAiSection(note, ['merged'], 'Added by AI', 'd')).toBe('# Memory\n\n- human line\n\n## Added by AI\n\n- merged\n\n## Later\n\n- keep\n')
  })
})
