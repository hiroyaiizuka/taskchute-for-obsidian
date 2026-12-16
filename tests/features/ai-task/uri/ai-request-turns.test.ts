/** obsidian://taskchute requests around a follow-up, answered from a real AiTaskManager (LEV-562). */

import { AiRequestHandler, type AiRequestRunningTimer } from '@/features/ai-task/uri/AiRequestHandler'
import type { AiRunRecord } from '@/features/ai-task/types'
import { Device, TASK_ID, type Window } from '../aiRunTurnsHarness'

const ORIGINAL = 'TaskChute/Task/Report.md'
const START = new Date(2026, 11, 16, 9, 0, 0).getTime()

describe('a request around a follow-up', () => {
  let device: Device
  let window: Window
  let timers: AiRequestRunningTimer[]
  const startAiTask = jest.fn(async () => 'started' as const)

  beforeEach(() => {
    device = new Device(START)
    device.frontmatter.set(ORIGINAL, { ai_task: true, taskId: TASK_ID })
    window = device.openWindow()
    timers = []
    startAiTask.mockClear()
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  const note = (path: string) => {
    const frontmatter = device.frontmatter.get(path)
    if (!frontmatter) return null
    return {
      taskId: (frontmatter.taskId as string | undefined) ?? null,
      path,
      name: path,
      isAiTask: true,
    }
  }

  function ask(params: Record<string, string>) {
    const handler = new AiRequestHandler({
      unavailableReason: () => null,
      getManager: () => window.manager,
      findTask: (taskId) =>
        [...device.frontmatter.keys()].map(note).find((task) => task?.taskId === taskId) ?? null,
      taskAtPath: note,
      isRunOfTask: (run, path) => run.taskPath === path,
      loadRunningTimers: async () => timers,
      startAiTask,
      reconcileInterruptedRuns: async () => undefined,
      stopTaskTimers: async () => 'done',
      closeRunTabs: (ids) => ids.forEach((id) => window.manager.releaseRun(id)),
    })
    return handler.handle({ requestId: 'req-1', ...params })
  }

  async function twoTurns(): Promise<{ record: AiRunRecord; first: string; second: string }> {
    const record = await window.firstTurn()
    await window.followUp(record, 'two')
    const [first, second] = window.children.map((child) => child.runId ?? '')
    return { record, first, second }
  }

  test('ai-status names the turn the conversation is at', async () => {
    const record = await window.firstTurn()
    const first = window.last.runId
    await expect(ask({ op: 'ai-status' })).resolves.toMatchObject({
      runs: [{ runId: first, startedAt: new Date(START).toISOString(), taskId: TASK_ID, status: 'succeeded' }],
    })

    await window.followUp(record, 'two')
    const answer = await ask({ op: 'ai-status' })

    expect(window.last.runId).not.toBe(first)
    expect(answer?.runs).toHaveLength(1)
    expect(answer?.runs).toMatchObject([
      { runId: window.last.runId, startedAt: new Date(START + 120_000).toISOString(), taskId: TASK_ID, status: 'running' },
    ])
  })

  test('stop-ai with an earlier turn’s id leaves the follow-up running', async () => {
    const { record, first } = await twoTurns()

    const answer = await ask({ op: 'stop-ai', runId: first })

    expect(record.status).toBe('running')
    expect(answer).toMatchObject({ ok: true, reason: 'not_running', runs: [] })
  })

  test('stop-ai with the current turn’s id stops it', async () => {
    const { record, second } = await twoTurns()

    const answer = await ask({ op: 'stop-ai', runId: second })

    expect(record.status).toBe('stopping')
    expect(answer).toMatchObject({ ok: true, runs: [{ runId: second, status: 'stopping' }] })
  })

  test('stop-ai with the id before, while the follow-up is on its way, does not stop it', async () => {
    const record = await window.firstTurn()
    const first = window.last.runId ?? ''
    const starting = window.manager.followUp(record.id, 'two')

    await expect(ask({ op: 'stop-ai', runId: first })).resolves.toMatchObject({ ok: true, reason: 'not_running' })
    await starting
    expect(record.status).toBe('running')
  })

  test('stop-ai by taskId stops a follow-up that is on its way', async () => {
    const record = await window.firstTurn()
    const starting = window.manager.followUp(record.id, 'two')

    await ask({ op: 'stop-ai', taskId: TASK_ID })
    await starting

    expect(record.status).toBe('stopping')
  })

  test('an id no turn had is not found', async () => {
    await twoTurns()

    await expect(ask({ op: 'stop-ai', runId: 'ai-run-1-1-00000000' })).resolves.toMatchObject({
      ok: false,
      reason: 'run_not_found',
    })
  })

  test('close-ai-tabs with an earlier turn’s id does not close a running follow-up', async () => {
    const { record, first, second } = await twoTurns()

    await expect(ask({ op: 'close-ai-tabs', runId: first })).resolves.toMatchObject({
      ok: false,
      reason: 'run_active',
      runs: [{ runId: second }],
    })
    expect(window.manager.getRun(record.id)?.status).toBe('running')
  })

  test.each([
    ['in the same window', false],
    ['after a reload', true],
  ])('close-ai-tabs with an earlier turn’s id closes the finished conversation (%s)', async (_name, reload) => {
    const { first } = await twoTurns()
    await window.finish()
    const second = window.last.runId
    if (reload) window = window.reload()

    const answer = await ask({ op: 'close-ai-tabs', runId: first })

    expect(answer).toMatchObject({ ok: true, runs: [{ runId: second, tabOpen: false }] })
    expect(window.manager.getRuns()).toEqual([])
  })

  test.each([
    ['in the same window', false],
    ['after a reload', true],
  ])('the ids of the last 50 turns before this one are known, older ones are not (%s)', async (_name, reload) => {
    const record = await window.firstTurn()
    for (let turn = 2; turn <= 52; turn += 1) await window.nextTurn(record, `turn ${turn}`)
    const { children } = window
    if (reload) window = window.reload()
    const stop = (turn: number) => ask({ op: 'stop-ai', runId: children[turn - 1].runId ?? '' })

    await expect(stop(1)).resolves.toMatchObject({ ok: false, reason: 'run_not_found' })
    await expect(stop(2)).resolves.toMatchObject({ ok: true, reason: 'not_running', runs: [] })
    await expect(stop(52)).resolves.toMatchObject({ ok: true, reason: 'not_running', runs: [{}] })
  })

  test('start-ai while a follow-up runs names that turn and starts nothing', async () => {
    const { second } = await twoTurns()

    await expect(ask({ op: 'start-ai', taskId: TASK_ID })).resolves.toMatchObject({
      ok: true,
      reason: 'already_running',
      runs: [{ runId: second }],
    })
    expect(startAiTask).not.toHaveBeenCalled()
  })

  test('a terminal beside the conversation still names it as its parent', async () => {
    const record = await window.firstTurn()
    window.manager.startShellSession({ parentRunId: record.id })
    const shell = window.last
    await window.manager.followUp(record.id, 'two')
    const current = window.last.runId

    const answer = await ask({ op: 'ai-status' })

    expect(shell).not.toBe(window.last)
    expect(answer?.runs?.map((run) => [run.kind, run.parentRunId])).toEqual([
      ['task', null],
      ['session', current],
    ])
    expect(answer?.runs?.[0].runId).toBe(current)
  })
})
