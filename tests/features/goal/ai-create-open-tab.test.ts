import { TFile, type WorkspaceLeaf } from 'obsidian'
import type { AiProposal } from '@/features/goal/proposal/AiProposal'
import { keepNewProposalParts, openWrittenNotes } from '@/features/goal/proposal/openWrittenNotes'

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

describe('keepNewProposalParts', () => {
  test('keeps the first proposal whole', () => {
    const keep = keepNewProposalParts()
    const first = proposal({
      tasks: [{ name: '台本を書く', date: null, memo: null }],
      update: { content: '本文', instructions: '指示' },
    })
    expect(keep(first)).toEqual(first)
  })

  test('a revised proposal adds only tasks, goals and log lines not made yet, and still updates the note', () => {
    const keep = keepNewProposalParts()
    keep(
      proposal({
        tasks: [{ name: '台本を書く', date: null, memo: null }],
        goals: [{ name: 'Vault を用意する', due: null, purpose: '', successLine: '' }],
        log: [{ date: '2026-12-05', text: '始めた' }],
      }),
    )
    const revised = keep(
      proposal({
        tasks: [
          { name: ' 台本を書く ', date: '2026-12-06', memo: null },
          { name: 'リハーサルする', date: null, memo: null },
        ],
        goals: [{ name: 'vault を用意する', due: null, purpose: '', successLine: '' }],
        log: [{ date: '2026-12-05', text: '始めた' }],
        update: { content: '直した本文' },
      }),
    )
    expect(revised.tasks.map((task) => task.name)).toEqual(['リハーサルする'])
    expect(revised.goals).toEqual([])
    expect(revised.log).toEqual([])
    expect(revised.update).toEqual({ content: '直した本文' })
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
    await openWrittenNotes(ws as never, [file('Projects/講座.md'), file('AI/講座/AGENTS.md')])

    expect(ws.getLeaf).toHaveBeenCalledWith('split', 'vertical')
    expect(ws.getLeaf).toHaveBeenCalledTimes(1)
    expect(ws.createLeafInParent).toHaveBeenCalledWith(made[0].parent, 1)
    expect(made[0].openFile).toHaveBeenCalledWith(expect.objectContaining({ path: 'Projects/講座.md' }), { active: false })
    expect(made[1].openFile).toHaveBeenCalledWith(expect.objectContaining({ path: 'AI/講座/AGENTS.md' }), { active: false })
  })

  test('a note already open is left where it is (a revised proposal opens nothing new)', async () => {
    const { ws } = workspace([leaf('Goals/講座を出す.md')])
    await openWrittenNotes(ws as never, [file('Goals/講座を出す.md')])

    expect(ws.getLeaf).not.toHaveBeenCalled()
    expect(ws.createLeafInParent).not.toHaveBeenCalled()
  })
})
