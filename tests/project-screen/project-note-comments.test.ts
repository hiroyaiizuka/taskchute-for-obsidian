import { addProjectComment, readProjectComments, removeProjectComment } from '@/features/project/services/projectNoteComments'
import { addRunningLogEntry } from '@/features/project/services/projectNoteLogMarkdown'

const first = { date: '2026-12-17', time: '18:10', text: 'Opens on 1/31' }
const second = { date: '2026-12-18', time: '11:02', text: 'Three fields at most\nName, mail, reason' }
const note = (body: string) => `# Course site\n\n## Log${body}`

test('comments are read back oldest first, and not the tasks\'', () => {
  let body = addProjectComment('\n', second).body
  body = addProjectComment(body, first).body
  body = addRunningLogEntry(body, '2026-12-18', '10:00 meeting', ['        - 10:05 Began late']).body
  expect(body).toBe(`
- [[2026-12-18]]
    - 💬 11:02 Three fields at most
        - Name, mail, reason
    - 10:00 meeting
        - 10:05 Began late

- [[2026-12-17]]
    - 💬 18:10 Opens on 1/31
`)
  expect(readProjectComments(note(body))).toEqual([first, second])
  expect(readProjectComments('# No log')).toEqual([])
})

test('one taken out goes with its lines, and its day when that leaves it empty', () => {
  const start = addRunningLogEntry('\n', '2026-12-18', 'Task', ['        - 10:05 Kept']).body
  const both = addProjectComment(addProjectComment(start, second).body, first).body
  expect(removeProjectComment(removeProjectComment(both, first).body, second)).toEqual({ body: start, changed: true })
  expect(removeProjectComment(both, { ...first, text: 'Another' }).changed).toBe(false)
})

test('a blank one is not written', () => {
  expect(addProjectComment('\n', { ...first, text: ' \n ' })).toEqual({ body: '\n', changed: false })
})
