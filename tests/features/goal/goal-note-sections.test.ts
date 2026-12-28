import { NOTES_HEADINGS, readGoalSections, writeGoalSection } from '@/features/goal/GoalNoteSections'

const NOTE = ['---', 'status: todo', '---', '## 目的', '', '受講生を増やす', '', '## 達成ライン', '', '30人', '', '## メモ', '', '- 12/1 話した', ''].join('\n')

describe('goal note sections (LEV-504)', () => {
  test('reads the purpose, success line and notes', () => {
    expect(readGoalSections(NOTE)).toEqual({ purpose: '受講生を増やす', successLine: '30人', notes: '- 12/1 話した' })
  })

  test('replaces one section and leaves the others and the frontmatter alone', () => {
    const next = writeGoalSection(NOTE, 'successLine', '50人\n継続率 8割', '達成ライン')
    expect(readGoalSections(next)).toEqual({
      purpose: '受講生を増やす',
      successLine: '50人\n継続率 8割',
      notes: '- 12/1 話した',
    })
    expect(next.startsWith('---\nstatus: todo\n---\n')).toBe(true)
  })

  test('adds the section under the given heading when the note has none, and reads English headings', () => {
    const next = writeGoalSection('## Purpose\n\nGrow\n', 'notes', 'a memo', 'Notes')
    expect(next).toContain('## Notes\n\na memo')
    expect(readGoalSections(next)).toEqual({ purpose: 'Grow', successLine: '', notes: 'a memo' })
  })

  test('a line that would read as a heading stays inside the section', () => {
    const next = writeGoalSection(NOTE, 'purpose', '# not a heading', '目的')
    expect(readGoalSections(next).successLine).toBe('30人')
  })

  test('fenced code in a section is read whole and written back as it was', () => {
    const notes = 'before\n```sh\n#!/bin/sh\n## example\n```\nafter'
    const note = `## 目的\n\n受講生を増やす\n\n## メモ\n\n${notes}\n`
    expect(readGoalSections(note).notes).toBe(notes)
    const next = writeGoalSection(note, 'notes', `${notes}\n- added`, 'メモ')
    expect(next).toContain('#!/bin/sh\n## example')
    expect(readGoalSections(next).notes).toBe(`${notes}\n- added`)
    expect(readGoalSections(next).purpose).toBe('受講生を増やす')
  })
})

describe('code in goal sections', () => {
  test('replacing a list with fenced code keeps the next section', () => {
    const before = '## Purpose\n\n- ```sh\n  npm run dev\n  ```\n\n## Success line\n\nOne demo\n'
    const next = writeGoalSection(before, 'purpose', 'Preview', 'Purpose')
    expect(next).toBe('## Purpose\n\nPreview\n\n## Success line\n\nOne demo\n')
    expect(readGoalSections(next)).toEqual({ purpose: 'Preview', successLine: 'One demo', notes: '' })
  })

  const inline = '```npm run dev```'
  const block = '```sh\n# example\n```'
  const fields = { purpose: 'Build', successLine: 'One demo', notes: 'Friday' }
  const headings = { purpose: 'Purpose', successLine: 'Success line', notes: 'Notes' }
  function note({ purpose, successLine, notes }: typeof fields): string {
    return [
      '---', 'status: todo', '---',
      '## Purpose', '', purpose, '',
      '## Success line', '', successLine, '',
      '## Notes', '', notes, '',
      '## References', '', 'Guide', '',
    ].join('\n')
  }

  test.each(['  ## メモ', '## 見出し'])('keeps a closed code example containing %s editable', heading => {
    const code = '```md\n' + heading + '\n```'
    const before = { ...fields, purpose: 'Build\n' + code }
    const expected = { ...before, purpose: 'Preview\n' + code }
    const next = writeGoalSection(note(before), 'purpose', expected.purpose, 'Purpose')
    expect(next).toBe(note(expected))
    expect(readGoalSections(next)).toEqual(expected)
  })

  const pasted = '- ```sh\nnpm ci\n\nnpm run build\n```'
  const numbered = '1. ```sh\n  npm ci\n\n  npm run build\n  ```'
  const notes = '\n\n## メモ\n\nFriday\n'
  const listGoal = '## 目的\n\n' + numbered + '\n\n## 達成ライン\n\n1. ```sh\n  npm test\n  ```' + notes
  const example = '## 目的\n\n初稿。\n\n```md\n## 達成ライン\n\n10人\n```'
  describe.each([
    ['pasted commands', '## 目的\n\n' + pasted + '\n\n## 達成ライン\n\n' + pasted + '\n\n30人' + notes],
    ['a numbered list with two spaces', listGoal],
    ['a fenced example only', example + notes],
  ])('a hidden success line in %s', (_, before) => {
    test.each(['replace', 'clear', 'edit one sentence'])('cannot %s in purpose', operation => {
      const purpose = readGoalSections(before).purpose
      const edit = purpose.replace(/npm ci|初稿。/, 'Preview')
      const value = operation === 'replace' ? 'Preview' : operation === 'clear' ? '' : edit
      expect(value).not.toBe(purpose)
      expect(() => writeGoalSection(before, 'purpose', value, '目的')).toThrow('Ambiguous goal section boundary')
    })

    test('cannot append a duplicate success line', () => {
      expect(readGoalSections(before).successLine).toBe('')
      expect(() => writeGoalSection(before, 'successLine', 'Two', '達成ライン')).toThrow('Ambiguous goal section boundary')
    })
  })

  describe.each([
    ['numbered list', listGoal + '\n## 達成ライン\n\nTwo\n', 'Two'],
    ['success line example', example + '\n\n## 達成ライン\n\n30人' + notes, '30人'],
    ['notes example', '---\nstatus: todo\n---\n## 目的\n\n初稿。\n```md\n## メモ\nexample\n```\n\n## 達成ライン\n\n30人' + notes, '30人'],
  ])('the same heading inside and outside a %s', (_, before, success) => {
    test('protects the example in purpose', () => {
      expect(() => writeGoalSection(before, 'purpose', 'Preview', '目的')).toThrow('Ambiguous goal section boundary')
    })

    test.each(['successLine', 'notes'] as const)('allows editing the outer %s', key => {
      const next = writeGoalSection(before, key, 'Updated', headings[key])
      expect(next).toBe(before.replace(key === 'notes' ? 'Friday' : success, 'Updated'))
      expect(readGoalSections(next)).toEqual({ ...readGoalSections(before), [key]: 'Updated' })
    })
  })

  test.each(['## メモ', '### nOTes', '# PuRPoSe', '## SUCCESS LINE'])('protects a fenced %s regardless of case', heading => {
    const code = '\n```md\n' + heading + '\n```'
    const before = note({ ...fields, purpose: 'Build' + code })
    expect(() => writeGoalSection(before, 'purpose', 'Preview' + code, 'Purpose')).toThrow('Ambiguous goal section boundary')
  })

  test.each([...NOTES_HEADINGS, 'NOTES', 'SuCcEsS LiNe', 'PURPOSE'])('protects a nested %s regardless of case', name => {
    const before = '# 目的\nBuild\n### ' + name + '\nFriday'
    expect(() => writeGoalSection(before, 'purpose', 'Preview', '目的')).toThrow('Ambiguous goal section boundary')
  })

  test.each([
    ['# 目的\n\nBuild\n\n# 達成ライン\n\nOne demo\n\n# メモ\n\nFriday\n', '# 目的\n\nPreview\n\n# 達成ライン\n\nOne demo\n\n# メモ\n\nFriday\n'],
    ['## 目的\n\nBuild\n### 手順\nCheck\n\n## 達成ライン\n\nOne demo\n\n## メモ\n\nFriday\n', '## 目的\n\nPreview\n\n## 達成ライン\n\nOne demo\n\n## メモ\n\nFriday\n'],
  ])('replaces a clear section in %s', (before, expected) => {
    const next = writeGoalSection(before, 'purpose', 'Preview', '目的')
    expect(next).toBe(expected)
    expect(readGoalSections(next)).toEqual({ ...fields, purpose: 'Preview' })
  })

  test('protects a same-level heading found only by ending the list at the outdent', () => {
    const before = note({ ...fields, purpose: '- run\n  ```md\nText\n\n## Part\n\nMore\n  ```' })
    expect(() => writeGoalSection(before, 'purpose', 'Preview', 'Purpose')).toThrow()
  })

  const withCode = { ...fields, purpose: 'Build\n' + inline }
  const list = '- ```sh\n  # start\n  npm run dev\n  ```'
  const withList = { ...fields, purpose: 'Build\n' + list }
  describe.each([
    ['tab-indented commands', '- build\n  ```sh\n\tnpm ci\n\n\tnpm run build\n  ```'],
    ['pasted commands', '- run\n  ```sh\nnpm ci\n\nnpm run build\n  ```'],
    ['a pasted comment', '- run\n  ```sh\nnpm ci\n\n# build\nnpm run build\n  ```'],
  ])('list with %s', (_, purpose) => {
    test.each(['purpose', 'successLine'] as const)('writes %s', key => {
      const before = { ...fields, purpose }
      const next = writeGoalSection(note(before), key, 'Preview', headings[key])
      const expected = { ...before, [key]: 'Preview' }
      expect(next).toBe(note(expected))
      expect(readGoalSections(next)).toEqual(expected)
      expect(readGoalSections(note(before))).toEqual(before)
    })
  })

  describe.each(['##', '#'])('tab-indented close before %s', level => {
    const purpose = '- ```sh\n\tnpm run dev\n\t```'
    const notes = '- ```sh\n\tnpm test\n\t```'
    const middle = '\n' + level + ' メモ\n' + notes + '\n' + level + ' 達成ライン\n'
    const before = '## 目的\n' + purpose + middle + 'One demo\n'
    test.each(['purpose', 'successLine'] as const)('writes %s without blank lines between sections', key => {
      const next = writeGoalSection(before, key, 'Preview', headings[key])
      const expected = key === 'purpose'
        ? '## 目的\n\nPreview\n' + middle + 'One demo\n'
        : '## 目的\n' + purpose + middle + '\nPreview\n'
      expect(next).toBe(expected)
      expect(readGoalSections(next)).toEqual({ ...fields, purpose, notes, [key]: 'Preview' })
    })
  })

  test.each([
    ['an unclosed list before notes', '## 目的\n- ```sh\n  npm run dev\n# メモ\n- ```sh\n  npm test\n  ```'],
    ['an ordered list before Budget', '### 目的\n1. ```md\n   ```\n  ~~~npm run dev~~~\n   `````\n## Budget\n  ~~~'],
  ])('refuses to overwrite a higher heading after %s', (_, before) => {
    let body = before
    expect(() => { body = writeGoalSection(body, 'purpose', 'Preview', '目的') }).toThrow('Ambiguous goal section boundary')
    expect(body).toBe(before)
  })

  test.each([
    ['replace a list with flush-left code', { ...fields, purpose: '- run\n  ```sh\nnpm run dev\n  ```' }, 'purpose', 'Preview'],
    ['replace a list with a flush-left close and inline code', { ...fields, purpose: '- x\n  ```\nx\n```\n```x```' }, 'purpose', 'Preview'],
    ['replace a list with a flush-left comment', { ...fields, purpose: '- run\n  ```sh\n# start\nnpm run dev\n  ```' }, 'purpose', 'Preview'],
    ['replace a list with a flush-left close', { ...fields, purpose: '- run\n  ```sh\n  npm run dev\n```' }, 'purpose', 'Preview'],
    ['clear a list', withList, 'purpose', ''],
    ['edit the success line after a list', withList, 'successLine', 'Two demos'],
    ['insert a list with a code comment', fields, 'purpose', list],
    ['edit a sentence', withCode, 'purpose', 'Preview\n' + inline],
    ['replace the purpose', withCode, 'purpose', 'Preview'],
    ['clear the purpose', withCode, 'purpose', ''],
    ['update the success line in place', withCode, 'successLine', 'Two demos'],
    ['keep notes after the success line', { ...fields, successLine: inline }, 'successLine', 'Two demos'],
    ['keep references after notes', { ...fields, notes: inline }, 'notes', 'Saturday'],
    ['insert inline code followed by a block', fields, 'purpose', inline + '\n' + block],
  ] as const)('%s', (_, before, key, value) => {
    const next = writeGoalSection(note(before), key, value, headings[key])
    const expected = { ...before, [key]: value }
    expect(next).toBe(note(expected))
    expect(readGoalSections(next)).toEqual(expected)
    expect(readGoalSections(note(before))).toEqual(before)
  })

  test.each([
    ['a bullet with a code comment', list],
    ['a star', '* ```\n  make\n  ```'],
    ['a plus and a tilde fence', '+ ~~~sh\n  # start\n  ~~~'],
    ['a numbered item', '1. ```sh\n   make\n   ```'],
    ['a parenthesis', '1) ```sh\n   make\n   ```'],
    ['two digits', '10. ```sh\n    make\n    ```'],
    ['a fence on the next line', '- run\n  ```\n  make\n  ```'],
    ['an indented closing fence', '- run\n  ```\n  make\n    ```'],
    ['four spaces inside a list', '- run\n\n    ```\n    make\n    ```'],
    ['nested items', '- outer\n  - ```\n    make\n    ```\n  ```\n  # outer\n    ```'],
    ['two markers together', '- - ~~~\n    make\n    ~~~'],
    ['two items with code', list + '\n- ~~~\n  # next\n  ~~~'],
    ['inline code and a block', '- ' + inline + '\n' + list],
    ['a blank and a bullet in code', '- ```\n\n  - ~~~\n  # start\n  ```'],
    ['an unclosed list fence', '- run\n  ```sh\n  # start'],
    ['an unclosed inner fence', '- - ```\n    make\n  still outside\n  ~~~\n  # outer\n  ~~~'],
    ['inline list code', '- ' + inline],
    ['a quoted block', '> ```sh\n> make\n> ```'],
    ['different indents outside a list', '  ```sh\nmake\n```'],
    ['a thematic break', '* * *\n  ```sh\n# start\n```'],
    ['five spaces after a marker', '-     ```\n  ```sh\n  # start\n  ```'],
    ['trailing text', inline + ' then preview'],
    ['four backticks', '`' + inline + '`'],
    ['one space', ' ' + inline],
    ['two spaces', '  ' + inline],
    ['three spaces', '   ' + inline],
    ['plain text', 'Preview'],
    ['single backticks', '`npm run dev`'],
    ['a fenced heading', block],
    ['inline code inside a fence', '```md\n' + inline + '\n# example\n```'],
    ['a tilde fence with backticks in its info string', '~~~`md`\n# example\n~~~'],
  ])('keeps the next section after %s', (_, code) => {
    const before = { ...fields, purpose: 'Build\n' + code }
    const expected = { ...before, purpose: 'Preview\n' + code }
    const next = writeGoalSection(note(before), 'purpose', expected.purpose, 'Purpose')
    expect(next).toBe(note(expected))
    expect(readGoalSections(next)).toEqual(expected)
    expect(readGoalSections(note(before))).toEqual(before)
  })

  describe.each([
    ['after', '```\n```sh\n```\n' + inline],
    ['inside', '```md\n```js\n```a```\n```'],
  ])('one-line code %s a fence containing a language marker', (_, code) => {
    test.each([
      ['purpose', 'Preview'],
      ['purpose', 'Preview\n' + code],
      ['purpose', ''],
      ['successLine', 'Two demos'],
    ] as const)('writes %s as "%s"', (key, value) => {
      const before = { ...fields, purpose: 'Build\n' + code }
      const next = writeGoalSection(note(before), key, value, headings[key])
      const expected = { ...before, [key]: value }
      expect(next).toBe(note(expected))
      expect(readGoalSections(next)).toEqual(expected)
      expect(readGoalSections(note(before))).toEqual(before)
    })
  })

  test.each([
    ['```\nrun\n``` ここまで', 'One demo'],
    ['```\nrun\n``` ここまで', '```js\nb\n```'],
    ['```js\na\n```js', 'One demo'],
    ['```js\na\n```js', '```js\nb\n```'],
    ['~~~\na\n~~~ end', 'One demo'],
    ['~~~\na\n~~~ end', '```js\nb\n```'],
  ])('refuses to swallow or duplicate a section between "%s" and "%s"', (purpose, successLine) => {
    const before = note({ ...fields, purpose, successLine })
    for (const key of ['purpose', 'successLine'] as const) {
      expect(() => writeGoalSection(before, key, 'Preview', headings[key])).toThrow()
    }
  })

  test.each([
    { ...fields, notes: '```\nrun\n``` ここまで' },
    { ...fields, notes: '```sh\n# example' },
    { ...fields, purpose: inline + '\n' + block },
  ])('saves a clear purpose boundary in $purpose / $notes', (before) => {
    const next = writeGoalSection(note(before), 'purpose', 'Preview', 'Purpose')
    expect(next).toBe(note({ ...before, purpose: 'Preview' }))
    expect(readGoalSections(next)).toEqual({ ...readGoalSections(note(before)), purpose: 'Preview' })
  })

  const comment = '```x```\n```\n# c\n```'
  function withNotesLast({ purpose, successLine, notes }: typeof fields): string {
    return ['## Purpose', '', purpose, '', '## Success line', '', successLine, '', '## Notes', '', notes, ''].join('\n')
  }

  test('adds notes after a list ending in code', () => {
    const before = '## Purpose\n\nBuild\n\n## Success line\n\n' + list + '\n'
    const next = writeGoalSection(before, 'notes', 'Friday', 'Notes')
    const expected = { ...fields, successLine: list }
    expect(next).toBe(withNotesLast(expected))
    expect(readGoalSections(next)).toEqual(expected)
  })

  test.each(['```', '```\na\n``` ここまで', '```\n```js\n```'])(
    'notes containing "%s" do not turn a code comment into a purpose boundary', notes => {
      const before = withNotesLast({ ...fields, purpose: comment, notes })
      for (const purpose of ['Preview', 'Preview\n' + comment, '']) {
        const expected = { ...fields, purpose, notes }
        const next = writeGoalSection(before, 'purpose', purpose, 'Purpose')
        expect(next).toBe(withNotesLast(expected))
        expect(readGoalSections(next)).toEqual(expected)
      }
    },
  )

  test('an open fence in notes does not prevent editing a success line with a code comment', () => {
    const before = { ...fields, successLine: comment, notes: '```' }
    const expected = { ...before, successLine: 'Two demos' }
    const next = writeGoalSection(withNotesLast(before), 'successLine', expected.successLine, 'Success line')
    expect(next).toBe(withNotesLast(expected))
    expect(readGoalSections(next)).toEqual(expected)
  })

  test.each([
    ['```\n```x```\n## c\n```', 'Friday', 'purpose'],
    ['```md\n```js\n# c\n```', 'Friday', 'purpose'],
    ['```\n```\n```\n```x```', '```', 'purpose'],
    ['```\n```\n```\n```x```', '```', 'successLine'],
  ] as const)('protects former section boundaries in "%s" with notes "%s" when editing %s', (purpose, notes, key) => {
    const before = withNotesLast({ ...fields, purpose, notes })
    expect(() => writeGoalSection(before, key, 'Preview', headings[key])).toThrow()
  })

  const unclear = '```\nrun\n``` ここまで'
  const hiddenNotes = withNotesLast({ purpose: inline, successLine: unclear, notes: 'Friday' })
  test.each([
    ['swallowing notes after inline code', 'successLine', hiddenNotes],
    ['duplicating hidden notes', 'notes', hiddenNotes],
    ['overwriting the second notes section', 'notes',
      ['## Purpose', '', unclear, '', '## Notes', '', '```sh\nmake\n```', '', '## Notes', '', 'Second', ''].join('\n')],
    ['adding a missing success line inside code', 'successLine', '## Notes\n\n' + unclear + '\n'],
  ] as const)('refuses %s', (_, key, before) => {
    expect(() => writeGoalSection(before, key, 'Preview', headings[key])).toThrow()
  })

  test('replaces an unfinished example at the end of the note', () => {
    const next = writeGoalSection('## Purpose\n\n```js\na\n', 'purpose', 'Preview', 'Purpose')
    expect(next).toBe('## Purpose\n\nPreview\n')
    expect(readGoalSections(next)).toEqual({ purpose: 'Preview', successLine: '', notes: '' })
  })

  test.each(['```sh', '~~~npm run dev~~~'])('an unclosed %s reads to the end but protects a hidden success line', (marker) => {
    const purpose = marker + '\n## Success line\n\nExample'
    const before = '## Purpose\n\n' + purpose + '\n'
    expect(readGoalSections(before)).toEqual({ purpose, successLine: '', notes: '' })
    expect(() => writeGoalSection(before, 'purpose', 'Preview', 'Purpose')).toThrow('Ambiguous goal section boundary')
  })
})
