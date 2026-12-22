import { Notice } from 'obsidian'
import type { AiRunMode } from '@/features/ai-task/types'
import { flush } from './aiRunTurnsHarness'
import { Obsidian, TASKS } from './renamedNoteHarness'

const RENAMED = `${TASKS}/Renamed.md`
const AGAIN = `${TASKS}/Renamed again.md`
const REFUSED = 'An AI run is already in progress for this task.'
const notices = () => (Notice as unknown as jest.Mock).mock.calls.map((call) => String(call[0]))

describe('a task note is renamed while its AI runs (LEV-572)', () => {
  let obsidian: Obsidian

  const open = (mode?: AiRunMode) => {
    obsidian = new Obsidian(mode)
    return obsidian
  }

  beforeEach(() => {
    ;(Notice as unknown as jest.Mock).mockClear()
  })

  afterEach(() => {
    obsidian.closeViews()
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  describe.each(['headless', 'terminal'] as const)('an AI task of its own, %s', (mode) => {
    let note: string

    beforeEach(async () => {
      open(mode)
      note = obsidian.aiTask('Report', 'tc-report')
      await obsidian.openView()
      await obsidian.play(note)
      obsidian.wait(10)
    })

    test('the timer goes on, and ■ stops both and logs the whole time under the new name', async () => {
      const { since } = obsidian.rows()[0]
      await obsidian.vault.rename(note, RENAMED)

      expect(obsidian.rows()).toEqual([{ path: RENAMED, state: 'running', since }])
      expect(obsidian.ais()).toEqual([['Renamed', 'running']])
      expect(obsidian.children[0].killed).toEqual([])

      obsidian.wait(5)
      await obsidian.stop(RENAMED)
      await obsidian.views[0].reloadTasksAndRestore()

      expect(obsidian.children[0].killed).toEqual(['SIGTERM'])
      expect(obsidian.states()).toEqual({ Renamed: 'done' })
      expect(obsidian.timers()).toEqual([])
      expect(obsidian.log()).toEqual([{ taskPath: RENAMED, taskTitle: 'Renamed', durationSec: 900 }])
    })

    test('renamed twice, and back to its first name', async () => {
      await obsidian.vault.rename(note, RENAMED)
      await obsidian.vault.rename(RENAMED, AGAIN)
      expect(obsidian.states()).toEqual({ 'Renamed again': 'running' })

      await obsidian.vault.rename(AGAIN, note)
      expect(obsidian.states()).toEqual({ Report: 'running' })
      expect(obsidian.children[0].killed).toEqual([])

      await obsidian.stop(note)
      expect(obsidian.children[0].killed).toEqual(['SIGTERM'])
    })

    test('once its AI has ended, the timer still goes on until ■', async () => {
      obsidian.children[0].exit(0)
      await flush()
      expect(obsidian.states()).toEqual({ Report: 'running' })

      await obsidian.vault.rename(note, RENAMED)

      expect(obsidian.states()).toEqual({ Renamed: 'running' })
    })

    test('a second row of it, played after the rename, only times: the AI is the one at work', async () => {
      await obsidian.vault.rename(note, RENAMED)
      ;(Notice as unknown as jest.Mock).mockClear()
      const second = await obsidian.duplicate(RENAMED)
      await obsidian.views[0].startInstance(second)
      await flush()

      expect(obsidian.rows().map(({ state }) => state)).toEqual(['running', 'running'])
      expect(obsidian.children).toHaveLength(1)
      expect(notices()).not.toContain(REFUSED)
    })

    test('a copy of it is still refused, and leaves the timer and the AI alone', async () => {
      const copy = obsidian.aiTask('Report copy', 'tc-report')
      await obsidian.vault.rename(note, RENAMED)
      await obsidian.play(copy)

      expect(obsidian.states()).toEqual({ Renamed: 'running', 'Report copy': 'idle' })
      expect(obsidian.children).toHaveLength(1)
      expect(notices()).toContain(REFUSED)
      expect(obsidian.children[0].killed).toEqual([])
    })
  })

  describe('a chat', () => {
    let note: string

    beforeEach(async () => {
      open('chat')
      note = obsidian.aiTask('Report', 'tc-report')
      await obsidian.openView()
      await obsidian.play(note)
      obsidian.wait(10)
    })

    test('goes on under the new name after its answer, until ■ ends it and logs the whole time', async () => {
      const { since } = obsidian.rows()[0]
      obsidian.agents[0].say('Done')
      obsidian.agents[0].finish()
      await flush()
      await obsidian.vault.rename(note, RENAMED)

      expect(obsidian.rows()).toEqual([{ path: RENAMED, state: 'running', since }])
      expect(obsidian.ais()).toEqual([['Renamed', 'running']])

      obsidian.wait(5)
      await obsidian.stop(RENAMED)
      await obsidian.views[0].reloadTasksAndRestore()

      expect(obsidian.agents.map(({ stopped }) => stopped)).toEqual([true])
      expect(obsidian.states()).toEqual({ Renamed: 'done' })
      expect(obsidian.timers()).toEqual([])
      expect(obsidian.log()).toEqual([{ taskPath: RENAMED, taskTitle: 'Renamed', durationSec: 900 }])
    })

    test('whose agent ends by itself keeps its timer: it can be gone on with', async () => {
      obsidian.agents[0].die()
      await flush()
      expect(obsidian.states()).toEqual({ Report: 'running' })
      expect(obsidian.ais()).toEqual([['Report', 'running']])
    })

    test('is cut off when Obsidian closes: its task waits again, its conversation and its log are kept', async () => {
      obsidian.agents[0].say('Half')
      const [run] = obsidian.manager.getRuns()
      const { sessionId } = obsidian.manager.getConversation(run.id)!
      await obsidian.reload()
      await flush()

      expect(obsidian.states()).toEqual({ Report: 'idle' })
      expect(obsidian.timers()).toEqual([])
      expect(obsidian.manager.getRuns()).toMatchObject([{ status: 'interrupted', sessionId, mode: 'chat' }])
      expect(obsidian.manager.getConversation(run.id)?.items).toMatchObject([{ kind: 'user' }, { kind: 'reply', text: 'Half' }])
      expect(Object.values(obsidian.aiLogs())).toEqual([expect.stringContaining('Half')])
    })
  })

  test('a follow-up at work goes on as well', async () => {
    open()
    const note = obsidian.aiTask('Report', 'tc-report')
    await obsidian.openView()
    await obsidian.play(note)
    obsidian.children[0].say({})
    obsidian.children[0].exit(0)
    await flush()
    const [run] = obsidian.manager.getRuns()

    const following = obsidian.manager.followUp(run.id, 'go on')
    await obsidian.vault.rename(note, RENAMED)
    await following
    await obsidian.vault.rename(RENAMED, AGAIN)
    expect(obsidian.states()).toEqual({ 'Renamed again': 'running' })

    await obsidian.stop(AGAIN)
    expect(obsidian.children[1].killed).toEqual(['SIGTERM'])
    obsidian.children[1].exit(null, 'SIGTERM')
    await flush()
    // Nothing of the follow-up holds the note any more.
    await obsidian.manager.followUp(run.id, 'once more')
    expect(obsidian.children).toHaveLength(3)
  })

  describe('while ▶ is still starting the AI', () => {
    let note: string
    let letGo: () => void

    /** The start waits where the timer already runs and the AI does not yet. */
    const holdStart = () => {
      const view = obsidian.views[0]
      const { startInstance } = view.taskExecutionService
      const gate = new Promise<void>((resolve) => {
        letGo = resolve
      })
      jest.spyOn(view.taskExecutionService, 'startInstance').mockImplementation(async (inst) => {
        const started = await startInstance.call(view.taskExecutionService, inst)
        await gate
        return started
      })
    }

    beforeEach(async () => {
      open()
      note = obsidian.aiTask('Report', 'tc-report')
      await obsidian.openView()
    })

    test('it starts for the note as it is named by then', async () => {
      holdStart()
      const playing = obsidian.play(note)
      await flush()
      await obsidian.vault.rename(note, RENAMED)
      expect(obsidian.states()).toEqual({ Renamed: 'running' })

      letGo()
      await playing

      expect(obsidian.states()).toEqual({ Renamed: 'running' })
      expect(obsidian.ais()).toEqual([['Renamed', 'running']])
    })

    test('■ stops the start, and the note can be started again', async () => {
      holdStart()
      const playing = obsidian.play(note)
      await flush()
      await obsidian.vault.rename(note, RENAMED)
      await obsidian.stop(RENAMED)
      letGo()
      await playing

      expect(obsidian.children.filter((child) => child.killed.length === 0)).toEqual([])
      await expect(
        obsidian.manager.startRun(obsidian.vault.note(RENAMED, obsidian.vault.frontmatter(RENAMED)), { mode: 'headless' }),
      ).resolves.toMatchObject({ taskPath: RENAMED })
    })
  })
})
