import { AiRunAlreadyActiveError, type AiTaskStartReservation } from '@/features/ai-task/services/AiTaskManager'
import type { AiLaunchChoice } from '@/features/ai-task/config/aiLaunchChoice'
import { Device, flush, TASK_ID, taskFile, type Window } from './aiRunTurnsHarness'

const ORIGINAL = 'TaskChute/Task/Report.md'
const OTHER = 'TaskChute/Task/Report copy.md'

describe('two notes with the same taskId (LEV-562)', () => {
  let device: Device
  let window: Window

  beforeEach(() => {
    device = new Device()
    window = device.openWindow()
    device.frontmatter.set(ORIGINAL, { ai_task: true, taskId: TASK_ID })
    device.frontmatter.set(OTHER, { ai_task: true, taskId: TASK_ID })
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  const start = (path: string) => window.manager.startRun(taskFile(path), { mode: 'headless' })
  const prepare = (path: string) => window.manager.prepareRun(taskFile(path), { mode: 'headless' })
  const reserve = ({ taskPath, taskId }: { taskPath: string; taskId?: string }) => {
    const reserveTaskStart: (path: string, taskId?: string) => AiTaskStartReservation =
      window.manager.reserveTaskStart.bind(window.manager)
    return reserveTaskStart(taskPath, taskId)
  }

  test('started at the same time, one gets through', async () => {
    const results = await Promise.allSettled([start(ORIGINAL), start(OTHER)])

    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'rejected'])
    expect(window.children).toHaveLength(1)
  })

  test('refused when the running note got its taskId after the start', async () => {
    device.frontmatter.set(ORIGINAL, { ai_task: true })
    await start(ORIGINAL)
    device.frontmatter.set(ORIGINAL, { ai_task: true, taskId: TASK_ID })

    await expect(start(OTHER)).rejects.toThrow(AiRunAlreadyActiveError)
  })

  test('prepared at the same time, one gets the reservation', async () => {
    const [first, second] = await Promise.all([prepare(ORIGINAL), prepare(OTHER)])
    reserve(first)

    expect(() => reserve(second)).toThrow(AiRunAlreadyActiveError)
  })

  test('refused while the other is reserved, and let in once it is given up', async () => {
    const reservation = reserve(await prepare(ORIGINAL))
    await expect(prepare(OTHER)).rejects.toThrow(AiRunAlreadyActiveError)
    await expect(start(OTHER)).rejects.toThrow(AiRunAlreadyActiveError)

    window.manager.releaseTaskStartReservation(reservation)

    await expect(start(OTHER)).resolves.toMatchObject({ taskPath: OTHER })
  })

  test('the holder of the reservation is let through', async () => {
    const prepared = await prepare(ORIGINAL)
    const reservation = reserve(prepared)

    await expect(window.manager.startPreparedRun(prepared, {}, reservation)).resolves.toMatchObject({
      status: 'running',
    })
  })

  test('refused while the other runs or is stopping, and let in once it has ended', async () => {
    const record = await start(ORIGINAL)
    await expect(prepare(OTHER)).rejects.toThrow(AiRunAlreadyActiveError)
    window.manager.stopRun(record.id)
    expect(record.status).toBe('stopping')
    await expect(prepare(OTHER)).rejects.toThrow(AiRunAlreadyActiveError)
    window.last.exit(null, 'SIGTERM')

    await expect(start(OTHER)).resolves.toMatchObject({ taskPath: OTHER })
  })

  test('let in while the ended one’s log note is still being written', async () => {
    await start(ORIGINAL)
    device.notes.beforeCreate = () => new Promise(() => undefined)
    window.last.say({})
    window.last.exit(0)
    await flush()

    await expect(start(OTHER)).resolves.toMatchObject({ taskPath: OTHER })
  })

  test('refused, starts and follow-ups alike, while the other follows up', async () => {
    const first = await window.firstTurn({}, ORIGINAL)
    const second = await window.firstTurn({ session: 'sess-2' }, OTHER)
    const starting = window.manager.followUp(first.id, 'go on')
    await expect(window.manager.followUp(second.id, 'go on too')).rejects.toThrow(AiRunAlreadyActiveError)
    await starting

    await expect(prepare(OTHER)).rejects.toThrow(AiRunAlreadyActiveError)
    await expect(window.manager.followUp(second.id, 'go on too')).rejects.toThrow(AiRunAlreadyActiveError)
    expect(window.children).toHaveLength(3)
    expect(second.events.some((event) => event.kind === 'user-text')).toBe(false)
  })

  test('a follow-up is refused while the other is only reserved', async () => {
    const first = await window.firstTurn({}, ORIGINAL)
    reserve(await prepare(OTHER))

    await expect(window.manager.followUp(first.id, 'go on')).rejects.toThrow(AiRunAlreadyActiveError)
  })

  test('refused after the note was renamed while its AI runs', async () => {
    await start(ORIGINAL)
    device.frontmatter.delete(ORIGINAL)
    device.frontmatter.set('TaskChute/Task/Renamed.md', { ai_task: true, taskId: TASK_ID })

    await expect(prepare('TaskChute/Task/Renamed.md')).rejects.toThrow(AiRunAlreadyActiveError)
  })

  test.each([
    ['one of them has no taskId', { ai_task: true, taskId: TASK_ID }, { ai_task: true }],
    ['neither has a taskId', { ai_task: true }, { ai_task: true }],
    ['their taskIds are null', { ai_task: true, taskId: null }, { ai_task: true, taskId: null }],
    ['their taskIds differ', { ai_task: true, taskId: 'a' }, { ai_task: true, taskId: 'b' }],
  ])('both run when %s', async (_name, first, second) => {
    device.frontmatter.set(ORIGINAL, first)
    device.frontmatter.set(OTHER, second)
    await start(ORIGINAL)

    await expect(start(OTHER)).resolves.toMatchObject({ taskPath: OTHER })
  })

  test('a terminal beside the run is no second run of the task', async () => {
    const record = await window.manager.startRun(taskFile(ORIGINAL), { mode: 'terminal' })
    window.manager.startShellSession({ parentRunId: record.id })
    window.children[0].exit(0)
    await flush()

    await expect(start(OTHER)).resolves.toMatchObject({ taskPath: OTHER })
  })

  describe('the note is renamed while its AI is at work', () => {
    const RENAMED = 'TaskChute/Task/Renamed.md'
    const rename = () => {
      device.frontmatter.delete(ORIGINAL)
      device.frontmatter.set(RENAMED, { ai_task: true, taskId: TASK_ID })
    }

    beforeEach(() => {
      device.frontmatter.delete(OTHER)
    })

    test('a stop under the new name stops the run', async () => {
      const record = await start(ORIGINAL)
      rename()

      expect(window.manager.requestStopForTask(RENAMED, { evenIfRenamed: true })).toBe(true)
      expect(record.status).toBe('stopping')
    })

    test('a stop under the new name reaches a start still on its way', async () => {
      const starting = start(ORIGINAL)
      rename()

      expect(window.manager.requestStopForTask(RENAMED, { evenIfRenamed: true })).toBe(true)
      expect((await starting).status).toBe('stopping')
    })

    test('a stop under the new name reaches a reserved start', async () => {
      const prepared = await prepare(ORIGINAL)
      const reservation = reserve(prepared)
      rename()

      expect(window.manager.requestStopForTask(RENAMED, { evenIfRenamed: true })).toBe(true)
      const record = await window.manager.startPreparedRun(prepared, {}, reservation)
      expect(record.status).toBe('stopping')
    })

    test('a stop under the new name reaches a follow-up still on its way', async () => {
      const record = await window.firstTurn({}, ORIGINAL)
      const following = window.manager.followUp(record.id, 'go on')
      rename()

      expect(window.manager.requestStopForTask(RENAMED, { evenIfRenamed: true })).toBe(true)
      await following
      expect(record.status).toBe('stopping')
    })

    test('a stop that does not ask for the renamed note leaves its AI alone', async () => {
      const record = await start(ORIGINAL)
      rename()

      expect(window.manager.requestStopForTask(RENAMED)).toBe(false)
      expect(record.status).toBe('running')
    })

    test('a stop that does not ask for the renamed note leaves its start on its way alone', async () => {
      const starting = start(ORIGINAL)
      rename()

      expect(window.manager.requestStopForTask(RENAMED)).toBe(false)
      expect((await starting).status).toBe('running')
    })

    test('a stop of the copy leaves the AI alone until the renamed note is read', async () => {
      device.frontmatter.set(OTHER, { ai_task: true, taskId: TASK_ID })
      const record = await start(ORIGINAL)
      rename()
      device.frontmatter.set(RENAMED, null)

      expect(window.manager.requestStopForTask(OTHER, { evenIfRenamed: true })).toBe(false)
      expect(record.status).toBe('running')
    })

    test('a note without a taskId does not stand in the way of the renamed one', async () => {
      const record = await start(ORIGINAL)
      rename()
      device.frontmatter.set(OTHER, { ai_task: true })

      expect(window.manager.requestStopForTask(RENAMED, { evenIfRenamed: true })).toBe(true)
      expect(record.status).toBe('stopping')
    })

    test('left alone when a third note has the taskId too', async () => {
      const record = await start(ORIGINAL)
      rename()
      device.frontmatter.set(OTHER, { ai_task: true, taskId: TASK_ID })

      expect(window.manager.requestStopForTask(RENAMED, { evenIfRenamed: true })).toBe(false)
      expect(window.manager.requestStopForTask(OTHER, { evenIfRenamed: true })).toBe(false)
      expect(record.status).toBe('running')
    })

    test('left alone when another task is stopped', async () => {
      const record = await start(ORIGINAL)
      rename()
      device.frontmatter.set(OTHER, { ai_task: true, taskId: 'tc-task-2' })

      expect(window.manager.requestStopForTask(OTHER, { evenIfRenamed: true })).toBe(false)
      expect(record.status).toBe('running')
    })
  })

  test('a stop of the copy leaves the AI of the original alone', async () => {
    const record = await start(ORIGINAL)

    expect(window.manager.requestStopForTask(OTHER, { evenIfRenamed: true })).toBe(false)
    expect(record.status).toBe('running')
  })

  test('a stop of the copy leaves the AI alone also when the original lost its taskId', async () => {
    const record = await start(ORIGINAL)
    device.frontmatter.set(ORIGINAL, { ai_task: true })

    expect(window.manager.requestStopForTask(OTHER, { evenIfRenamed: true })).toBe(false)
    expect(record.status).toBe('running')
  })

  test('a start prepared earlier, or with a picked AI, is refused as well', async () => {
    const prepared = await prepare(OTHER)
    await start(ORIGINAL)

    await expect(window.manager.startPreparedRun(prepared)).rejects.toMatchObject({ byAnotherNote: true })
    await expect(
      window.manager.preparePickedRun(taskFile(OTHER), { host: 'claude', mode: 'advance' } as AiLaunchChoice),
    ).rejects.toMatchObject({ byAnotherNote: true })
  })

  test('a refusal says whether another note is the cause', async () => {
    await start(ORIGINAL)

    await expect(prepare(OTHER)).rejects.toMatchObject({ byAnotherNote: true })
    await expect(prepare(ORIGINAL)).rejects.toMatchObject({ byAnotherNote: false })
  })
})
