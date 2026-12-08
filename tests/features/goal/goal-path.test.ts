import { TFile, TFolder, type App } from 'obsidian'
import { buildTaskGoalPath, collectGoalChain, extractSection } from '@/features/goal/GoalPath'
import { GOAL_PATH_LIMIT, buildGoalPathBlock, composeAiTaskInitialPrompt } from '@/features/ai-task/services/AiTaskInitialPrompt'

function makeFile(path: string): TFile {
  const file = new TFile()
  file.path = path
  file.basename = path.split('/').pop()!.replace(/\.md$/, '')
  file.extension = 'md'
  return file
}

interface NoteSpec {
  frontmatter: Record<string, unknown>
  body?: string
}

function createApp(notes: Record<string, NoteSpec>): App {
  const files = new Map(Object.keys(notes).map((path) => [path, makeFile(path)]))
  const folder = new TFolder()
  folder.path = 'Goals'
  ;(folder as unknown as { children: TFile[] }).children = [...files.values()].filter((file) =>
    file.path.startsWith('Goals/'),
  )
  return {
    vault: {
      getAbstractFileByPath: (path: string) => (path === 'Goals' ? folder : files.get(path) ?? null),
      cachedRead: async (file: TFile) => notes[file.path].body ?? '',
    },
    metadataCache: {
      getFileCache: (file: TFile) => ({ frontmatter: notes[file.path]?.frontmatter }),
      getFirstLinkpathDest: (linkpath: string) =>
        [...files.values()].find((file) => file.basename === linkpath) ?? null,
    },
  } as unknown as App
}

const body = (purpose: string, success: string) =>
  `## 目的\n\n${purpose}\n\n## 達成ライン\n\n${success}\n\n## メモ\n\nいろいろ\n`

const NOTES: Record<string, NoteSpec> = {
  'Goals/会社を伸ばす.md': { frontmatter: {}, body: body('売上を伸ばす', '年商 2 倍') },
  'Goals/講座ローンチ.md': { frontmatter: { parent_goal: '[[会社を伸ばす]]' }, body: body('講座を世に出す', '12/23 に開講') },
  'Goals/集客する.md': { frontmatter: { parent_goal: '[[講座ローンチ]]' }, body: body('受講生を集める', '申込 50 人') },
  'Goals/広告.md': { frontmatter: { parent_goal: '[[集客する]]' }, body: body('広告を出す', 'CPA 3,000 円以下') },
  'Goals/ひとり.md': { frontmatter: {}, body: 'no sections here' },
  'Projects/講座サイト.md': { frontmatter: { goal: '[[集客する]]' } },
}

describe('extractSection', () => {
  test('reads a section up to the next heading of the same level', () => {
    const content = '# Title\n\n## 目的\n\nline 1\n### sub\nline 2\n\n## 達成ライン\n\ndone'
    expect(extractSection(content, ['目的'])).toBe('line 1\n### sub\nline 2')
    expect(extractSection(content, ['Success line', '達成ライン'])).toBe('done')
  })

  test("'' when there is no such section", () => {
    expect(extractSection('just text', ['目的'])).toBe('')
  })

  test('English headings, any case', () => {
    expect(extractSection('## Purpose\n\nShip it', ['目的', 'purpose'])).toBe('Ship it')
  })
})

describe('collectGoalChain', () => {
  test('stops at the depth limit and at a loop', () => {
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((name) => makeFile(`Goals/${name}.md`))
    const parents = new Map([[a, b], [b, c], [c, d], [d, null]])
    expect(collectGoalChain(a, (goal) => parents.get(goal) ?? null).map((goal) => goal.basename)).toEqual([
      'a',
      'b',
      'c',
    ])
    const loop = new Map([[a, b], [b, a]])
    expect(collectGoalChain(a, (goal) => loop.get(goal) ?? null, 10)).toEqual([a, b])
  })
})

describe('buildTaskGoalPath', () => {
  const app = createApp(NOTES)
  const build = (frontmatter: Record<string, unknown>) =>
    buildTaskGoalPath(app, 'Tasks/Write.md', frontmatter, 'Goals')

  test('one goal', async () => {
    const path = await build({ goal: '[[会社を伸ばす]]' })
    expect(path?.entries).toEqual([
      { name: '会社を伸ばす', purpose: '売上を伸ばす', successLine: '年商 2 倍', notePath: 'Goals/会社を伸ばす.md' },
    ])
  })

  test('three goals, top-down', async () => {
    const path = await build({ goal: '[[集客する]]' })
    expect(path?.entries.map((entry) => entry.name)).toEqual(['会社を伸ばす', '講座ローンチ', '集客する'])
  })

  test('four or more: the top goals beyond three are left out', async () => {
    const path = await build({ goal: '[[広告]]' })
    expect(path?.entries.map((entry) => entry.name)).toEqual(['講座ローンチ', '集客する', '広告'])
  })

  test('a goal without the sections still comes with its name and note', async () => {
    const path = await build({ goal: '[[ひとり]]' })
    expect(path?.entries).toEqual([{ name: 'ひとり', purpose: '', successLine: '', notePath: 'Goals/ひとり.md' }])
  })

  test('a goal note that is not found gives no path', async () => {
    expect(await build({ goal: '[[ない]]' })).toBeNull()
    expect(await build({})).toBeNull()
  })

  test('a goal inherited from the project comes the same way', async () => {
    const path = await build({ project: '[[講座サイト]]' })
    expect(path).toMatchObject({ source: 'project', projectNotePath: 'Projects/講座サイト.md' })
    expect(path?.entries.map((entry) => entry.name)).toEqual(['会社を伸ばす', '講座ローンチ', '集客する'])
  })
})

describe('the goal path in the prompt', () => {
  const entries = [
    { name: 'Top', purpose: 'Grow', successLine: 'Double', notePath: '/vault/Goals/Top.md' },
    { name: 'Own', purpose: 'Ship', successLine: 'Live by 12/23', notePath: '/vault/Goals/Own.md' },
  ]

  test('comes first, then the project instructions, then the task', () => {
    const prompt = composeAiTaskInitialPrompt({
      goalPath: entries,
      projectInstructions: { projectName: 'Site', text: 'Rule.' },
      taskPrompt: 'Do X.',
    })
    const order = ['# Goal path', '## 1. Top', '## 2. Own', '# Project instructions', 'Do X.'].map((part) =>
      prompt.indexOf(part),
    )
    expect(order.every((index) => index >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(prompt).toContain('Purpose: Ship')
    expect(prompt).toContain('Success line: Live by 12/23')
    expect(prompt).toContain('Note: /vault/Goals/Own.md')
  })

  test('no goal and no instructions: the prompt is unchanged', () => {
    expect(composeAiTaskInitialPrompt({ goalPath: null, projectInstructions: null, taskPrompt: 'Do X.' })).toBe(
      'Do X.',
    )
    expect(composeAiTaskInitialPrompt({ goalPath: [], projectInstructions: null, taskPrompt: 'Do X.' })).toBe('Do X.')
  })

  test('over the limit, the top goals are shortened first', () => {
    const long = 'あ'.repeat(1400)
    const block = buildGoalPathBlock([
      { name: 'Top', purpose: long, successLine: long, notePath: '/v/Top.md' },
      { name: 'Own', purpose: 'Ship', successLine: 'Live', notePath: '/v/Own.md' },
    ])!
    expect(block.truncated).toBe(true)
    expect(block.text.length).toBeLessThanOrEqual(GOAL_PATH_LIMIT)
    expect(block.text).toContain('Purpose: Ship')
    expect(block.text).toContain('Note: /v/Top.md')
  })

  test('the limit counts characters, so emoji under it are kept whole', () => {
    // 1,300 emoji are 2,600 UTF-16 units each way: over 3,000 units, under 3,000 characters.
    const emoji = '🎯'.repeat(1300)
    const block = buildGoalPathBlock([{ name: 'Own', purpose: emoji, successLine: '', notePath: '/v/Own.md' }])!
    expect(block.truncated).toBe(false)
    expect(block.text).toContain(emoji)
  })
})
