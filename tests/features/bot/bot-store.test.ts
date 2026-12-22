import { BotNameTakenError, BotStore } from '@/features/bot/BotStore'
import { DEFAULT_BOT_SCHEDULE } from '@/features/bot/botSchedule'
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
    expect(bot).toMatchObject({ name: 'Bot 1', projects: [COURSE], archived: false, schedule: DEFAULT_BOT_SCHEDULE })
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

    await store.setJob(bot, 'memory', { ...bot.schedule.memory, on: true })

    expect(settingsOf(vault, 'Bot 1')).toMatchObject({ later: 'kept', schedule: { memory: { on: true }, patrol: { on: true } } })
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

describe('what a Bot asks and offers', () => {
  test('a question is answered once, taken once, and then stays as it is', async () => {
    const { vault, store, bot } = await setUp()
    await store.addItem({ bot: bot.id, ...question })
    await store.reload()
    const [{ itemId }] = store.items(bot.id)

    await store.answer(itemId, 'This week')
    await store.answer(itemId, 'Next week')
    expect(store.item(itemId)).toMatchObject({ ...question, status: 'in_progress', answer: 'This week', answeredVia: 'ui' })

    await store.received(itemId)
    await store.cancel(itemId)
    expect(store.item(itemId)).toMatchObject({ status: 'done', answer: 'This week' })
    expect(vault.text(vault.only(ITEMS))).toMatch(/\n---\nNothing has moved since 12\/15\.\n$/)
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

  test('what was typed goes beside a note that changed meanwhile', async () => {
    const { vault, store, bot } = await setUp()
    vault.write(`${ROOM}/MEMORY.md`, 'From the phone')

    const path = await store.saveTyped(bot.id, 'MEMORY.md', 'From here', '')

    expect(path).toMatch(/\/MEMORY \(\d{4}-\d\d-\d\d \d{4}\)\.md$/)
    expect(vault.text(path!)).toBe('From here')
    expect(vault.text(`${ROOM}/MEMORY.md`)).toBe('From the phone')
  })
})
