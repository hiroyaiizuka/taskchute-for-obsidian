import { AiRunPaneController } from '@/features/ai-task/ui/AiRunPaneController'
import type { AiStreamEvent } from '@/features/ai-task/types'
import { Device, STATE_KEY, TASK_ID, type Child, type Window } from './aiRunTurnsHarness'

/** One line each, so that how many events there are is how many lines. */
function sayLines(child: Child, name: string, count: number): void {
  for (let index = 1; index <= count; index += 1) {
    child.line({ type: 'assistant', message: { content: [{ type: 'text', text: `<${name} ${index}>` }] } })
  }
}

/**
 * The claude CLI reports the cost of the whole conversation with every
 * follow-up, which under an answer reads as the price of that answer. The
 * pane shows it for the first turn alone; the turn's own is in its log note.
 */
describe('the cost and the count of turns in the pane (LEV-562)', () => {
  let device: Device
  let window: Window
  const mounted: AiRunPaneController[] = []

  beforeEach(() => {
    device = new Device()
    window = device.openWindow()
  })

  afterEach(() => {
    for (const controller of mounted.splice(0)) controller.unmount()
    document.body.replaceChildren()
    jest.restoreAllMocks()
  })

  function openPane(of: Window): HTMLElement {
    const container = document.body.createDiv()
    const controller = new AiRunPaneController({
      tv: (_key, fallback, vars) =>
        Object.entries(vars ?? {}).reduce((text, [name, value]) => text.replace(`{${name}}`, String(value)), fallback),
      manager: of.manager,
      createTerminalAdapter: () => {
        throw new Error('no terminal here')
      },
      registerManagedDisposer: () => undefined,
    })
    controller.mount(container)
    mounted.push(controller)
    return container
  }
  const results = (pane: HTMLElement) =>
    Array.from(pane.querySelectorAll('.ai-run-pane__event--result'), (row) => row.textContent)
  const shown = (of: Window) => results(openPane(of))
  const nextFrame = () => new Promise((resolve) => setTimeout(resolve, 50))

  const FIRST = 'success (cost $7.25, 1 turns)'

  test('shown for the first turn, not for a follow-up: as it arrives, drawn anew, and after reloads', async () => {
    const live = openPane(window)
    const record = await window.firstTurn({ text: 'one', cost: 7.25, turns: 1 })
    await nextFrame()
    expect(results(live)).toEqual([FIRST])
    await window.nextTurn(record, 'two', { text: 'two', cost: 9, turns: 1 })
    await nextFrame()

    expect(results(live)).toEqual([FIRST, ''])
    expect(shown(window)).toEqual([FIRST, ''])
    const second = window.reload()
    expect(shown(second)).toEqual([FIRST, ''])
    await second.nextTurn(record, 'three', { text: 'three', cost: 9.5, turns: 1 })
    expect(shown(second)).toEqual([FIRST, '', ''])
    expect(shown(second.reload())).toEqual([FIRST, '', ''])
  })

  test('a follow-up that failed says so, and why', async () => {
    const record = await window.firstTurn({ cost: 7.25, turns: 1 })
    await window.followUp(record, 'two')
    await window.finish({ text: 'out of credits', cost: 9, turns: 1, isError: true, subtype: 'error_during_execution' }, 1)

    const pane = openPane(window)
    expect(results(pane)).toEqual([FIRST, 'error_during_execution\nout of credits'])
    expect(pane.querySelectorAll('.ai-run-pane__event--result')[1].classList).toContain('is-error')
  })

  // Whether the real CLI reports these with is_error false is not known.
  test.each(['error_max_turns', 'error_max_budget_usd', 'error_during_execution'])(
    'a follow-up cut short without an error still says so (%s)',
    async (subtype) => {
      const record = await window.firstTurn({ cost: 7.25, turns: 1 })
      await window.nextTurn(record, 'two', { text: 'so far', cost: 9, turns: 5, subtype })
      await window.nextTurn(record, 'three', { cost: 9.5, turns: 1 })

      expect(shown(window)).toEqual([FIRST, subtype, ''])
      expect(shown(window.reload())).toEqual([FIRST, subtype, ''])
    },
  )

  test('a first turn cut short keeps its figures', async () => {
    await window.firstTurn({ cost: 2, turns: 5, subtype: 'error_max_turns' })

    expect(shown(window)).toEqual(['error_max_turns (cost $2, 5 turns)'])
    expect(shown(window.reload())).toEqual(['error_max_turns (cost $2, 5 turns)'])
  })

  test('codex, which reports no figures, has no row in any turn', async () => {
    device.frontmatter.set('TaskChute/Task/Report.md', { ai_task: true, ai_task_host: 'codex', taskId: TASK_ID })
    const answer = async () => {
      window.last.line({ type: 'thread.started', thread_id: 'sess-1' })
      window.last.line({ type: 'turn.completed' })
      window.last.exit(0)
      await nextFrame()
    }
    const record = await window.start()
    expect(record.host).toBe('codex')
    await answer()
    await window.followUp(record, 'two')
    await answer()

    expect(shown(window)).toEqual(['', ''])
    expect(shown(window.reload())).toEqual(['', ''])
  })

  test('a CLI that reports no cost keeps its count in every turn', async () => {
    device.frontmatter.set('TaskChute/Task/Report.md', { ai_task: true, ai_task_host: 'antigravity', taskId: TASK_ID })
    const answer = async () => {
      window.last.line({ event: 'init', conversation_id: 'sess-1' })
      window.last.line({ event: 'result', result: { status: 'SUCCESS', num_turns: 3 } })
      window.last.exit(0)
      await nextFrame()
    }
    const record = await window.start()
    expect(record.host).toBe('antigravity')
    await answer()
    await window.followUp(record, 'two')
    await answer()

    expect(shown(window)).toEqual(['success (3 turns)', 'success (3 turns)'])
    expect(shown(window.reload())).toEqual(['success (3 turns)', 'success (3 turns)'])
  })

  // A result that fell into the gap has no row.
  test.each([
    ['the gap inside the first turn', 500, 10, [FIRST, ''], [FIRST, '']],
    ['the gap over the start of the follow-up', 100, 360, [FIRST, ''], ['']],
    ['the gap inside the follow-up', 10, 900, [FIRST, ''], [FIRST, '']],
    ['both longer than a window keeps', 2_500, 2_500, [''], ['']],
  ])('a long conversation does not take one turn for the other (%s)', async (_name, one, two, rows, reloaded) => {
    const record = await window.start()
    sayLines(window.last, 'one', one)
    await window.finish({ cost: 7.25, turns: 1 })
    await window.followUp(record, 'two')
    sayLines(window.last, 'two', two)
    await window.finish({ cost: 9, turns: 1 })

    expect(shown(window)).toEqual(rows)
    const next = window.reload()
    expect(shown(next)).toEqual(reloaded)
    expect(shown(next.reload())).toEqual(reloaded)
  })

  // Until 3.1.7 every result kept its figures, and no turns were saved.
  describe('a conversation saved by an earlier release', () => {
    const result = (cost: number, subtype = 'success'): AiStreamEvent => ({ kind: 'result', subtype, isError: false, totalCostUsd: cost, numTurns: 1 })
    const user = (text: string): AiStreamEvent => ({ kind: 'user-text', text })
    const gap: AiStreamEvent = { kind: 'elision', omittedCount: 100 }
    const answer: AiStreamEvent = { kind: 'assistant-text', text: 'an answer' }

    async function savedByEarlierRelease(events: AiStreamEvent[], resumed = true, host = 'claude') {
      const record = await window.firstTurn({ cost: 7.25, turns: 1 })
      window.manager.prepareForRendererReload()
      const run = (device.stored.get(STATE_KEY) as { runs: Record<string, unknown>[] }).runs[0]
      const saved = run.record as Record<string, unknown>
      delete run.unloggedEvents
      delete saved.turns
      saved.logNotePath = device.notes.all()[0].path
      saved.events = events
      saved.host = host
      if (resumed) saved.resumedAt = device.clock.time
      return record
    }

    test.each<[string, AiStreamEvent[], string[]]>([
      ['no gap', [answer, result(7.25), user('two'), answer, result(9)], [FIRST, '']],
      // Not to be told from the result of a follow-up whose start is in the gap.
      ['a gap inside the first turn', [answer, gap, answer, result(7.25), user('two'), result(9)], ['', '']],
      ['a gap over the start of the follow-up', [answer, result(7.25), gap, answer, result(9)], [FIRST, '']],
    ])('shows no follow-up as the first turn, however often it is restored (%s)', async (_name, events, rows) => {
      const record = await savedByEarlierRelease(events)
      let next = device.openWindow()
      expect(shown(next)).toEqual(rows)
      next = next.reload()
      expect(shown(next)).toEqual(rows)
      await next.nextTurn(record, 'three', { cost: 9.5, turns: 1 })
      expect(shown(next)).toEqual([...rows, ''])
      next = next.reload().reload()
      expect(shown(next)).toEqual([...rows, ''])
    })

    test('still says that a follow-up was cut short', async () => {
      await savedByEarlierRelease([answer, result(7.25), user('two'), result(9, 'error_max_turns')])

      expect(shown(device.openWindow())).toEqual([FIRST, 'error_max_turns'])
    })

    test('keeps the counts of a CLI that reports no cost', async () => {
      const counted = (numTurns: number): AiStreamEvent => ({ kind: 'result', subtype: 'success', isError: false, numTurns })
      await savedByEarlierRelease([answer, counted(2), user('two'), answer, counted(3)], true, 'antigravity')
      const next = device.openWindow()

      expect(next.manager.getRuns().map((run) => run.host)).toEqual(['antigravity'])
      expect(shown(next)).toEqual(['success (2 turns)', 'success (3 turns)'])
      expect(shown(next.reload())).toEqual(['success (2 turns)', 'success (3 turns)'])
    })

    test('loses nothing when it had no follow-up, also with a gap', async () => {
      const record = await savedByEarlierRelease([answer, gap, answer, result(7.25)], false)
      let next = device.openWindow()
      expect(shown(next)).toEqual([FIRST])
      await next.nextTurn(record, 'two', { cost: 9, turns: 1 })
      next = next.reload().reload()
      expect(shown(next)).toEqual([FIRST, ''])
    })
  })
})
