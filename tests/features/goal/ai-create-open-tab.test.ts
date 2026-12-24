import { TFile, type WorkspaceLeaf } from 'obsidian'
import type { AiProposal } from '@/features/goal/proposal/AiProposal'
import { openWrittenNotes, proposalRevisions } from '@/features/goal/proposal/openWrittenNotes'

/**
 * Yokoyama, 12/5: a goal or project made with AI needs no confirm screen. Its
 * note was made just now, so the proposal is written at once and the notes
 * open in tabs beside the goal tree, whose terminal keeps the session.
 */
function file(path: string): TFile {
  return Object.assign(new TFile(), { path, basename: path.replace(/^.*\//, '').replace(/\.md$/, '') })
}

function proposal(parts: Partial<AiProposal>): AiProposal {
  return { version: 1, target: { kind: 'project', name: '講座' }, tasks: [], goals: [], log: [], ...parts }
}

describe('proposalRevisions', () => {
  const written = { created: [], failed: [], logged: 0, updated: 0, updatedFields: [], written: [] }

  test('keeps the first proposal whole', () => {
    const { keepNew } = proposalRevisions()
    const first = proposal({
      tasks: [{ name: '台本を書く', date: null, memo: null }],
      update: { content: '本文', instructions: '指示' },
    })
    expect(keepNew(first)).toEqual(first)
  })

  test('a revised proposal adds only tasks, goals and log lines not written yet, and still updates the note', () => {
    const { keepNew, remember } = proposalRevisions()
    const first = keepNew(
      proposal({
        tasks: [{ name: '台本を書く', date: null, memo: null }],
        goals: [{ name: 'Vault を用意する', due: null, purpose: '', successLine: '' }],
        log: [{ date: '2026-12-05', text: '対象は初心者に\n絞る' }],
      }),
    )
    remember(first, { ...written, createdKeys: ['task:台本を書く', 'goal:vault を用意する'], logged: 1 })
    const revised = keepNew(
      proposal({
        tasks: [
          { name: ' 台本を書く ', date: '2026-12-06', memo: null },
          { name: 'リハーサルする', date: null, memo: null },
        ],
        goals: [{ name: 'vault を用意する', due: null, purpose: '', successLine: '' }],
        // Written as one line, so a change only in the line break is the same line.
        log: [{ date: '2026-12-05', text: '対象は初心者に 絞る' }],
        update: { content: '直した本文' },
      }),
    )
    expect(revised.tasks.map((task) => task.name)).toEqual(['リハーサルする'])
    expect(revised.goals).toEqual([])
    expect(revised.log).toEqual([])
    expect(revised.update).toEqual({ content: '直した本文' })
  })

  test('what failed to be written is tried again by the next proposal', () => {
    const { keepNew, remember } = proposalRevisions()
    const first = keepNew(
      proposal({
        tasks: [
          { name: '台本を書く', date: null, memo: null },
          { name: 'リハーサルする', date: null, memo: null },
        ],
        log: [{ date: '2026-12-05', text: '始めた' }],
      }),
    )
    remember(first, { ...written, createdKeys: ['task:台本を書く'], failed: [{ kind: 'task', name: 'リハーサルする', reason: 'disk full' }], logged: 0 })
    const revised = keepNew(first)
    expect(revised.tasks.map((task) => task.name)).toEqual(['リハーサルする'])
    expect(revised.log).toHaveLength(1)
  })

  test('a failure is matched by kind: a task is remembered when a goal or the note of the same name failed', () => {
    const { keepNew, remember } = proposalRevisions()
    const first = keepNew(
      proposal({
        tasks: [{ name: '講座', date: null, memo: null }],
        goals: [{ name: '講座', due: null, purpose: '', successLine: '' }],
      }),
    )
    remember(first, {
      ...written,
      createdKeys: ['task:講座'],
      failed: [
        { kind: 'goal', name: '講座', reason: 'disk full' },
        { kind: 'target', name: '講座', reason: 'disk full' },
      ],
    })
    const revised = keepNew(first)
    expect(revised.tasks).toEqual([])
    expect(revised.goals.map((goal) => goal.name)).toEqual(['講座'])
  })
})

describe('openWrittenNotes', () => {
  function leaf(path: string | null = null) {
    const parent = { children: [] as unknown[] }
    const self = {
      parent,
      view: { file: path ? file(path) : null },
      openFile: jest.fn(async (opened: TFile) => {
        self.view.file = opened
      }),
    }
    parent.children.push(self)
    return self
  }

  function workspace(open: ReturnType<typeof leaf>[] = []) {
    const made: ReturnType<typeof leaf>[] = []
    const ws = {
      getLeavesOfType: jest.fn(() => [...open, ...made] as unknown as WorkspaceLeaf[]),
      getLeaf: jest.fn(() => {
        const created = leaf()
        made.push(created)
        return created as unknown as WorkspaceLeaf
      }),
      createLeafBySplit: jest.fn(() => {
        const created = leaf()
        made.push(created)
        return created as unknown as WorkspaceLeaf
      }),
      createLeafInParent: jest.fn((parent: { children: unknown[] }) => {
        const created = leaf()
        created.parent = parent
        parent.children.push(created)
        made.push(created)
        return created as unknown as WorkspaceLeaf
      }),
    }
    return { ws, made }
  }

  test('the note opens in a split beside the goal tree and AGENTS.md as a tab next to it, without taking the focus', async () => {
    const { ws, made } = workspace()
    const goalTree = leaf()
    await openWrittenNotes(ws as never, [file('Projects/講座.md'), file('AI/講座/AGENTS.md')], goalTree as never)

    // Beside the goal tree even when the person has moved to another pane meanwhile.
    expect(ws.createLeafBySplit).toHaveBeenCalledWith(goalTree, 'vertical')
    expect(ws.getLeaf).not.toHaveBeenCalled()
    expect(ws.createLeafInParent).toHaveBeenCalledWith(made[0].parent, 1)
    expect(made[0].openFile).toHaveBeenCalledWith(expect.objectContaining({ path: 'Projects/講座.md' }), { active: false })
    expect(made[1].openFile).toHaveBeenCalledWith(expect.objectContaining({ path: 'AI/講座/AGENTS.md' }), { active: false })
  })

  test('with no goal tree open, it splits the current leaf', async () => {
    const { ws } = workspace()
    await openWrittenNotes(ws as never, [file('Goals/講座を出す.md')], null)
    expect(ws.getLeaf).toHaveBeenCalledWith('split', 'vertical')
  })

  test('a note already open elsewhere is not where the others go: they open beside the goal tree', async () => {
    const elsewhere = leaf('Projects/講座.md')
    const { ws, made } = workspace([elsewhere])
    const goalTree = leaf()
    await openWrittenNotes(ws as never, [file('Projects/講座.md'), file('AI/講座/AGENTS.md')], goalTree as never)

    expect(ws.createLeafBySplit).toHaveBeenCalledWith(goalTree, 'vertical')
    expect(ws.createLeafInParent).not.toHaveBeenCalled()
    expect(made[0].openFile).toHaveBeenCalledWith(expect.objectContaining({ path: 'AI/講座/AGENTS.md' }), { active: false })
  })

  test("a later session's notes join the split an earlier one opened, as tabs, not a third column", async () => {
    const first = workspace()
    const goalTree = leaf()
    await openWrittenNotes(first.ws as never, [file('AI/講座/AGENTS.md')], goalTree as never)
    const opened = first.made[0]

    const later = workspace([opened])
    await openWrittenNotes(later.ws as never, [file('Goals/講座を出す.md')], goalTree as never)
    expect(later.ws.createLeafBySplit).not.toHaveBeenCalled()
    expect(later.ws.createLeafInParent).toHaveBeenCalledWith(opened.parent, 1)
  })

  test('a note already open is left where it is (a revised proposal opens nothing new)', async () => {
    const { ws } = workspace([leaf('Goals/講座を出す.md')])
    await openWrittenNotes(ws as never, [file('Goals/講座を出す.md')], null)

    expect(ws.getLeaf).not.toHaveBeenCalled()
    expect(ws.createLeafBySplit).not.toHaveBeenCalled()
    expect(ws.createLeafInParent).not.toHaveBeenCalled()
  })
})
