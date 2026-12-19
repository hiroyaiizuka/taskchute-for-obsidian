import { Notice } from 'obsidian'
import { AiRunAlreadyActiveError } from '@/features/ai-task/services/AiTaskManager'
import { flush, LOGS } from './aiRunTurnsHarness'
import { Obsidian, TASKS } from './renamedNoteHarness'

const NOTE = `${TASKS}/Report.md`
const RENAMED = `${TASKS}/Renamed.md`
const REFUSED = 'An AI run is already in progress for this task.'

/** What comes to a note, or goes from it, between the start of its AI and what is asked of it later. */
describe('a note renamed while its AI runs, and what else changes by then (LEV-572)', () => {
  let obsidian: Obsidian

  beforeEach(() => {
    jest.mocked(Notice).mockClear()
    obsidian = new Obsidian()
  })

  afterEach(() => {
    obsidian.closeViews()
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  const notices = () => jest.mocked(Notice).mock.calls.map(([message]) => message)
  const textOf = (path: string) => obsidian.vault.files.get(path)?.text
  const giveId = (path: string, taskId: string) =>
    obsidian.vault.note(path, { ...obsidian.vault.frontmatter(path), taskId })

  describe.each(['the id, then the name', 'the name, then the id'])('it had no taskId at the start: %s', (order) => {
    const COPY = `${TASKS}/Copy.md`

    const begin = async (copyDate?: string) => {
      obsidian.aiTask('Copy', 'tc-late', copyDate ? { target_date: copyDate } : {})
      obsidian.aiTask('Report', undefined)
      await obsidian.openView()
      await obsidian.play(NOTE)
      if (order === 'the id, then the name') giveId(NOTE, 'tc-late')
      await obsidian.vault.rename(NOTE, RENAMED)
      if (order === 'the name, then the id') giveId(RENAMED, 'tc-late')
      await obsidian.views[0].reloadTasksAndRestore()
      jest.mocked(Notice).mockClear()
    }

    test('▶ on a copy is refused, says so and leaves the copy as it was', async () => {
      await begin()
      const before = textOf(COPY)
      await obsidian.play(COPY)

      expect(obsidian.states()).toEqual({ Copy: 'idle', Renamed: 'running' })
      expect(obsidian.children).toHaveLength(1)
      expect(obsidian.children[0].killed).toEqual([])
      expect(notices()).toEqual([REFUSED])
      expect(textOf(COPY)).toBe(before)
    })

    test('a copy of another day is not moved to this one when its start is refused', async () => {
      await begin('2026-12-14')
      const before = textOf(COPY)
      obsidian.closeViews()
      const view = await obsidian.openView(new Date(2026, 11, 20))

      await expect(view.startAiTaskForRequest('tc-late')).resolves.toBe('already-running')
      expect(textOf(COPY)).toBe(before)
      expect(obsidian.children).toHaveLength(1)
    })

    test('a new note with the old name starts its own AI, and ■ stops only the one asked for', async () => {
      await begin()
      obsidian.aiTask('Report', 'tc-new')
      await obsidian.views[0].reloadTasksAndRestore()
      await obsidian.play(NOTE)
      expect(obsidian.states()).toEqual({ Copy: 'idle', Renamed: 'running', Report: 'running' })
      expect(notices()).not.toContain(REFUSED)

      await obsidian.stop(RENAMED)
      expect(obsidian.children.map((child) => child.killed)).toEqual([['SIGTERM'], []])
      expect(obsidian.states()).toEqual({ Copy: 'idle', Renamed: 'done', Report: 'running' })
    })

    test('the copy starts once the AI is over', async () => {
      await begin()
      obsidian.children[0].say({})
      obsidian.children[0].exit(0)
      await flush()
      await obsidian.play(COPY)

      expect(obsidian.children).toHaveLength(2)
      expect(notices()).not.toContain(REFUSED)
    })

    test('once it has ended, its conversation does not go on beside the AI of the copy', async () => {
      obsidian.aiTask('Copy', 'tc-late')
      obsidian.aiTask('Report', undefined)
      await obsidian.openView()
      await obsidian.play(NOTE)
      obsidian.children[0].say({})
      obsidian.children[0].exit(0)
      await flush()
      const [run] = obsidian.manager.getRuns()
      if (order === 'the id, then the name') giveId(NOTE, 'tc-late')
      await obsidian.vault.rename(NOTE, RENAMED)
      if (order === 'the name, then the id') giveId(RENAMED, 'tc-late')
      await obsidian.play(COPY)
      expect(obsidian.children).toHaveLength(2)

      await expect(obsidian.manager.followUp(run.id, 'go on')).rejects.toThrow(AiRunAlreadyActiveError)
      expect(run).toMatchObject({ taskPath: NOTE, status: 'succeeded' })
      expect(obsidian.children).toHaveLength(2)
    })
  })

  describe('the conversation goes on', () => {
    const begin = async () => {
      obsidian.aiTask('Report', 'tc-report')
      await obsidian.openView()
      await obsidian.play(NOTE)
    }

    test('the log of the turn before is found past a gap, and not written twice', async () => {
      await begin()
      const [run] = obsidian.manager.getRuns()
      const { notes } = obsidian
      const taken = `${LOGS}/2026-12/20261216-090000-Report.md`
      notes.files.set(taken, '---\nrun_id: "another"\n---\n')
      await obsidian.vault.rename(NOTE, RENAMED)
      notes.afterCreate = () => new Promise(() => undefined)
      obsidian.children[0].say({ text: 'first answer' })
      obsidian.children[0].exit(0)
      await flush()
      const written = taken.replace('.md', '-2.md')
      expect([...notes.files.keys()]).toEqual([taken, written])
      notes.files.delete(taken)

      notes.afterCreate = async () => undefined
      await obsidian.reload()
      await obsidian.manager.followUp(run.id, 'go on')
      obsidian.children[0].say({ text: 'second answer' })
      obsidian.children[0].exit(0)
      await flush()

      expect(notes.all().map((note) => note.fields.task_path)).toEqual([RENAMED, RENAMED])
      expect(notes.countOf('first answer')).toEqual([1, 0])
      expect(notes.countOf('second answer')).toEqual([0, 1])
      expect(notes.all()[1].content).toContain(written.replace(/^.*\//, '').replace('.md', ''))
    })

    test.each([
      ['ended', false, 1.75],
      ['was stopped, though it exited 0', true, undefined],
    ])('the cost of a turn after one that %s', async (_name, stopped, cost) => {
      await begin()
      const [run] = obsidian.manager.getRuns()
      obsidian.children[0].say({ cost: 7.25 })
      await obsidian.vault.rename(NOTE, RENAMED)
      if (stopped) obsidian.manager.stopRun(run.id)
      obsidian.children[0].exit(0)
      await flush()
      await obsidian.manager.followUp(run.id, 'go on')
      await obsidian.vault.rename(RENAMED, NOTE)
      obsidian.children[1].say({ cost: 9 })
      obsidian.children[1].exit(0)
      await flush()

      expect(obsidian.notes.all().map((note) => note.fields.cost_usd)).toEqual([7.25, cost])
    })
  })

  describe('a new note with the old name, done after the renamed one', () => {
    const create = (kind: 'ai' | 'human', taskId: string) =>
      kind === 'ai' ? obsidian.aiTask('Report', taskId) : obsidian.humanTask('Report', taskId)

    const doNew = async (kind: 'ai' | 'human', taskId: string) => {
      create(kind, taskId)
      await obsidian.views[0].reloadTasksAndRestore()
      expect(obsidian.states()).toMatchObject({ Report: 'idle' })
      await obsidian.play(NOTE)
      obsidian.wait(2)
      await obsidian.stop(NOTE)
      await obsidian.views[0].reloadTasksAndRestore()
    }

    test.each([
      ['ai', 'while it was timed'],
      ['ai', 'once it was done'],
      ['human', 'while it was timed'],
      ['human', 'once it was done'],
    ] as const)('both are logged and stay done (%s, renamed %s)', async (kind, when) => {
      create(kind, 'tc-report')
      await obsidian.openView()
      await obsidian.play(NOTE)
      obsidian.wait(10)
      if (when === 'while it was timed') await obsidian.vault.rename(NOTE, RENAMED)
      await obsidian.stop(when === 'while it was timed' ? RENAMED : NOTE)
      if (when === 'once it was done') await obsidian.vault.rename(NOTE, RENAMED)
      await obsidian.views[0].reloadTasksAndRestore()
      await doNew(kind, 'tc-new')

      expect(obsidian.states()).toEqual({ Renamed: 'done', Report: 'done' })
      expect(obsidian.log()).toEqual([
        { taskPath: RENAMED, taskTitle: expect.any(String) as string, durationSec: 600 },
        { taskPath: NOTE, taskTitle: 'Report', durationSec: 120 },
      ])
    })

    test('each has a log of its own, however often the name is taken', async () => {
      await obsidian.openView()
      for (const taskId of ['tc-1', 'tc-2', 'tc-3']) {
        await doNew('human', taskId)
        await obsidian.vault.rename(NOTE, `${TASKS}/${taskId}.md`)
      }

      expect(obsidian.log().map((entry) => entry.durationSec)).toEqual([120, 120, 120])
      const done = obsidian.views[0].taskInstances.filter((inst) => inst.state === 'done')
      expect(new Set(done.map((inst) => inst.instanceId)).size).toBe(3)
    })
  })
})
