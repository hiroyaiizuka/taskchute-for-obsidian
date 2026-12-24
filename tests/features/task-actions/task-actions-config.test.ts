import {
  applyTaskActionsToFrontmatter,
  isOpenableTaskActionUrl,
  readTaskActions,
  resolveTaskActionOpener,
} from '@/features/task-actions/TaskActionsConfig'

describe('readTaskActions', () => {
  test('reads open_url and run_ai_task in order', () => {
    expect(
      readTaskActions({
        task_actions: [
          { type: 'open_url', url: ' https://zoom.us/j/1 ' },
          { type: 'run_ai_task', taskId: 'tc-task-1' },
        ],
      }),
    ).toEqual([
      { type: 'open_url', url: 'https://zoom.us/j/1', openIn: 'obsidian' },
      { type: 'run_ai_task', taskId: 'tc-task-1' },
    ])
  })

  test('treats an omitted or start trigger as start', () => {
    expect(
      readTaskActions({
        task_actions: [
          { type: 'open_url', url: 'https://a.example', trigger: 'start' },
          { type: 'open_url', url: 'https://b.example' },
        ],
      }),
    ).toHaveLength(2)
  })

  test('ignores unknown types, unknown triggers and malformed entries', () => {
    expect(
      readTaskActions({
        task_actions: [
          { type: 'open_note', path: 'a.md' },
          { type: 'open_url', url: 'https://a.example', trigger: 'complete' },
          { type: 'open_url', url: 'https://a.example', trigger: 3 },
          { type: 'open_url' },
          { type: 'open_url', url: '   ' },
          { type: 'run_ai_task', taskId: 42 },
          'open_url',
          null,
          ['open_url'],
          { type: 'open_url', url: 'https://kept.example' },
        ],
      }),
    ).toEqual([{ type: 'open_url', url: 'https://kept.example', openIn: 'obsidian' }])
  })

  test.each([undefined, null, {}, { task_actions: 'x' }, { task_actions: { type: 'open_url' } }])(
    'returns no actions for %p',
    (frontmatter) => {
      expect(readTaskActions(frontmatter as Record<string, unknown>)).toEqual([])
    },
  )

  test('does not mutate its input', () => {
    const entries = [{ type: 'open_url', url: ' https://a.example ' }, { type: 'nope' }]
    const frontmatter = { task_actions: entries }
    const snapshot = JSON.stringify(frontmatter)
    readTaskActions(frontmatter)
    expect(JSON.stringify(frontmatter)).toBe(snapshot)
  })
})

describe('open_in', () => {
  test('reads browser, and anything else as the Obsidian default', () => {
    expect(
      readTaskActions({
        task_actions: [
          { type: 'open_url', url: 'https://a.example', open_in: 'browser' },
          { type: 'open_url', url: 'https://b.example', open_in: 'somewhere' },
          { type: 'open_url', url: 'https://c.example' },
        ],
      }).map((action) => (action.type === 'open_url' ? action.openIn : null)),
    ).toEqual(['browser', 'obsidian', 'obsidian'])
  })

  test('keeps right through a read and a write', () => {
    const frontmatter: Record<string, unknown> = {
      task_actions: [{ type: 'open_url', url: 'https://a.example', open_in: 'right' }],
    }
    const actions = readTaskActions(frontmatter)
    expect(actions).toEqual([{ type: 'open_url', url: 'https://a.example', openIn: 'right' }])
    applyTaskActionsToFrontmatter(frontmatter, actions)
    expect(frontmatter).toEqual({
      task_actions: [{ type: 'open_url', url: 'https://a.example', open_in: 'right' }],
    })
  })

  test('leaves open_in out for the Obsidian default, so older notes stay unchanged', () => {
    const frontmatter: Record<string, unknown> = {}
    applyTaskActionsToFrontmatter(frontmatter, [
      { type: 'open_url', url: 'https://zoom.us/j/1', openIn: 'browser' },
      { type: 'open_url', url: 'https://a.example', openIn: 'obsidian' },
    ])
    expect(frontmatter.task_actions).toEqual([
      { type: 'open_url', url: 'https://zoom.us/j/1', open_in: 'browser' },
      { type: 'open_url', url: 'https://a.example' },
    ])
  })
})

describe('applyTaskActionsToFrontmatter', () => {
  test('writes the list and removes the key when it is empty', () => {
    const frontmatter: Record<string, unknown> = { title: 'x' }
    applyTaskActionsToFrontmatter(frontmatter, [
      { type: 'open_url', url: 'https://a.example', openIn: 'obsidian' },
      { type: 'run_ai_task', taskId: 'tc-task-1' },
    ])
    expect(frontmatter.task_actions).toEqual([
      { type: 'open_url', url: 'https://a.example' },
      { type: 'run_ai_task', taskId: 'tc-task-1' },
    ])
    applyTaskActionsToFrontmatter(frontmatter, [])
    expect(frontmatter).toEqual({ title: 'x' })
  })
})

describe('isOpenableTaskActionUrl', () => {
  test.each([
    'https://zoom.us/j/123',
    'zoommtg://zoom.us/join?confno=1',
    'shortcuts://run-shortcut?name=Focus',
    'obsidian://open?vault=v&file=a',
    'mailto:me@example.com',
    'tel:+81312345678',
    'msteams://teams.microsoft.com/l/meetup-join/x',
    'HTTPS://example.com',
    'things:///show?id=today',
    // As in 3.1.0, local files go to the OS too.
    'file:///C:/Users/me/plan.xlsx',
    'C:\\Users\\me\\plan.xlsx',
    'C:/Users/me/plan.xlsx',
  ])('allows %s', (url) => {
    expect(isOpenableTaskActionUrl(url)).toBe(true)
  })

  test.each([
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    ' \tjavascript:alert(1)',
    'java\nscript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    // No scheme, so not a URL.
    '\\\\server\\share\\run.exe',
    'zoom.us/j/123',
    '',
  ])('refuses %p', (url) => {
    expect(isOpenableTaskActionUrl(url)).toBe(false)
  })
})

describe('resolveTaskActionOpener', () => {
  test.each([
    ['https://zoom.us/j/1', 'obsidian', 'obsidian'],
    ['https://zoom.us/j/1', 'browser', 'os'],
    ['HTTP://example.com', 'browser', 'os'],
    ['https://zoom.us/j/1', 'right', 'right'],
    ['HTTP://example.com', 'right', 'right'],
    ['zoommtg://zoom.us/join?confno=1', 'right', 'os'],
    ['obsidian://open?vault=v&file=f', 'right', 'obsidian'],
    ['zoommtg://zoom.us/join?confno=1', 'obsidian', 'os'],
    ['zoommtg://zoom.us/join?confno=1', 'browser', 'os'],
    ['msteams://teams.microsoft.com/l/meetup-join/x', 'obsidian', 'os'],
    ['obsidian://open?vault=v&file=f', 'browser', 'obsidian'],
    ['obsidian://open?vault=v&file=f', 'obsidian', 'obsidian'],
  ] as const)('%s with %s → %s', (url, openIn, expected) => {
    expect(resolveTaskActionOpener(url, openIn)).toBe(expected)
  })
})
