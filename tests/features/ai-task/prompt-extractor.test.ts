import {
  EXACT_PROMPT_END_MARKER,
  EXACT_PROMPT_START_MARKER,
  extractPromptSection,
} from '@/features/ai-task/services/PromptExtractor'

describe('extractPromptSection', () => {
  // Regex path (no heading metadata): the note text alone decides.
  test.each<[string, string, string | null]>([
    [
      'extracts the body under "## Prompt" until end of file',
      ['# Task note', '', '## Prompt', 'Say hello in one line.', 'Keep it short.'].join('\n'),
      'Say hello in one line.\nKeep it short.',
    ],
    [
      'stops at the next level-2 heading',
      ['## Prompt', 'Only this line.', '## Notes', 'Not part of the prompt.'].join('\n'),
      'Only this line.',
    ],
    [
      'stops at the next level-1 heading',
      ['## Prompt', 'Prompt body.', '# Appendix', 'Ignored.'].join('\n'),
      'Prompt body.',
    ],
    ['matches the heading case-insensitively', ['## prompt', 'lower case heading works.'].join('\n'), 'lower case heading works.'],
    ['tolerates extra whitespace and closing hashes on the heading line', ['##   Prompt  ##', 'body here'].join('\n'), 'body here'],
    ['returns null when there is no Prompt heading', ['# Title', 'no prompt section'].join('\n'), null],
    ['handles CRLF line endings', '## Prompt\r\nline one\r\nline two\r\n## Next\r\nrest', 'line one\nline two'],
    // TaskCreationService escapes hash-leading prompt lines so they do not
    // terminate the section; extraction reverses that escaping.
    [
      'unescapes escaped H1/H2 lines back to the entered prompt text',
      ['## Prompt', 'Intro line.', '\\# Overview', 'Details.', '\\## Steps', 'Done.'].join('\n'),
      'Intro line.\n# Overview\nDetails.\n## Steps\nDone.',
    ],
    // A prompt line entered as "\# literal" is written as "\\# literal".
    ['strips exactly one backslash so pre-escaped lines survive the round trip', ['## Prompt', '\\\\# literal'].join('\n'), '\\# literal'],
    ['unescapes hash-leading lines that are not headings (tags)', ['## Prompt', '\\#tag mention', 'tail'].join('\n'), '#tag mention\ntail'],
    [
      'leaves backslashes elsewhere in the line untouched',
      ['## Prompt', 'path C:\\temp and \\# not at line start? no: mid-line'].join('\n'),
      'path C:\\temp and \\# not at line start? no: mid-line',
    ],
    // CommonMark (and Obsidian's heading cache) recognizes ATX headings
    // indented by up to three spaces, so the stop condition covers them too.
    ['stops at an indented H2 heading', ['## Prompt', 'body line', '  ## Next section', 'after'].join('\n'), 'body line'],
    ['stops at an indented H1 heading', ['## Prompt', 'body line', '   # Top', 'after'].join('\n'), 'body line'],
    [
      'leaves 4-space-indented hash lines untouched (indented code, not a heading)',
      ['## Prompt', 'code:', '    # code comment', '    \\# escaped inside code', 'after'].join('\n'),
      'code:\n    # code comment\n    \\# escaped inside code\nafter',
    ],
  ])('%s', (_label, content, expected) => {
    expect(extractPromptSection(content)).toBe(expected)
  })

  test('keeps level-3 subheadings inside the body', () => {
    const content = [
      '## Prompt',
      'Intro.',
      '### Details',
      'More detail.',
      '## Next section',
    ].join('\n')
    expect(extractPromptSection(content)).toBe('Intro.\n### Details\nMore detail.')
  })

  test('does not match a level-3 "### Prompt" heading', () => {
    const content = ['### Prompt', 'not a level-2 section'].join('\n')
    expect(extractPromptSection(content)).toBeNull()
  })

  test('returns null when the Prompt section body is empty', () => {
    const content = ['## Prompt', '', '   ', '## Next'].join('\n')
    expect(extractPromptSection(content)).toBeNull()
  })

  test('keeps the legacy trim behavior when exact markers are absent', () => {
    const content = ['## Prompt', '', '  legacy body  ', ''].join('\n')
    expect(extractPromptSection(content)).toBe('legacy body')
  })

  test('preserves outer whitespace exactly between generated markers', () => {
    const prompt = '\n    indented first line  \nlast line  \n'
    const content = [
      '## Prompt',
      '',
      EXACT_PROMPT_START_MARKER,
      ...prompt.split('\n'),
      EXACT_PROMPT_END_MARKER,
      '## Next',
    ].join('\n')

    expect(extractPromptSection(content)).toBe(prompt)
  })

  test('treats marked whitespace-only content as an empty prompt', () => {
    const content = [
      '## Prompt',
      EXACT_PROMPT_START_MARKER,
      '  ',
      '\t',
      EXACT_PROMPT_END_MARKER,
    ].join('\n')

    expect(extractPromptSection(content)).toBeNull()
  })

  test('preserves exact marked whitespace on the heading-metadata path', () => {
    const prompt = '\tfirst\nlast  '
    const content = [
      '# Task',
      '## Prompt',
      EXACT_PROMPT_START_MARKER,
      ...prompt.split('\n'),
      EXACT_PROMPT_END_MARKER,
      '## Next',
    ].join('\n')
    const headings = [
      { heading: 'Task', level: 1, position: { start: { line: 0 } } },
      { heading: 'Prompt', level: 2, position: { start: { line: 1 } } },
      { heading: 'Next', level: 2, position: { start: { line: 6 } } },
    ]

    expect(extractPromptSection(content, headings)).toBe(prompt)
  })

  test('uses heading metadata when provided', () => {
    const content = [
      '# Title',
      'intro',
      '## Prompt',
      'from cache path',
      '## After',
      'tail',
    ].join('\n')
    const headings = [
      { heading: 'Title', level: 1, position: { start: { line: 0 } } },
      { heading: 'Prompt', level: 2, position: { start: { line: 2 } } },
      { heading: 'After', level: 2, position: { start: { line: 4 } } },
    ]
    expect(extractPromptSection(content, headings)).toBe('from cache path')
  })

  test('heading metadata match is case-insensitive', () => {
    const content = ['## PROMPT', 'shouting'].join('\n')
    const headings = [
      { heading: 'PROMPT', level: 2, position: { start: { line: 0 } } },
    ]
    expect(extractPromptSection(content, headings)).toBe('shouting')
  })

  test('body from heading metadata continues across level-3 headings', () => {
    const content = [
      '## Prompt',
      'a',
      '### Sub',
      'b',
      '# Stop',
      'c',
    ].join('\n')
    const headings = [
      { heading: 'Prompt', level: 2, position: { start: { line: 0 } } },
      { heading: 'Sub', level: 3, position: { start: { line: 2 } } },
      { heading: 'Stop', level: 1, position: { start: { line: 4 } } },
    ]
    expect(extractPromptSection(content, headings)).toBe('a\n### Sub\nb')
  })

  test('falls back to regex scan when heading metadata has no Prompt entry', () => {
    const content = ['## Prompt', 'still found'].join('\n')
    const headings = [
      { heading: 'Other', level: 2, position: { start: { line: 10 } } },
    ]
    expect(extractPromptSection(content, headings)).toBe('still found')
  })

  test('falls back to regex scan when heading metadata is empty', () => {
    const content = ['## Prompt', 'found via regex'].join('\n')
    expect(extractPromptSection(content, [])).toBe('found via regex')
  })

  describe('backslash-escaped hash lines (write-time escaping counterpart)', () => {
    test('unescapes on the heading-metadata path too', () => {
      const content = ['## Prompt', '\\# Overview', 'body'].join('\n')
      const headings = [
        { heading: 'Prompt', level: 2, position: { start: { line: 0 } } },
      ]
      expect(extractPromptSection(content, headings)).toBe('# Overview\nbody')
    })
  })

  describe('indented (1-3 space) hash lines — CommonMark heading indentation', () => {
    // Carried WARNING regression: CommonMark (and Obsidian's heading cache)
    // recognizes ATX headings indented by up to three spaces, so the stop
    // condition and the escape pair must cover them too.
    test('unescapes escaped hash lines behind 1-3 spaces of indentation', () => {
      const content = [
        '## Prompt',
        'intro',
        '  \\# indented item',
        '   \\\\## keep one backslash',
      ].join('\n')
      expect(extractPromptSection(content)).toBe(
        'intro\n  # indented item\n   \\## keep one backslash',
      )
    })

  })
})
