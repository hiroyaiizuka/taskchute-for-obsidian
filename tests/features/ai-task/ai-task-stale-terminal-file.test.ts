import { flush } from './aiRunTurnsHarness'
import { CrashDisk } from './crashDisk'
import { Obsidian, TASKS } from './renamedNoteHarness'

/** The file of live terminals could not be updated any more, localStorage could (LEV-595). */
describe('Obsidian opens again with an old file of live terminals', () => {
  let disk: CrashDisk
  let obsidian: Obsidian

  beforeEach(async () => {
    disk = new CrashDisk()
    obsidian = new Obsidian('terminal', disk)
  })

  afterEach(() => {
    obsidian.closeViews()
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  const reopen = async () => {
    disk.crash()
    await obsidian.reload({ crash: true })
    await flush()
  }

  test('an AI whose note was renamed is still found from its row', async () => {
    const note = obsidian.aiTask('Before', 'tc-1')
    await obsidian.openView()
    await obsidian.play(note)
    const startedAt = obsidian.timers()[0].startTime
    disk.terminalsFail = true
    await obsidian.vault.rename(note, `${TASKS}/After.md`)

    await reopen()

    expect(obsidian.ais()).toEqual([['After', 'starting']])
    expect(obsidian.states()).toEqual({ After: 'running' })
    expect(obsidian.timers()).toMatchObject([{ taskPath: `${TASKS}/After.md`, startTime: startedAt }])
  })

  test('a run that was stopped does not come back, and leaves the timer of the next one alone', async () => {
    const note = obsidian.aiTask('Report', 'tc-1')
    await obsidian.openView()
    const again = await obsidian.duplicate(note)
    const [view] = obsidian.views
    const first = view.taskInstances.find((row) => row.task.path === note && row !== again)!
    await view.startInstance(first)
    await flush()
    disk.terminalsFail = true
    await view.stopInstance(first)
    obsidian.children[0].exit(null, 'SIGTERM')
    await flush()
    const done = obsidian.log()
    obsidian.wait(1)
    await view.startInstance(again)
    await flush()
    const [timer] = obsidian.timers()
    expect(obsidian.children).toHaveLength(2)
    obsidian.wait(10)
    obsidian.forgetTerminal(obsidian.children[0])

    await reopen()

    expect(obsidian.timers()).toEqual([timer])
    expect(obsidian.ais()).toEqual([['Report', 'starting']])
    expect(obsidian.rows().map((row) => row.state).sort()).toEqual(['done', 'running'])
    expect(obsidian.log()).toEqual(done)
  })
})
