import {
  isProjectInstructionsFrontmatter,
  pickFreeNotePath,
  readProjectInstructionsLink,
  stripFrontmatter,
} from '@/features/project/instructions/ProjectInstructionsConfig'

describe('ProjectInstructionsConfig', () => {
  test.each([
    ['[[Site の指示]]', 'Site の指示'],
    ['[[Projects/Site の指示|指示]]', 'Projects/Site の指示'],
    ['[[Site の指示#Rules]]', 'Site の指示'],
    ['Site の指示', 'Site の指示'],
  ])('reads the link %p', (value, expected) => {
    expect(readProjectInstructionsLink({ ai_instructions: value })).toBe(expected)
  })

  test.each([undefined, {}, { ai_instructions: '' }, { ai_instructions: '[[]]' }, { ai_instructions: 3 }])(
    'no link in %p',
    (frontmatter) => {
      expect(readProjectInstructionsLink(frontmatter as Record<string, unknown>)).toBeNull()
    },
  )

  test('recognises an instructions note by its kind', () => {
    expect(isProjectInstructionsFrontmatter({ taskchute_kind: 'project-instructions' })).toBe(true)
    expect(isProjectInstructionsFrontmatter({ status: 'todo' })).toBe(false)
    expect(isProjectInstructionsFrontmatter(undefined)).toBe(false)
  })

  test('adds " 2", " 3", … when the name is taken', () => {
    const taken = new Set(['P/Site の指示.md', 'P/Site の指示 2.md'])
    expect(pickFreeNotePath('P', 'Site の指示', (path) => taken.has(path))).toBe('P/Site の指示 3.md')
    expect(pickFreeNotePath('P', 'Other の指示', (path) => taken.has(path))).toBe('P/Other の指示.md')
    expect(pickFreeNotePath('', 'Root', () => false)).toBe('Root.md')
  })

  test('strips the frontmatter block', () => {
    expect(stripFrontmatter('---\na: 1\n---\nbody\n')).toBe('body\n')
    expect(stripFrontmatter('no frontmatter')).toBe('no frontmatter')
  })
})
