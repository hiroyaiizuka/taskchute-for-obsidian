import type { TaskInstance } from '@/types'
import type { ConfirmModalOptions } from '@/ui/modals/ConfirmModal'
import { flush } from './aiRunTurnsHarness'
import { Obsidian, TASKS } from './renamedNoteHarness'

const HUMAN = `${TASKS}/Write.md`
const AI = `${TASKS}/Review.md`
const NOTE = 'Its note also goes to the trash.'
const TAKES_NOTE = 'Also delete the linked "Write" (its note goes to the trash)'
const THIS_DAY = (name: string) => `Also delete the linked "${name}" (this day only)`

/** What the person does in the dialog: sets the checkbox or leaves it, then confirms or not. */
let mockAnswer: { check?: boolean; confirm: boolean }
let mockDialogs: ConfirmModalOptions[]
jest.mock('@/ui/modals/ConfirmModal', () => ({
  ...jest.requireActual<object>('@/ui/modals/ConfirmModal'),
  showConfirmModal: (_app: unknown, options: ConfirmModalOptions) => {
    mockDialogs.push(options)
    if (mockAnswer.check !== undefined) options.checkbox?.onChange(mockAnswer.check)
    return Promise.resolve(mockAnswer.confirm)
  },
}))

interface ViewInternals {
  taskSelectionController: { select(inst: TaskInstance, row: HTMLElement): void; deleteSelectedTask(): Promise<void> }
}

describe('the delete dialog says what goes, and asks about the linked task', () => {
  let obsidian: Obsidian

  const openPair = async (routine: boolean, state: 'idle' | 'running' = 'idle') => {
    obsidian = new Obsidian()
    obsidian[routine ? 'humanRoutine' : 'humanTask']('Write', 'tc-write')
    obsidian.linkedRoutine('Review', 'tc-review', 'Write')
    await obsidian.openView()
    if (state === 'running') await obsidian.play(HUMAN)
    expect(obsidian.states()).toEqual({ Write: state, Review: state })
  }
  const remove = async (row: TaskInstance, answer: typeof mockAnswer = { confirm: true }) => {
    mockAnswer = answer
    const { taskSelectionController } = obsidian.views[0] as unknown as ViewInternals
    taskSelectionController.select(row, document.createElement('div'))
    await taskSelectionController.deleteSelectedTask()
    await flush()
    const { message, checkbox } = mockDialogs[mockDialogs.length - 1]
    return { lines: message.split('\n').slice(1), label: checkbox?.label, checked: checkbox?.checked }
  }
  const hasNote = (path: string) => obsidian.vault.files.has(path)

  beforeEach(() => {
    mockDialogs = []
  })
  afterEach(() => {
    obsidian.closeViews()
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  test('deleting the AI offers the human task unchecked, and leaves it', async () => {
    await openPair(false)

    expect(await remove(obsidian.row(AI))).toEqual({ lines: [], label: TAKES_NOTE, checked: false })

    expect(obsidian.states()).toEqual({ Write: 'idle' })
    expect(hasNote(HUMAN)).toBe(true)
  })

  test.each(['idle', 'running'] as const)('checked while both are %s, the human task and its note go too', async (state) => {
    await openPair(false, state)

    await remove(obsidian.row(AI), { check: true, confirm: true })

    expect(obsidian.states()).toEqual({})
    expect(obsidian.timers()).toEqual([])
    expect(hasNote(HUMAN)).toBe(false)
    expect(hasNote(AI)).toBe(true)
  })

  test('cancelled, nothing goes even when checked', async () => {
    await openPair(false)

    await remove(obsidian.row(AI), { check: true, confirm: false })

    expect(obsidian.states()).toEqual({ Write: 'idle', Review: 'idle' })
    expect(hasNote(HUMAN)).toBe(true)
  })

  test('a human routine is offered checked, and stays when unchecked', async () => {
    await openPair(true)

    expect(await remove(obsidian.row(AI), { check: false, confirm: true })).toEqual({
      lines: [], label: THIS_DAY('Write'), checked: true,
    })

    expect(obsidian.states()).toEqual({ Write: 'idle' })
  })

  test('deleting a human task says its note goes, and offers its AI checked', async () => {
    await openPair(false)

    expect(await remove(obsidian.row(HUMAN))).toEqual({ lines: [NOTE], label: THIS_DAY('Review'), checked: true })

    expect(obsidian.states()).toEqual({})
    expect(hasNote(HUMAN)).toBe(false)
    expect(hasNote(AI)).toBe(true)
  })

  test('an AI at work goes on when the human task is deleted without it', async () => {
    await openPair(false, 'running')

    await remove(obsidian.row(HUMAN), { check: false, confirm: true })

    expect(obsidian.states()).toEqual({ Review: 'running' })
    expect(obsidian.children[0].killed).toEqual([])
    expect(obsidian.timers().map((timer) => timer.taskPath)).toEqual([AI])

    await obsidian.stop(AI)
    expect(obsidian.states()).toEqual({ Review: 'done' })
  })

  test('a copy is deleted without its note, and nothing says the note goes', async () => {
    obsidian = new Obsidian()
    obsidian.humanTask('Write', 'tc-write')
    await obsidian.openView()
    const copy = await obsidian.duplicate(HUMAN)

    expect(await remove(copy)).toEqual({ lines: [], label: undefined, checked: undefined })

    expect(obsidian.states()).toEqual({ Write: 'idle' })
    expect(hasNote(HUMAN)).toBe(true)
  })

  test('the original is deleted while a copy is left: the note stays, and nothing says it goes', async () => {
    obsidian = new Obsidian()
    obsidian.humanTask('Write', 'tc-write')
    await obsidian.openView()
    const copy = await obsidian.duplicate(HUMAN)
    const original = obsidian.views[0].taskInstances.find((row) => row !== copy)
    if (!original) throw new Error('No original')

    expect((await remove(original)).lines).toEqual([])

    expect(hasNote(HUMAN)).toBe(true)
  })

  test('a row that never started does not offer the linked task at work', async () => {
    await openPair(false, 'running')
    const copy = await obsidian.duplicate(HUMAN)

    expect((await remove(copy)).label).toBeUndefined()

    expect(obsidian.rows().map(({ state }) => state)).toEqual(['running', 'running'])
  })

  test('with the trash off in Obsidian, the dialog says the notes are deleted for good', async () => {
    await openPair(false)
    Object.assign(obsidian.vault.app.vault, { getConfig: () => 'none' })

    const deletingAi = await remove(obsidian.row(AI), { confirm: false })
    const deletingHuman = await remove(obsidian.row(HUMAN), { confirm: false })

    expect(deletingAi.label).toBe('Also delete the linked "Write" (its note is deleted permanently)')
    expect(deletingHuman.lines).toEqual([expect.stringContaining('deleted permanently')])
  })
})
