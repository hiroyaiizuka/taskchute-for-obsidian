import type { AiRunRecord } from '@/features/ai-task/types'
import { setObsidianLanguage } from '@tests/utils/locale'
import { Device, flush, LOGS, STATE_KEY, TASK_ID, type Child, type Window } from './aiRunTurnsHarness'

const RUN_ID = /^ai-run-\d+-\d+-[0-9a-f]{8}$/
const START = new Date(2026, 11, 16, 9, 0, 0).getTime()
const never = () => new Promise<void>(() => undefined)

/** One line each, so that how many events there are is how many lines. */
function sayLines(child: Child, name: string, count: number): void {
  for (let index = 1; index <= count; index += 1) {
    child.line({ type: 'assistant', message: { content: [{ type: 'text', text: `<${name} ${index}>` }] } })
  }
}

interface StoredRun {
  record: Record<string, unknown> & { events: Record<string, unknown>[]; turns?: unknown }
  unloggedEvents?: number
}

describe('a conversation: one run id and one log note per turn (LEV-562)', () => {
  let device: Device
  let window: Window

  beforeEach(() => {
    device = new Device(START)
    window = device.openWindow()
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  const notes = () => device.notes.all()
  const links = () =>
    notes().map((note) => /^前の回：\[\[(.+)\]\]$|^Previous run: \[\[(.+)\]\]$/m.exec(note.body)?.slice(1).find(Boolean) ?? null)
  const nameOf = (index: number) => notes()[index].path.replace(/^.*\//, '').replace(/\.md$/, '')
  const storedRun = () => (device.stored.get(STATE_KEY) as { runs: StoredRun[] }).runs[0]
  const failNextLaunch = () =>
    jest.spyOn(window.deps.dispatchers.claude, 'start').mockImplementationOnce(() => {
      throw new Error('cannot start')
    })

  describe('what each turn gets', () => {
    test('three turns are three run ids and three notes, in one conversation', async () => {
      const record = await window.firstTurn({ text: 'answer one' })
      await window.nextTurn(record, 'question two', { text: 'answer two' })
      await window.nextTurn(record, 'question three', { text: 'answer three' })

      const ids = window.children.map((child) => child.runId)
      expect(new Set(ids).size).toBe(3)
      for (const id of ids) expect(id).toMatch(RUN_ID)
      expect(window.children.map((child) => child.env.TCO_TASK_ID)).toEqual([TASK_ID, TASK_ID, TASK_ID])
      expect(notes().map((note) => note.fields.run_id)).toEqual(ids)
      expect(window.manager.getRuns()).toHaveLength(1)
      expect(record.events.filter((event) => event.kind === 'assistant-text')).toHaveLength(3)
    })

    test('a note holds its own turn: its time, status, and words', async () => {
      const record = await window.firstTurn({ text: 'answer one' })
      const child = await window.followUp(record, 'question two')
      await window.finish({ text: 'answer two', isError: true, subtype: 'error_during_execution' }, 1)

      expect(notes()[1].fields).toMatchObject({
        run_id: child.runId,
        started_at: new Date(START + 120_000).toISOString(),
        ended_at: new Date(START + 180_000).toISOString(),
        status: 'failed',
      })
      expect(notes()[0].fields.status).toBe('succeeded')
      expect(device.notes.countOf('answer one')).toEqual([1, 0])
      expect(device.notes.countOf('question two')).toEqual([0, 1])
      expect(device.notes.countOf('answer two')).toEqual([0, 1])
    })

    test('the note before is not touched', async () => {
      const record = await window.firstTurn({ text: 'answer one' })
      const [{ path, content }] = notes()

      await window.nextTurn(record, 'question two', { text: 'answer two' })

      expect(device.notes.files.get(path)).toBe(content)
    })

    test('a note opens with a link to the one before, the first with none', async () => {
      const record = await window.firstTurn()
      await window.nextTurn(record, 'two')
      await window.nextTurn(record, 'three')

      expect(links()).toEqual([null, nameOf(0), nameOf(1)])
      expect(notes()[1].body.trimStart()).toMatch(/^(前の回：|Previous run: )\[\[/)
    })

    test('a follow-up starts in the month it is sent, linked across the folders', async () => {
      device.clock.time = new Date(2026, 11, 31, 23, 50, 0).getTime()
      const record = await window.firstTurn()
      device.clock.time = new Date(2027, 0, 1, 0, 10, 0).getTime()
      await window.nextTurn(record, 'two')

      expect(notes().map((note) => note.path.replace(/\/[^/]+$/, ''))).toEqual([
        `${LOGS}/2026-12`,
        `${LOGS}/2027-01`,
      ])
      expect(links()[1]).toBe(nameOf(0))
    })

    test('what the first prompt carried is in the first note, the recipe in both', async () => {
      window.deps.projectInstructionsProvider = {
        getInstructions: async () => ({ projectName: 'Site', text: 'Be brief.', notePath: 'Projects/Site.md' }),
      }
      window.deps.recipeContextProvider = {
        getSnapshot: async () => ({
          recipePath: 'Recipes/Publish.md',
          recipeVersion: 2,
          recipeContentHash: 'abc123',
          payload: {
            schemaVersion: 2,
            title: 'Publish',
            goal: 'It is public',
            procedureChecklist: [{ id: 'step-1', text: 'Publish' }],
            qualityChecklist: [],
            constraints: [],
          },
        }),
      }
      const record = await window.firstTurn()
      await window.nextTurn(record, 'two')

      const keys = notes().map((note) => Object.keys(note.fields).filter((key) => /^(recipe|prompt)_/.test(key)))
      const recipe = ['recipe_path', 'recipe_version', 'recipe_content_hash']
      expect(keys[0]).toEqual(expect.arrayContaining([...recipe, 'prompt_instructions_note', 'prompt_context_chars']))
      expect(keys[1]).toEqual(recipe)
    })

    test('the automatic retry of a failed launch is the same turn', async () => {
      const record = await window.firstTurn()
      const child = await window.followUp(record, 'two')
      child.onLaunchError({ code: 'ENOENT', message: 'spawn ENOENT' })
      child.exit(null)
      await flush()
      await window.finish({ text: 'answer two' })

      expect(window.children).toHaveLength(3)
      expect(window.children[2].runId).toBe(window.children[1].runId)
      expect(window.children[1].runId).not.toBe(window.children[0].runId)
      expect(notes()).toHaveLength(2)
    })

    test('a CLI that reports no cost gets its turns apart too', async () => {
      device.frontmatter.set('TaskChute/Task/Report.md', { ai_task: true, taskId: TASK_ID, ai_task_host: 'codex' })
      const record = await window.start()
      window.last.line({ type: 'thread.started', thread_id: 'thread-1' })
      window.last.exit(0)
      await flush()
      await window.followUp(record, 'two')
      window.last.exit(0)
      await flush()

      expect(new Set(notes().map((note) => note.fields.run_id)).size).toBe(2)
      expect(notes().some((note) => 'cost_usd' in note.fields)).toBe(false)
    })
  })

  describe('stopping, following up and closing at the same time', () => {
    test('a follow-up while the turn is stopping is refused and takes no id', async () => {
      const record = await window.firstTurn()
      await window.followUp(record, 'two')
      window.manager.stopRun(record.id)

      await expect(window.manager.followUp(record.id, 'three')).rejects.toThrow()
      window.last.exit(null, 'SIGTERM')
      await flush()

      expect(window.children).toHaveLength(2)
      expect(notes().map((note) => note.fields.status)).toEqual(['succeeded', 'stopped'])
    })

    test('a stop before the follow-up has started ends that turn alone', async () => {
      const record = await window.firstTurn()
      const [{ path, content }] = notes()
      const starting = window.manager.followUp(record.id, 'two')
      window.manager.requestStopForTask(record.taskPath)
      await starting
      window.last.exit(null, 'SIGTERM')
      await flush()

      expect(notes().map((note) => note.fields.status)).toEqual(['succeeded', 'stopped'])
      expect(notes()[1].fields.run_id).toBe(window.children[1].runId)
      expect(device.notes.files.get(path)).toBe(content)
    })

    test('a conversation closed before its follow-up has started starts nothing', async () => {
      const record = await window.firstTurn()
      const starting = window.manager.followUp(record.id, 'two')
      window.manager.releaseRun(record.id)

      await expect(starting).rejects.toThrow()
      await flush()
      expect(window.children).toHaveLength(1)
      expect(notes()).toHaveLength(1)
    })

    test('two follow-ups at once are one turn', async () => {
      const record = await window.firstTurn()
      const results = await Promise.allSettled([
        window.manager.followUp(record.id, 'two'),
        window.manager.followUp(record.id, 'two again'),
      ])

      expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected'])
      expect(window.children).toHaveLength(2)
    })

    test('a stopped conversation can be followed up, and its stopped note stays', async () => {
      const record = await window.start()
      window.last.say({ text: 'half', cost: null })
      window.manager.stopRun(record.id)
      window.last.exit(null, 'SIGTERM')
      await flush()
      const [{ path, content }] = notes()
      expect(notes()[0].fields.status).toBe('stopped')

      await window.nextTurn(record, 'go on')

      expect(device.notes.files.get(path)).toBe(content)
      expect(notes().map((note) => note.fields.status)).toEqual(['stopped', 'succeeded'])
    })

    test('a follow-up whose launch throws takes its prompt back, leaves a failed note and can be sent again', async () => {
      const record = await window.firstTurn()
      const [{ path, content }] = notes()
      failNextLaunch()
      device.clock.advance(60_000)
      await expect(window.manager.followUp(record.id, 'two')).rejects.toThrow('cannot start')
      await flush()
      await window.nextTurn(record, 'two', { text: 'answer two' })

      expect(device.notes.files.get(path)).toBe(content)
      expect(notes().map((note) => note.fields.status)).toEqual(['succeeded', 'failed', 'succeeded'])
      expect(notes()[1].fields.error).toBe('cannot start')
      expect(new Set(notes().map((note) => note.fields.run_id)).size).toBe(3)
      expect(device.notes.countOf('> user: two')).toEqual([0, 0, 1])
    })

    // A missing CLI or folder is heard of only after followUp has returned, so
    // the composer is empty by then: taking the prompt back would lose it.
    test('a follow-up whose launch fails later keeps its prompt, also once it is sent again', async () => {
      const record = await window.firstTurn()
      await window.followUp(record, 'two')
      for (let attempt = 0; attempt < 2; attempt += 1) {
        window.last.onLaunchError({ code: 'ENOENT', message: 'spawn ENOENT' })
        window.last.exit(null)
        await flush()
      }
      expect(record.status).toBe('failed')
      await window.nextTurn(record, 'two', { text: 'answer two' })

      expect(record.events.filter((event) => event.kind === 'user-text')).toHaveLength(2)
      expect(notes().map((note) => note.fields.status)).toEqual(['succeeded', 'failed', 'succeeded'])
      expect(device.notes.countOf('> user: two')).toEqual([0, 1, 1])
    })
  })

  describe('while the log note is being written', () => {
    test('a follow-up waits for the note, which keeps its own words', async () => {
      const record = await window.start()
      let release: () => void = () => undefined
      device.notes.beforeCreate = () => new Promise((resolve) => (release = resolve))
      window.last.say({ text: 'answer one' })
      window.last.exit(0)
      await flush()
      const starting = window.manager.followUp(record.id, 'two')
      await flush()
      expect(window.children).toHaveLength(1)

      device.notes.beforeCreate = async () => undefined
      release()
      await starting
      await window.finish({ text: 'answer two' })

      expect(device.notes.countOf('answer one')).toEqual([1, 0])
      expect(links()[1]).toBe(nameOf(0))
    })

    test('a stop changes nothing', async () => {
      const record = await window.start()
      let release: () => void = () => undefined
      device.notes.beforeCreate = () => new Promise((resolve) => (release = resolve))
      window.last.say({ text: 'answer one' })
      window.last.exit(0)
      await flush()
      window.manager.stopRun(record.id)
      release()
      await flush()

      expect(notes().map((note) => note.fields.status)).toEqual(['succeeded'])
    })

    test('a reload before the note is there puts the turn in the next note', async () => {
      const record = await window.start()
      device.notes.beforeCreate = never
      window.last.say({ text: 'answer one' })
      window.last.exit(0)
      await flush()
      const next = window.reload()
      device.notes.beforeCreate = async () => undefined
      await next.nextTurn(record, 'two', { text: 'answer two' })

      expect(device.notes.countOf('answer one')).toEqual([1])
      expect(device.notes.countOf('answer two')).toEqual([1])
      expect(notes()[0].fields.run_id).toBe(next.last.runId)
    })

    test.each([
      ['first', 1],
      ['second', 2],
    ])('a reload right after the %s note is there writes nothing twice', async (_name, turn) => {
      let record: AiRunRecord
      if (turn === 1) record = await window.start()
      else {
        record = await window.firstTurn({ text: 'answer one' })
        await window.followUp(record, 'two')
      }
      device.notes.afterCreate = never
      window.last.say({ text: 'last answer' })
      window.last.exit(0)
      await flush()
      expect(device.notes.countOf('last answer')).toContain(1)
      const next = window.reload()
      device.notes.afterCreate = async () => undefined
      await next.nextTurn(record, 'go on', { text: 'newest answer' })

      expect(device.notes.countOf('last answer').filter((count) => count > 0)).toEqual([1])
      expect(links()[turn]).toBe(nameOf(turn - 1))
    })
  })

  describe('a note that could not be written', () => {
    test('the first turn goes into the second note, which links to none', async () => {
      const record = await window.start()
      device.notes.failNext()
      await window.finish({ text: 'answer one' })
      expect(notes()).toHaveLength(0)
      await window.nextTurn(record, 'two', { text: 'answer two' })

      expect(device.notes.countOf('answer one')).toEqual([1])
      expect(device.notes.countOf('answer two')).toEqual([1])
      expect(links()).toEqual([null])
    })

    test.each([
      ['in the same window', false],
      ['after a reload', true],
    ])('a later turn goes into the next note, linked to the last one written (%s)', async (_name, reload) => {
      const record = await window.firstTurn({ text: 'answer one' })
      const [{ path, content }] = notes()
      await window.followUp(record, 'two')
      device.notes.failNext()
      await window.finish({ text: 'answer two' })
      const next = reload ? window.reload() : window
      await next.nextTurn(record, 'three', { text: 'answer three' })

      expect(device.notes.files.get(path)).toBe(content)
      expect(device.notes.countOf('answer one')).toEqual([1, 0])
      expect(device.notes.countOf('question two')).toEqual([0, 0])
      expect(device.notes.countOf('> user: two')).toEqual([0, 1])
      expect(device.notes.countOf('answer two')).toEqual([0, 1])
      expect(device.notes.countOf('answer three')).toEqual([0, 1])
      expect(links()).toEqual([null, nameOf(0)])
      expect(notes()[1].fields.run_id).toBe(next.last.runId)
    })

    test('two in a row go into the next note, once each, with the last turn’s status', async () => {
      const record = await window.start()
      device.notes.failNext(2)
      await window.finish({ text: 'answer one' })
      await window.nextTurn(record, 'two', { text: 'answer two' })
      await window.followUp(record, 'three')
      await window.finish({ text: 'answer three', isError: true, subtype: 'error_during_execution' }, 1)

      expect(notes()).toHaveLength(1)
      for (const text of ['answer one', 'answer two', 'answer three']) {
        expect(device.notes.countOf(text)).toEqual([1])
      }
      expect(notes()[0].fields.status).toBe('failed')
    })

    test('then a launch that throws, then the same prompt again: every word is in one note', async () => {
      const record = await window.firstTurn({ text: 'answer one' })
      await window.followUp(record, 'two')
      device.notes.failNext(2)
      await window.finish({ text: 'answer two' })
      failNextLaunch()
      await expect(window.manager.followUp(record.id, 'three')).rejects.toThrow('cannot start')
      await flush()
      expect(notes()).toHaveLength(1)
      const next = window.reload()
      await next.nextTurn(record, 'three', { text: 'answer three' })

      for (const text of ['> user: two', 'answer two', '> user: three', 'answer three']) {
        expect(device.notes.countOf(text)).toEqual([0, 1])
      }
      expect(device.notes.countOf('answer one')).toEqual([1, 0])
      expect(links()).toEqual([null, nameOf(0)])
    })

    test('and the note of a launch that throws after it takes over its words', async () => {
      const record = await window.firstTurn({ text: 'answer one' })
      await window.followUp(record, 'two')
      device.notes.failNext()
      await window.finish({ text: 'answer two' })
      failNextLaunch()
      await expect(window.manager.followUp(record.id, 'three')).rejects.toThrow('cannot start')
      await flush()
      await window.nextTurn(record, 'three', { text: 'answer three' })

      expect(notes().map((note) => note.fields.status)).toEqual(['succeeded', 'failed', 'succeeded'])
      expect(device.notes.countOf('answer one')).toEqual([1, 0, 0])
      expect(device.notes.countOf('answer two')).toEqual([0, 1, 0])
      expect(device.notes.countOf('> user: three')).toEqual([0, 0, 1])
    })

    test('its cost is not taken for the cost of the next turn', async () => {
      const record = await window.start()
      device.notes.failNext()
      await window.finish({ cost: 7.25, turns: 4 })
      await window.followUp(record, 'two')
      window.manager.stopRun(record.id)
      window.last.exit(null, 'SIGTERM')
      await flush()

      expect(notes()).toHaveLength(1)
      expect(notes()[0].fields).not.toHaveProperty('cost_usd')
      expect(notes()[0].fields).not.toHaveProperty('num_turns')
    })
  })

  describe('a turn cut off by a reload', () => {
    test('the first turn goes into the second note', async () => {
      const record = await window.start()
      window.last.say({ text: 'half of one', cost: null })
      const next = window.reload()
      expect(notes()).toHaveLength(0)
      await next.nextTurn(record, 'two', { text: 'answer two' })

      expect(next.last.runId).not.toBe(window.last.runId)
      expect(device.notes.countOf('half of one')).toEqual([1])
      expect(device.notes.countOf('answer two')).toEqual([1])
      expect(links()).toEqual([null])
    })

    test('a later turn goes into the next note without the turns already logged', async () => {
      const record = await window.firstTurn({ text: 'answer one' })
      await window.followUp(record, 'two')
      window.last.say({ text: 'half of two', cost: null })
      const next = window.reload()
      await next.nextTurn(record, 'three', { text: 'answer three' })

      expect(device.notes.countOf('answer one')).toEqual([1, 0])
      expect(device.notes.countOf('> user: two')).toEqual([0, 1])
      expect(device.notes.countOf('half of two')).toEqual([0, 1])
      expect(device.notes.countOf('answer three')).toEqual([0, 1])
      expect(links()).toEqual([null, nameOf(0)])
    })

    test('goes on with the log writer of an earlier release, which cannot look for a note', async () => {
      const record = await window.firstTurn({ text: 'answer one' })
      await window.followUp(record, 'two')
      window.last.say({ text: 'half of two', cost: null })
      const next = window.reload()
      const { logWriter } = next.deps
      next.deps.logWriter = {
        writeRunLog: (entry) => logWriter.writeRunLog(entry),
        pruneOldLogs: () => logWriter.pruneOldLogs(),
      }
      await next.nextTurn(record, 'three', { text: 'answer three' })

      expect(device.notes.countOf('half of two')).toEqual([0, 1])
      expect(device.notes.countOf('answer three')).toEqual([0, 1])
      expect(next.warnings).toEqual([])
    })

    test('two cut off in a row are in the next note, once each', async () => {
      const record = await window.firstTurn({ text: 'answer one' })
      await window.followUp(record, 'two')
      window.last.say({ text: 'half of two', cost: null })
      const second = window.reload()
      await second.followUp(record, 'three')
      second.last.say({ text: 'half of three', cost: null })
      const third = second.reload().reload()
      await third.nextTurn(record, 'four', { text: 'answer four' })

      for (const text of ['> user: two', 'half of two', '> user: three', 'half of three', 'answer four']) {
        expect(device.notes.countOf(text)).toEqual([0, 1])
      }
      expect(links()).toEqual([null, nameOf(0)])
    })
  })

  // The record keeps its first 200 and last 2,000 events, localStorage the
  // first 50 and last 349, with one line in place of what they leave out.
  describe('a conversation too long to keep whole', () => {
    test.each([
      ['inside what is kept', 100, 340],
      ['with its start on the last line before the gap', 100, 347],
      ['with its start in the gap', 100, 360],
      ['longer than what is kept', 100, 900],
      ['longer than the record holds', 100, 2_500],
      ['after a first turn that is itself too long', 2_500, 340],
      ['after a first turn that is itself too long, with its start in the gap', 2_500, 360],
      ['after a first turn that is itself too long, longer than the record holds', 2_500, 2_500],
    ])('a turn cut off by a reload takes no word of the one before (%s)', async (_name, first, second) => {
      const record = await window.start()
      sayLines(window.last, 'one', first)
      await window.finish()
      await window.followUp(record, 'two')
      window.last.say({ cost: null })
      sayLines(window.last, 'two', second)
      const next = window.reload()
      await next.nextTurn(record, 'three', { text: 'answer three' })

      const [, note] = notes()
      expect(notes()).toHaveLength(2)
      expect(note.body).not.toContain('<one ')
      expect(note.body.split(`<two ${second}>`)).toHaveLength(2)
      // The start of the turn is there, or a line says that something is missing.
      expect(note.body.includes('> user: two')).toBe(second <= 347)
      expect(note.body.includes('events omitted')).toBe(second > 347)
      expect(note.body).toContain('answer three')
    })

    test('a long turn after a short one keeps its start, its end, and a line for the rest', async () => {
      const record = await window.firstTurn({ text: 'answer one' })
      await window.followUp(record, 'two')
      window.last.say({ cost: null })
      sayLines(window.last, 'two', 2_500)
      const next = window.reload()
      await next.nextTurn(record, 'three')

      const { body } = notes()[1]
      for (const text of ['> user: two', '<two 1>', 'events omitted', '<two 2500>']) expect(body).toContain(text)
      expect(body).not.toContain('answer one')
    })

    test('counting starts anew after a reload', async () => {
      const record = await window.start()
      sayLines(window.last, 'one', 2_500)
      await window.finish()
      const second = window.reload()
      await second.followUp(record, 'two')
      sayLines(second.last, 'two', 300)
      const third = second.reload()
      await third.nextTurn(record, 'three')

      const { body } = notes()[1]
      for (const text of ['> user: two', '<two 1>', '<two 300>']) expect(body).toContain(text)
      expect(body).not.toContain('<one ')
      expect(body).not.toContain('events omitted')
    })

    test('a prompt taken back after a launch that threw does not shift the start', async () => {
      const record = await window.start()
      sayLines(window.last, 'one', 2_500)
      await window.finish()
      await window.followUp(record, 'two')
      sayLines(window.last, 'two', 2_050)
      device.notes.failNext(2)
      await window.finish()
      failNextLaunch()
      await expect(window.manager.followUp(record.id, 'three')).rejects.toThrow('cannot start')
      await flush()
      await window.nextTurn(record, 'three', { text: 'answer three' })

      expect(notes()[1].body).not.toContain('<one ')
      expect(notes()[1].body).toContain('<two 1>')
      expect(notes()[1].body.split('> user: three')).toHaveLength(2)
    })

    test.each([
      ['inside one window', false],
      ['over a reload', true],
    ])('a logged turn stays out of the next note (%s)', async (_name, reload) => {
      const record = await window.start()
      sayLines(window.last, 'one', 2_500)
      await window.finish()
      const next = reload ? window.reload() : window
      await next.nextTurn(record, 'two', { text: 'answer two' })

      expect(notes()[1].body).not.toContain('<one ')
      expect(notes()[1].body).not.toContain('events omitted')
    })

    test('one whose events were all dropped from localStorage goes on', async () => {
      const record = await window.firstTurn({ text: 'answer one' })
      await window.followUp(record, 'two')
      window.last.say({ text: 'half of two', cost: null })
      window.manager.prepareForRendererReload()
      storedRun().record.events = []
      const next = device.openWindow()
      await next.nextTurn(record, 'three', { text: 'answer three' })

      expect(device.notes.countOf('answer one')).toEqual([1, 0])
      expect(device.notes.countOf('answer three')).toEqual([0, 1])
      expect(notes()[1].fields.run_id).toBe(next.last.runId)
      expect(links()).toEqual([null, nameOf(0)])
      expect(next.warnings).toEqual([])
    })
  })

  test('a count above the events that are left takes all of them', async () => {
    const record = await window.start()
    window.last.say({ cost: null })
    sayLines(window.last, 'one', 6)
    window.manager.prepareForRendererReload()
    storedRun().record.events = storedRun().record.events.slice(-4)
    const next = device.openWindow()
    await next.nextTurn(record, 'two')

    expect(notes()).toHaveLength(1)
    for (const line of [3, 4, 5, 6]) expect(notes()[0].body).toContain(`<one ${line}>`)
  })

  // Release 3.1.5 saved no turns and no count, and one note held every turn.
  describe('a conversation saved by an earlier release', () => {
    function asEarlierRelease(logNotePath: string | undefined): void {
      window.manager.prepareForRendererReload()
      const run = storedRun()
      delete run.unloggedEvents
      delete run.record.turns
      if (logNotePath !== undefined) run.record.logNotePath = logNotePath
    }

    test('goes on in a new note linked to the old one, which is not touched', async () => {
      const record = await window.firstTurn({ text: 'answer one', cost: 7.25 })
      const [{ path, content }] = notes()
      asEarlierRelease(path)
      const next = device.openWindow()
      await next.nextTurn(record, 'two', { text: 'answer two', cost: 9 })

      expect(device.notes.files.get(path)).toBe(content)
      expect(next.last.runId).not.toBe(record.id)
      expect(device.notes.countOf('answer one')).toEqual([1, 0])
      expect(links()).toEqual([null, nameOf(0)])
      // The version of the CLI was not kept, so nor can the part be told.
      expect(notes()[1].fields).not.toHaveProperty('cost_usd')
      next.reload()
      expect(storedRun().record).not.toHaveProperty('logNotePath')
    })

    test('links to a note from before run ids were written', async () => {
      const record = await window.firstTurn({ text: 'answer one' })
      const [{ path, content }] = notes()
      device.notes.files.set(path, content.replace(/^run_id: .*\n/m, ''))
      asEarlierRelease(path)
      const next = device.openWindow()
      await next.nextTurn(record, 'two')

      expect(links()).toEqual([null, nameOf(0)])
    })

    test('a follow-up cut off by the update goes into the next note, without what was logged', async () => {
      const record = await window.firstTurn({ text: 'answer one' })
      await window.followUp(record, 'two')
      window.last.say({ text: 'half of two', cost: null })
      asEarlierRelease(notes()[0].path)
      const next = device.openWindow()
      await next.nextTurn(record, 'three', { text: 'answer three' })

      expect(device.notes.countOf('answer one')).toEqual([1, 0])
      for (const text of ['> user: two', 'half of two', 'answer three']) {
        expect(device.notes.countOf(text)).toEqual([0, 1])
      }
    })

    test('a long follow-up cut off by the update, its start not saved, still goes into the next note', async () => {
      const record = await window.start()
      sayLines(window.last, 'one', 100)
      await window.finish()
      await window.followUp(record, 'two')
      sayLines(window.last, 'two', 900)
      asEarlierRelease(notes()[0].path)
      expect(storedRun().record.events.map((event) => event.kind)).not.toContain('user-text')
      const next = device.openWindow()
      await next.nextTurn(record, 'three', { text: 'answer three' })

      expect(device.notes.countOf('<one 100>')).toEqual([1, 0])
      for (const text of ['events omitted', '<two 900>', 'answer three']) {
        expect(device.notes.countOf(text)).toEqual([0, 1])
      }
    })

    test('one without a note goes into the next note whole', async () => {
      const record = await window.start()
      device.notes.failNext()
      await window.finish({ text: 'answer one' })
      asEarlierRelease(undefined)
      const next = device.openWindow()
      await next.nextTurn(record, 'two', { text: 'answer two' })

      expect(device.notes.countOf('answer one')).toEqual([1])
      expect(device.notes.countOf('answer two')).toEqual([1])
      expect(links()).toEqual([null])
    })
  })

  // An earlier release appends to the note at logNotePath.
  test('no note path is saved where an earlier release would look for it', async () => {
    const record = await window.firstTurn()
    await window.nextTurn(record, 'two')
    window.reload()

    expect(storedRun().record).not.toHaveProperty('logNotePath')
  })

  test('the link is in the language of Obsidian', async () => {
    const record = await window.firstTurn()
    setObsidianLanguage('ja')
    await window.nextTurn(record, 'two')
    setObsidianLanguage('en')
    await window.nextTurn(record, 'three')

    expect(notes()[1].body).toContain(`前の回：[[${nameOf(0)}]]`)
    expect(notes()[2].body).toContain(`Previous run: [[${nameOf(1)}]]`)
  })

  // `$$`, `$&` and `$'` mean something else to String.replace.
  describe.each(['en', 'ja'] as const)('the link to the note of a task with a $ in its name (%s)', (language) => {
    test.each(['A $$ B', 'A $& B', "A $' B", 'Cost $100'])('%s', async (name) => {
      setObsidianLanguage(language)
      const record = await window.firstTurn({}, `TaskChute/Task/${name}.md`)
      await window.nextTurn(record, 'two')

      expect(nameOf(0)).toContain(name.replace(/ /g, '-'))
      expect(links()).toEqual([null, nameOf(0)])
    })
  })

  describe('the link when the note before is not where it was', () => {
    test('none when the note is gone', async () => {
      const record = await window.firstTurn()
      device.notes.files.clear()
      await window.nextTurn(record, 'two')

      expect(links()).toEqual([null])
    })

    // LEV-552: the follow-up was appended to whatever note sat at the old path.
    test('another conversation’s note put in its place is not touched or linked', async () => {
      const a = await window.firstTurn({ text: 'answer of A' })
      const aPath = notes()[0].path
      const b = await window.firstTurn({ text: 'answer of B' }, 'TaskChute/Task/Other.md')
      expect(b.id).not.toBe(a.id)
      const bNote = notes()[1]
      device.notes.files.set('Moved/A.md', device.notes.files.get(aPath) ?? '')
      device.notes.files.delete(bNote.path)
      device.notes.files.set(aPath, bNote.content)

      await window.nextTurn(a, 'more for A', { text: 'second answer of A' })

      expect(device.notes.files.get(aPath)).toBe(bNote.content)
      const added = notes().filter((note) => note.body.includes('second answer of A'))
      expect(added).toHaveLength(1)
      expect(added[0].fields.run_id).toBe(window.last.runId)
      expect(added[0].body).not.toMatch(/前の回|Previous run/)
    })

    // LEV-552: the old frontmatter was left in the body of a CRLF note.
    test('a note turned to CRLF keeps one frontmatter', async () => {
      const record = await window.firstTurn({ text: 'answer one' })
      const [{ path, content }] = notes()
      const crlf = content.replace(/\n/g, '\r\n')
      device.notes.files.set(path, crlf)
      await window.nextTurn(record, 'two', { text: 'answer two' })

      expect(device.notes.files.get(path)).toBe(crlf)
      for (const note of notes()) expect(note.body).not.toContain('run_id:')
    })
  })

  describe('the cost of a turn', () => {
    interface Turn {
      cost?: number | null
      version?: string | null
      turns?: number
      isError?: boolean
      subtype?: string
      /** How the turn ends; an ordinary exit when left out. */
      end?: 'exit 1' | 'stop' | 'stop, exit 0' | 'kill' | 'reload'
    }
    const OLD = '2.1.276'
    const NEW = '2.1.277'

    async function costsOf(turns: Turn[]): Promise<(number | null)[]> {
      let current = window
      let record: AiRunRecord | undefined
      for (const [index, turn] of turns.entries()) {
        if (record) await current.followUp(record, `turn ${index + 1}`)
        else record = await current.start()
        device.clock.advance(60_000)
        current.last.say({ ...turn, text: `answer ${index + 1}` })
        if (turn.end === 'reload') {
          current = current.reload()
          continue
        }
        if (turn.end === 'stop' || turn.end === 'stop, exit 0') current.manager.stopRun(record.id)
        if (turn.end === 'stop' || turn.end === 'kill') current.last.exit(null, 'SIGKILL')
        else current.last.exit(turn.end === 'exit 1' ? 1 : 0)
        await flush()
      }
      return notes().map((note) => (note.fields.cost_usd as number | undefined) ?? null)
    }

    test('a CLI that reports the conversation’s total: each note has its own part', async () => {
      expect(
        await costsOf([
          { cost: 7.25, version: NEW },
          { cost: 9, version: NEW },
          { cost: 9.5, version: '2.2.0' },
        ]),
      ).toEqual([7.25, 1.75, 0.5])
    })

    test('a turn that reports two results has the cost of the later one', async () => {
      const record = await window.start()
      window.last.say({ text: 'so far', cost: 6 })
      await window.finish({ text: 'answer one', cost: 7.25 })
      await window.nextTurn(record, 'two', { cost: 9 })

      expect(notes().map((note) => note.fields.cost_usd)).toEqual([7.25, 1.75])
    })

    test('the parts are not written with the noise of binary fractions', async () => {
      expect(await costsOf([{ cost: 0.1, version: NEW }, { cost: 0.3, version: NEW }])).toEqual([0.1, 0.2])
    })

    test('an older CLI reports each turn’s own cost, which is written as it is', async () => {
      expect(
        await costsOf([
          { cost: 7.25, version: OLD },
          { cost: 1.75, version: OLD, end: 'kill' },
          { cost: 0.5, version: OLD },
        ]),
      ).toEqual([7.25, 1.75, 0.5])
    })

    test.each<[string, Turn[], (number | null)[]]>([
      ['the version is not known', [{ cost: 7.25, version: NEW }, { cost: 9, version: null }], [7.25, null]],
      ['the version before is not known', [{ cost: 7.25, version: null }, { cost: 9, version: NEW }], [7.25, null]],
      ['neither version is known', [{ cost: 7.25, version: null }, { cost: 9, version: null }], [7.25, null]],
      ['neither version is a plain number', [{ cost: 7.25, version: '2.1.300-beta.1' }, { cost: 9, version: '2.1.300-beta.1' }], [7.25, null]],
      ['the CLI was updated across the change', [{ cost: 7.25, version: OLD }, { cost: 9, version: NEW }], [7.25, null]],
      ['the CLI went back across the change', [{ cost: 7.25, version: NEW }, { cost: 1.75, version: OLD }], [7.25, null]],
      ['the turn before was stopped', [{ cost: 7.25, version: NEW, end: 'stop' }, { cost: 9, version: NEW }], [7.25, null]],
      ['the turn before was stopped, though it exited 0', [{ cost: 7.25, version: NEW, end: 'stop, exit 0' }, { cost: 9, version: NEW }], [7.25, null]],
      ['the turn before was killed', [{ cost: 7.25, version: NEW, end: 'kill' }, { cost: 9, version: NEW }], [7.25, null]],
      ['the turn before exited with an error', [{ cost: 7.25, version: NEW, end: 'exit 1' }, { cost: 9, version: NEW }], [7.25, null]],
      ['the turn before ended on an error, its cost zeroed', [{ cost: 0, version: NEW, isError: true, subtype: 'error_during_execution' }, { cost: 9, version: NEW }], [0, null]],
      ['the turn before reported success with an error', [{ cost: 0, version: NEW, isError: true }, { cost: 9, version: NEW }], [0, null]],
      ['the turn before ran into a limit', [{ cost: 7.25, version: NEW, subtype: 'error_max_turns' }, { cost: 9, version: NEW }], [7.25, null]],
      ['the turn before was cut off', [{ cost: null, version: NEW, end: 'reload' }, { cost: 9, version: NEW }], [null]],
      ['the turn before reported no cost', [{ version: NEW }, { cost: 9, version: NEW }], [null, null]],
      ['the part would be negative', [{ cost: 7.25, version: NEW }, { cost: 2, version: NEW }], [7.25, null]],
      ['the turn has no result', [{ cost: 7.25, version: NEW }, { cost: null, version: NEW }], [7.25, null]],
    ])('is left out when %s', async (_name, turns, expected) => {
      expect(await costsOf(turns)).toEqual(expected)
    })

    test('is written for an older CLI after a turn cut off by a reload', async () => {
      expect(
        await costsOf([{ cost: null, version: OLD, end: 'reload' }, { cost: 1.75, version: OLD }]),
      ).toEqual([1.75])
    })

    test('is back for the turn after one that ended as usual', async () => {
      expect(
        await costsOf([
          { cost: 7.25, version: NEW, end: 'stop' },
          { cost: 9, version: NEW },
          { cost: 9.5, version: NEW },
        ]),
      ).toEqual([7.25, null, 0.5])
    })

    test('the turn before is remembered across a reload', async () => {
      const record = await window.firstTurn({ cost: 7.25, version: NEW })
      const next = window.reload()
      await next.nextTurn(record, 'two', { cost: 9, version: NEW })

      expect(notes().map((note) => note.fields.cost_usd)).toEqual([7.25, 1.75])
    })

    // One conversation with the real CLI (2.1.346): what it reported, and what
    // each turn cost by its own token usage. The third turn was stopped.
    test('the notes of a conversation the real CLI had', async () => {
      const version = '2.1.346'
      const record = await window.firstTurn({ cost: 0.00065099, turns: 1, version })
      await window.nextTurn(record, 'two', { cost: 0.00077649, turns: 1, version })
      await window.followUp(record, 'three')
      window.last.say({ cost: null, version })
      window.manager.stopRun(record.id)
      window.last.exit(143)
      await flush()
      await window.nextTurn(record, 'four', { cost: 0.0008407, turns: 1, version })
      await window.nextTurn(record, 'five', { cost: 0.00107134, turns: 2, version })
      await window.nextTurn(record, 'six', { cost: 0.0011462, turns: 1, version })

      const written = notes().map(({ content }) => content.match(/^(cost_usd|num_turns): .*$/gm))
      expect(written).toEqual([
        ['cost_usd: 0.00065099', 'num_turns: 1'],
        ['cost_usd: 0.0001255', 'num_turns: 1'],
        null,
        ['num_turns: 1'],
        ['cost_usd: 0.00023064', 'num_turns: 2'],
        ['cost_usd: 0.00007486', 'num_turns: 1'],
      ])
    })
  })

  describe('the count of turns the CLI reports', () => {
    const counts = () => notes().map((note) => note.fields.num_turns)

    test('is written as it is, also when the cost cannot be told', async () => {
      const record = await window.firstTurn({ cost: 1, turns: 3 })
      await window.nextTurn(record, 'two', { cost: 2, turns: 5 })
      await window.nextTurn(record, 'three', { cost: 3, turns: 4, version: null })
      await window.nextTurn(record, 'four', { turns: 2 })

      expect(counts()).toEqual([3, 5, 4, 2])
      expect(notes().map((note) => note.fields.cost_usd)).toEqual([1, 1, undefined, undefined])
    })

    test('is left out of a turn without a result, whose note also has a turn that could not be saved', async () => {
      const record = await window.firstTurn({ cost: 1, turns: 3 })
      await window.followUp(record, 'two')
      device.notes.failNext()
      await window.finish({ text: 'answer two', cost: 2, turns: 5 })
      await window.nextTurn(record, 'three', { cost: null })
      await window.nextTurn(record, 'four', { cost: 3, turns: 2 })

      expect(device.notes.countOf('answer two')).toEqual([0, 1, 0])
      expect(counts()).toEqual([3, undefined, 2])
    })

    test('is left out of a turn without a result, whose note also has a turn cut off by a reload', async () => {
      const record = await window.firstTurn({ cost: 1, turns: 3 })
      await window.followUp(record, 'two')
      window.last.say({ text: 'answer two', cost: 2, turns: 5 })
      const next = window.reload()
      await next.nextTurn(record, 'three', { cost: null })

      expect(device.notes.countOf('answer two')).toEqual([0, 1])
      expect(counts()).toEqual([3, undefined])
    })

    // What antigravity counts in a follow-up is not known.
    test('is left out of a follow-up of another CLI', async () => {
      device.frontmatter.set('TaskChute/Task/Report.md', { ai_task: true, ai_task_host: 'antigravity', taskId: TASK_ID })
      const answer = async () => {
        window.last.line({ event: 'init', conversation_id: 'sess-1' })
        window.last.line({ event: 'result', result: { status: 'SUCCESS', num_turns: 3 } })
        window.last.exit(0)
        await flush()
      }
      const record = await window.start()
      await answer()
      await window.followUp(record, 'two')
      await answer()

      expect(notes().map((note) => note.fields.host)).toEqual(['antigravity', 'antigravity'])
      expect(counts()).toEqual([3, undefined])
    })
  })

  describe('the figures in the transcript', () => {

    test('the transcript of a follow-up does not show the CLI’s running total', async () => {
      const record = await window.firstTurn({ cost: 7.25, turns: 3 })
      await window.nextTurn(record, 'two', { cost: 9, turns: 2 })

      expect(notes()[0].body).toContain('- [result] success (cost $7.25, 3 turns)')
      expect(notes()[1].body).toMatch(/^- \[result\] success$/m)
      expect(notes()[1].body).not.toContain('cost')
    })
  })
})
