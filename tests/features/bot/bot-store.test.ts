import { ChangedElsewhereError } from '@/utils/changedElsewhere'
import { BotNameTakenError, BotStore, JobNameTakenError } from '@/features/bot/BotStore'
import { newBotJobs } from '@/features/bot/botJobs'
import { DEFAULT_BOT_SCHEDULE } from '@/features/bot/botSchedule'
import { readNoteParts, writeNoteParts } from '@/features/bot/botNote'
import { BotVault } from './botVault'

jest.mock('obsidian', () => ({
  ...jest.requireActual<Record<string, unknown>>('obsidian'),
  stringifyYaml: (value: unknown) => jest.requireActual<{ stringify: (value: unknown) => string }>('yaml').stringify(value),
}))

const BOTS = 'TaskChute/AI/Bots'
const ITEMS = 'TaskChute/AI/Items'
const COURSE = 'Projects/Course.md'
const question = { dedupeKey: `stalled:${COURSE}`, question: 'Go on this week?', options: ['This week', 'Next week'], reason: 'Nothing has moved since 12/15.' }

async function setUp() {
  const vault = new BotVault()
  const store = new BotStore(vault.app, vault.paths)
  const bot = await store.create('Bot 1', [COURSE])
  return { vault, store, bot }
}

const settingsOf = (vault: BotVault, name: string) => JSON.parse(vault.text(`${BOTS}/${name}/bot.json`)) as Record<string, unknown>

describe('the rooms of the Bots', () => {
  test('a new one has its notes, and settings another device reads the same', async () => {
    const { vault, bot } = await setUp()

    expect(vault.text(`${BOTS}/Bot 1/SOUL.md`)).toContain('# Bot 1')
    expect(vault.text(`${BOTS}/Bot 1/MEMORY.md`)).toBe('')
    const elsewhere = new BotStore(vault.app, vault.paths)
    await elsewhere.reload()
    expect(elsewhere.bots).toEqual([bot])
    expect(bot).toMatchObject({ name: 'Bot 1', projects: [COURSE], archived: false, hasJobNotes: true })
    expect(bot.jobs).toEqual(newBotJobs().map((job) => ({ ...job, path: `${BOTS}/Bot 1/schedules/${job.name}.md` })))
    expect(bot.jobs.map(({ id, on }) => [id, on])).toEqual([
      ['patrol', true],
      ['memory', true],
    ])
  })

  test('what it is for goes into its notes, and its AI into its settings', async () => {
    const { vault, store } = await setUp()
    const bot = await store.create('Mail', [], { about: 'You sort the mail.', host: 'codex' })
    expect(vault.text(`${BOTS}/Mail/SOUL.md`)).toBe('# Mail\n\nYou sort the mail.\n')
    expect(bot).toMatchObject({ projects: [], host: 'codex' })
    await store.setHost(bot, 'claude')
    expect(store.bot(bot.id)?.host).toBe('claude')
  })

  test('a name is taken in any case, but not by itself', async () => {
    const { store, bot } = await setUp()

    await expect(store.create('bot 1', 'all')).rejects.toBeInstanceOf(BotNameTakenError)
    await store.rename(bot, 'BOT 1')
    expect(store.bot(bot.id)?.name).toBe('BOT 1')
  })

  test('renamed, it keeps its questions', async () => {
    const { store, bot } = await setUp()
    await store.addItem({ bot: bot.id, ...question })

    await store.rename(bot, 'Manager')

    expect(store.items(bot.id)).toHaveLength(1)
    expect(store.waiting(bot.id)).toBe(1)
  })

  test('a room copied by hand does not take over the questions', async () => {
    const { vault, store, bot } = await setUp()
    vault.app.vault.getAbstractFileByPath(BOTS)
    await vault.paths.ensureFolderExists(`${BOTS}/Copy`)
    vault.add(`${BOTS}/Copy/bot.json`, vault.text(`${BOTS}/Bot 1/bot.json`))

    await store.reload()

    expect(store.bots.map(({ name }) => name)).toEqual([bot.name])
  })

  test('settings of a later version are kept when one of them is changed', async () => {
    const { vault, store, bot } = await setUp()
    vault.write(`${BOTS}/Bot 1/bot.json`, JSON.stringify({ ...settingsOf(vault, 'Bot 1'), later: 'kept' }))

    await store.setArchived(bot, true)

    expect(settingsOf(vault, 'Bot 1')).toMatchObject({ later: 'kept', archived: true })
  })

  test('its projects are followed when they or their folder are renamed', async () => {
    const { vault, store, bot } = await setUp()
    vault.add(COURSE, '')
    const stop = store.watch()

    vault.rename('Projects', 'Work')
    await new Promise((resolve) => setTimeout(resolve, 0))
    await store.reload()

    expect(store.bot(bot.id)?.projects).toEqual(['Work/Course.md'])
    stop()
  })

  test('archived, its questions no longer count for all, but are not lost', async () => {
    const { store, bot } = await setUp()
    await store.addItem({ bot: bot.id, ...question })

    await store.setArchived(bot, true)

    expect(store.waiting()).toBe(0)
    expect(store.waiting(bot.id)).toBe(1)
  })

  test('deleted, nobody waits for its questions any more', async () => {
    const { vault, store, bot } = await setUp()
    await store.addItem({ bot: bot.id, ...question })
    await store.reload()

    await store.remove(bot)

    expect(store.bots).toEqual([])
    expect(vault.text(vault.only(ITEMS))).toContain('status: canceled')
  })
})

describe('its schedules', () => {
  const JOBS = `${BOTS}/Bot 1/schedules`
  const old = { ...DEFAULT_BOT_SCHEDULE, patrol: { on: false, days: [1], times: ['07:30'] } }

  /** As a plugin of before made it: the schedules are in bot.json. */
  async function setUpOld() {
    const made = await setUp()
    for (const job of made.bot.jobs) await made.vault.app.fileManager.trashFile(made.vault.app.vault.getAbstractFileByPath(job.path!)!)
    const settings = { ...settingsOf(made.vault, 'Bot 1'), schemaVersion: 1, schedule: old }
    made.vault.write(`${BOTS}/Bot 1/bot.json`, JSON.stringify(settings))
    await made.store.reload()
    return { ...made, bot: made.store.bot(made.bot.id)! }
  }

  test('those of bot.json are only read, until they become notes on the computer the Bots work on', async () => {
    const { vault, store, bot } = await setUpOld()
    expect(bot.jobs[0]).toMatchObject({ id: 'patrol', ...old.patrol, path: null })
    expect([...vault.texts.keys()].filter((path) => path.startsWith(JOBS))).toEqual([])

    await store.settleJobs(bot.id)
    await store.settleJobs(bot.id)

    const { jobs } = store.bot(bot.id)!
    expect(jobs.map(({ id }) => id)).toEqual(['patrol', 'meeting', 'memory'])
    expect(jobs[0]).toMatchObject({ ...old.patrol, path: `${JOBS}/${jobs[0].name}.md` })
    expect(jobs[2].kind).toBe('memory')
    // A plugin of before goes on reading its own.
    expect(settingsOf(vault, 'Bot 1')).toMatchObject({ schemaVersion: 2, schedule: old })
  })

  test('changed by hand before that, they become notes too', async () => {
    const { store, bot } = await setUpOld()
    await store.changeJob(bot, bot.jobs[0], { on: true })
    expect(store.bot(bot.id)?.jobs.map(({ on }) => on)).toEqual([true, true, false])
  })

  test('one is added, given another name and deleted, and what else its note says stays', async () => {
    const { vault, store, bot } = await setUp()
    const input = { name: 'Friday', prompt: 'Write what was done.', on: true, days: [5], times: ['17:00'] }
    await store.addJob(bot, input)
    await expect(store.addJob(bot, { ...input, name: 'friday' })).rejects.toBeInstanceOf(JobNameTakenError)
    const added = store.bot(bot.id)!.jobs[2]
    expect(added).toMatchObject({ ...input, kind: 'look', problem: null })
    expect(vault.text(`${JOBS}/Friday.md`)).toContain('days:\n  - fri\n')

    vault.write(`${JOBS}/Friday.md`, vault.text(`${JOBS}/Friday.md`).replace('enabled: true', 'enabled: true\ntags: mine'))
    await expect(store.changeJob(bot, added, { name: added.name, prompt: '' })).resolves.toBeUndefined()
    await expect(store.changeJob(bot, added, { name: bot.jobs[0].name })).rejects.toBeInstanceOf(JobNameTakenError)
    await store.changeJob(bot, added, { name: 'Weekend', days: [6], prompt: 'Rest.' })
    expect(vault.text(`${JOBS}/Weekend.md`)).toContain('tags: mine')
    expect(store.bot(bot.id)!.jobs[2]).toMatchObject({ id: added.id, name: 'Weekend', days: [6], prompt: 'Rest.' })

    await store.removeJob(bot, store.bot(bot.id)!.jobs[0])
    await store.settleJobs(bot.id)
    expect(store.bot(bot.id)!.jobs.map(({ id }) => id)).toEqual(['memory', added.id])
  })

  test('one that changed elsewhere while its dialog was open keeps that, unless it was edited there too', async () => {
    const { vault, store, bot } = await setUp()
    await store.addJob(bot, { name: 'Friday', prompt: 'Write what was done.', on: true, days: [5], times: ['17:00'] })
    const shown = store.bot(bot.id)!.jobs[2]
    const asShown = { name: shown.name, prompt: shown.prompt, days: shown.days, times: shown.times }
    vault.write(`${JOBS}/Friday.md`, vault.text(`${JOBS}/Friday.md`).replace('Write what was done.', 'Write it short.'))
    const changed = vault.text(`${JOBS}/Friday.md`)

    await expect(store.changeJob(bot, shown, { ...asShown, days: [6], prompt: 'Write it long.' }, true)).rejects.toBeInstanceOf(ChangedElsewhereError)
    expect(vault.text(`${JOBS}/Friday.md`)).toBe(changed)

    await store.changeJob(bot, shown, { ...asShown, days: [6] }, true)
    expect(store.bot(bot.id)!.jobs[2]).toMatchObject({ days: [6], prompt: 'Write it short.' })
  })

  test('one written by hand gets its id; a copy and one without a time are not run', async () => {
    const { vault, store, bot } = await setUp()
    vault.add(`${JOBS}/By hand.md`, '---\nenabled: true\ndays: [Monday, fri]\ntimes: "8:05"\n---\nLook at the mail.\n')
    vault.add(`${JOBS}/Later.md`, 'Only words so far')
    vault.add(`${JOBS}/${bot.jobs[0].name} 1.md`, vault.text(bot.jobs[0].path!))
    await store.reload()
    await store.settleJobs(bot.id)

    const of = (name: string) => store.bot(bot.id)!.jobs.find((job) => job.name === name)!
    expect(of('By hand')).toMatchObject({ on: true, days: [1, 5], times: ['08:05'], prompt: 'Look at the mail.', problem: null })
    expect(of('By hand').id).toMatch(/^job-/)
    expect(of('Later')).toMatchObject({ id: '', prompt: 'Only words so far', problem: 'times' })
    expect(vault.text(`${JOBS}/Later.md`)).toBe('Only words so far')
    expect(of(`${bot.jobs[0].name} 1`).problem).toBe('sameId')
    expect(of(bot.jobs[0].name).problem).toBeNull()
  })

  test('what was agreed on in a chat is done at once', async () => {
    const { store, bot } = await setUp()
    const [patrol, memory] = bot.jobs
    const after = { name: patrol.name, prompt: 'Look.', on: true, days: [2], times: ['10:00'] }
    await store.applyJobChanges(bot, [
      { id: memory.id, before: memory, after: null },
      { id: patrol.id, before: patrol, after },
      { id: null, before: null, after },
    ])
    expect(store.bot(bot.id)!.jobs.map(({ name }) => name)).toEqual([patrol.name, `${patrol.name} 2`])
    expect(store.bot(bot.id)!.jobs[0]).toMatchObject(after)
  })
})

describe('what a Bot asks and offers', () => {
  test('replies survive reopening and a late duplicate cannot finish a follow-up', async () => {
    const { vault, store, bot } = await setUp()
    await store.addItem({ bot: bot.id, ...question })
    await store.reload()
    const [{ itemId }] = store.items(bot.id)

    await store.answer(itemId, 'This week')
    expect(store.item(itemId)).toMatchObject({ ...question, status: 'in_progress', answer: 'This week', answeredVia: 'ui' })

    const first = store.item(itemId)!.exchanges[0]
    await store.answer(itemId, 'Next week')
    const second = store.item(itemId)!.exchanges[1]
    await store.received(itemId, { exchangeId: first.id, reply: 'First.' })
    await store.received(itemId, { exchangeId: first.id, reply: 'Duplicate.' })
    expect(store.item(itemId)).toMatchObject({ status: 'in_progress', answer: 'Next week' })
    await store.received(itemId, { exchangeId: second.id, reply: 'Second.' })
    const reopened = new BotStore(vault.app, vault.paths)
    await reopened.reload()
    expect(reopened.item(itemId)?.exchanges).toMatchObject([
      { answer: 'This week', reply: 'First.', pending: false },
      { answer: 'Next week', reply: 'Second.', pending: false },
    ])
    await store.cancel(itemId)
    expect(store.item(itemId)).toMatchObject({ status: 'done', answer: 'Next week' })
    expect(vault.text(vault.only(ITEMS))).toMatch(/\n---\nNothing has moved since 12\/15\.\n$/)
  })

  test('an old answer has no invented reply from a combined run and is not sent again', async () => {
    const { vault, store, bot } = await setUp()
    await store.addItem({ bot: bot.id, ...question })
    const path = vault.only(ITEMS)
    const note = readNoteParts(vault.text(path))!
    Object.assign(note.fields, { status: 'done', answer: 'This week', answeredVia: 'cli' })
    vault.write(path, writeNoteParts(note))
    const runId = await store.addRun(bot, { kind: 'answer', status: 'running', skipped: null })
    await store.endRun(bot, runId, { status: 'done', text: 'First reply. Another reply.' })
    const [{ itemId }] = store.items(bot.id)
    await store.answer(itemId, 'Instead, Friday')
    expect(store.item(itemId)?.exchanges).toMatchObject([
      { answer: 'This week', reply: null, pending: false, answeredVia: 'cli' },
      { answer: 'Instead, Friday', reply: null, pending: true },
    ])
    expect(vault.text(path)).not.toContain('First reply')
  })

  test('a suggestion that was dismissed is remembered', async () => {
    const { store, bot } = await setUp()
    await store.addSuggestion(bot, { title: 'Collect three voices', project: COURSE, reason: 'The page has none.' })
    await store.reload()
    const [{ suggestionId }] = store.suggestions(bot.id)

    await store.setSuggestion(bot, suggestionId, 'dismissed')

    expect(store.suggestions(bot.id)).toMatchObject([{ title: 'Collect three voices', project: COURSE, status: 'dismissed' }])
  })

  test('a run is there while it goes on, with what came of it afterwards', async () => {
    const { store, bot } = await setUp()

    const runId = await store.addRun(bot, { kind: 'patrol', status: 'running', skipped: null })
    expect(store.runs(bot.id)).toMatchObject([{ runId, status: 'running', endedAt: null }])
    await store.endRun(bot, runId, { status: 'done', text: '', cards: 2 })

    expect(store.runs(bot.id)).toMatchObject([{ runId, kind: 'patrol', status: 'done', cards: 2, suggestions: 0 }])
  })
})

describe('what can go wrong around the notes', () => {
  const ROOM = `${BOTS}/Bot 1`

  test('a Bot that could not be made leaves its name free', async () => {
    const { vault, store } = await setUp()
    const create = vault.app.vault.create.bind(vault.app.vault)
    jest.spyOn(vault.app.vault, 'create').mockImplementation(async (path, text) => {
      if (path.endsWith('bot.json')) throw new Error('disk full')
      return create(path, text)
    })
    await expect(store.create('Helper', 'all')).rejects.toThrow('disk full')
    jest.restoreAllMocks()

    expect((await store.create('Helper', 'all')).name).toBe('Helper')
  })

  test('a note that cannot be read is left out, and the others are shown', async () => {
    const { vault, store, bot } = await setUp()
    await store.addItem({ bot: bot.id, ...question })
    const lost = vault.add(`${ITEMS}/c-lost.md`, '---\nkind: card\n---\n')
    const read = vault.app.vault.read.bind(vault.app.vault)
    jest.spyOn(vault.app.vault, 'read').mockImplementation(async (file) => {
      if (file === lost) throw new Error('not downloaded')
      return read(file)
    })
    jest.spyOn(console, 'error').mockImplementation(() => undefined)

    await store.reload()

    expect(store.items(bot.id)).toHaveLength(1)
    jest.restoreAllMocks()
  })

  test('fields that cannot be read are not written over', async () => {
    const { vault, store, bot } = await setUp()
    const runId = await store.addRun(bot, { kind: 'patrol', status: 'running', skipped: null })
    const half = '---\nkind: "patrol\n---\n'
    vault.write(`${ROOM}/runs/${runId}.md`, half)

    await store.endRun(bot, runId, { status: 'done', text: 'Looked' })

    expect(vault.text(`${ROOM}/runs/${runId}.md`)).toBe(half)
  })

  test('questions and suggestions go on with a renamed project', async () => {
    const { vault, store, bot } = await setUp()
    vault.add(COURSE, '')
    await store.addItem({ bot: bot.id, ...question })
    await store.addSuggestion(bot, { title: 'Collect three voices', project: COURSE, reason: '' })
    await store.reload()
    const stop = store.watch()

    vault.rename('Projects', 'Work')
    await new Promise((resolve) => setTimeout(resolve, 20))
    await store.reload()
    stop()

    expect(store.bot(bot.id)?.projects).toEqual(['Work/Course.md'])
    expect(store.items(bot.id)[0].dedupeKey).toBe('stalled:Work/Course.md')
    expect(store.suggestions(bot.id)[0].project).toBe('Work/Course.md')
  })

  test('what was typed goes into the room as it is named now, and nowhere once the Bot is gone', async () => {
    const { vault, store, bot } = await setUp()
    await store.rename(bot, 'Manager')

    expect(await store.saveTyped(bot.id, 'MEMORY.md', 'Mornings are best', '')).toBe(`${BOTS}/Manager/MEMORY.md`)
    expect(vault.text(`${BOTS}/Manager/MEMORY.md`)).toBe('Mornings are best')
    await store.remove(store.bot(bot.id)!)
    expect(await store.saveTyped(bot.id, 'MEMORY.md', 'Evenings', 'Mornings are best')).toBeNull()
    expect([...vault.texts.keys()].filter((path) => path.startsWith(BOTS))).toEqual([])
  })

  test('what was typed is not saved over a note that changed meanwhile, nor beside it', async () => {
    const { vault, store, bot } = await setUp()
    vault.write(`${ROOM}/MEMORY.md`, 'From the phone')
    const notes = [...vault.texts.keys()]

    await expect(store.saveTyped(bot.id, 'MEMORY.md', 'From here', '')).rejects.toBeInstanceOf(ChangedElsewhereError)

    expect(vault.text(`${ROOM}/MEMORY.md`)).toBe('From the phone')
    expect([...vault.texts.keys()]).toEqual(notes)
  })
})

test('a computer using the old format can complete the current answer without leaving it queued', async () => {
  const { vault, store, bot } = await setUp()
  await store.addItem({ bot: bot.id, ...question })
  await store.reload()
  const [{ itemId }] = store.items(bot.id)
  await store.answer(itemId, 'Next week')
  const path = vault.only(ITEMS)
  vault.write(path, vault.text(path).replace('status: in_progress', 'status: done'))
  await store.reload()
  expect(store.item(itemId)?.exchanges[0].pending).toBe(false)
  await store.answer(itemId, 'Friday')
  expect(store.item(itemId)?.exchanges.filter((entry) => entry.pending).map((entry) => entry.answer)).toEqual(['Friday'])
})

test('dismissing a follow-up keeps the completed conversation and ignores the withdrawn reply', async () => {
  const { store, bot } = await setUp()
  await store.addItem({ bot: bot.id, ...question })
  await store.reload()
  const [{ itemId }] = store.items(bot.id)
  await store.answer(itemId, 'Next week')
  await store.received(itemId, { exchangeId: store.item(itemId)!.exchanges[0].id, reply: 'All set.' })
  await store.answer(itemId, 'Tomorrow')
  const withdrawn = store.item(itemId)!.exchanges[1].id
  await store.cancel(itemId)
  expect(store.item(itemId)).toMatchObject({ status: 'done', answer: 'Next week', exchanges: [{ reply: 'All set.' }] })
  await store.answer(itemId, 'Friday')
  await store.received(itemId, { exchangeId: withdrawn, reply: 'Too late.' })
  expect(store.item(itemId)).toMatchObject({ status: 'in_progress', exchanges: [{ reply: 'All set.' }, { answer: 'Friday', reply: null }] })
})
