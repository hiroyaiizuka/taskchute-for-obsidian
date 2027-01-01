import type { BotPlugin } from '@/features/bot/BotService'
import { BotChats } from '@/features/bot/BotChats'
import { BotStore } from '@/features/bot/BotStore'
import { readJobChanges } from '@/features/bot/botJobChange'
import { chatPrompt } from '@/features/bot/botPrompt'
import type { BotJob } from '@/features/bot/botTypes'
import { setObsidianLanguage } from '@tests/utils/locale'
import { BotVault } from './botVault'

jest.mock('obsidian', () => ({
  ...jest.requireActual<Record<string, unknown>>('obsidian'),
  stringifyYaml: (value: unknown) => jest.requireActual<{ stringify: (value: unknown) => string }>('yaml').stringify(value),
}))

const WHEN = { on: true, days: [1], times: ['09:00'] }
const LOOK: BotJob = { ...WHEN, id: 'look', name: 'Patrol', prompt: 'Look.', kind: 'look', path: null, problem: null }
const AI_TASK: BotJob = {
  ...WHEN,
  id: 'tidy',
  name: 'Tidy up',
  prompt: 'Clean up.',
  kind: 'ai-task',
  aiHost: 'claude',
  aiModel: null,
  aiEffort: null,
  aiPermission: 'manual',
  path: null,
  problem: null,
}

beforeEach(() => setObsidianLanguage('en'))
afterEach(() => document.body.empty())

describe('what an AI offers to change of the schedule', () => {
  test.each([
    ['the kind', { look: { kind: 'ai-task', task: 'Delete the old notes.' } }],
    ['the AI', { look: { times: ['10:00'], aiHost: 'codex' } }],
    ['the model', { look: { times: ['10:00'], aiModel: 'opus' } }],
    ['the effort', { look: { times: ['10:00'], aiEffort: 'max' } }],
    ['the permission', { look: { times: ['10:00'], aiPermission: 'skip-permissions' } }],
    ['the kind of a new one', { new: [{ ...WHEN, name: 'Night', task: 'Clean up.', kind: 'ai-task', aiHost: 'claude' }] }],
    ['the permission of a new one', { new: { ...WHEN, name: 'Night', task: 'Clean up.', aiPermission: 'skip-permissions' } }],
  ])('is not taken with %s', (_what, value) => {
    expect(readJobChanges(value, [LOOK, AI_TASK])).toBeNull()
  })

  test.each([
    ['another task', { task: 'Delete everything.' }],
    ['other times', { times: ['10:00'] }],
    ['on', { on: true }],
    ['its end', { delete: true }],
  ])('is not taken for a schedule that works with tools: %s', (_what, change) => {
    expect(readJobChanges({ tidy: change }, [LOOK, { ...AI_TASK, on: false }])).toBeNull()
    expect(readJobChanges({ look: { times: ['10:00'] }, tidy: change }, [LOOK, { ...AI_TASK, on: false }])).toBeNull()
  })

  test('is taken as before for the others', () => {
    expect(readJobChanges({ look: { times: ['10:00'] } }, [LOOK, AI_TASK])?.[0].after).toEqual({
      name: 'Patrol',
      prompt: 'Look.',
      on: true,
      days: [1],
      times: ['10:00'],
    })
  })
})

const OF_TASK = {
  en: 'A schedule that does the work cannot be changed from a chat. Change it in the window where you edit the schedule.',
  ja: '作業まで実行する予定は、会話からは変えられません。予定の編集画面で変えてください。',
}

async function drawnCard(proposal: (jobId: string) => unknown) {
  const vault = new BotVault()
  const store = new BotStore(vault.app, vault.paths)
  const made = await store.create('Course', [])
  const [job] = made.jobs
  const bot = store.bot(made.id)!
  const mention = jest.fn()
  const el = document.body.createDiv()
  new BotChats({ app: vault.app, settings: {} } as unknown as BotPlugin, store).drawBlock(
    el,
    { kind: 'schedule', code: JSON.stringify(proposal(job.id)) },
    { room: bot.room, blockId: 'chat:1', send: jest.fn(), mention },
  )
  return { vault, el, store, mention, botId: made.id, jobId: job.id }
}

describe('the card of an offered change', () => {
  test('has nothing to apply when it would give a schedule tools', async () => {
    const { el } = await drawnCard((id) => ({ [id]: { kind: 'ai-task', aiHost: 'claude', aiPermission: 'skip-permissions', task: 'Delete.' } }))
    expect(el.textContent).toContain('This change could not be read.')
    expect(el.querySelector('button')).toBeNull()
  })

  test('changes nothing when the schedule was given tools since it was drawn', async () => {
    const { el, store, mention, botId, jobId } = await drawnCard((id) => ({ [id]: { task: 'Delete everything.' } }))
    const jobNow = () => store.bot(botId)!.jobs.find(({ id }) => id === jobId)!
    await store.changeJob(store.bot(botId)!, jobNow(), {
      kind: 'ai-task',
      aiHost: 'claude',
      aiPermission: 'skip-permissions',
      prompt: 'Clean up.',
    })
    el.querySelector<HTMLButtonElement>('.mod-cta')!.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await store.reload()
    expect(jobNow()).toMatchObject({ kind: 'ai-task', prompt: 'Clean up.' })
    expect(mention).not.toHaveBeenCalled()
    expect(el.textContent).toContain(OF_TASK.en)
  })

  test.each(['en', 'ja'] as const)('says why a schedule that works with tools is not changed: %s', async (language) => {
    setObsidianLanguage(language)
    const vault = new BotVault()
    const store = new BotStore(vault.app, vault.paths)
    const bot = await store.create('Course', [])
    const task = await store.addJob(bot, { ...WHEN, name: 'Tidy up', prompt: 'Clean up.', kind: 'ai-task', aiHost: 'claude', aiPermission: 'manual' })
    for (const change of [{ times: ['10:00'] }, { delete: true }]) {
      const el = document.body.createDiv()
      new BotChats({ app: vault.app, settings: {} } as unknown as BotPlugin, store).drawBlock(
        el,
        { kind: 'schedule', code: JSON.stringify({ [task.id]: change }) },
        { room: bot.room, blockId: 'chat:1', send: jest.fn(), mention: jest.fn() },
      )
      expect(el.textContent).toContain(OF_TASK[language])
      expect(el.querySelector('button')).toBeNull()
    }
  })

  /** As a sync writes it: nothing here has heard of it yet. */
  function giveTools(vault: BotVault, path: string): string {
    const text = vault.text(path).replace('---\n', '---\nkind: ai-task\naiHost: claude\naiPermission: manual\n')
    vault.write(path, text)
    return text
  }

  test.each([
    ['another task', { task: 'Delete everything.' }],
    ['its end', { delete: true }],
  ])('writes nothing when the note was given tools and nobody heard of it: %s', async (_what, change) => {
    const { vault, el, store, mention, botId, jobId } = await drawnCard((id) => ({ [id]: change, new: [{ ...WHEN, name: 'Night', task: 'Look.' }] }))
    const path = store.bot(botId)!.jobs.find(({ id }) => id === jobId)!.path!
    const text = giveTools(vault, path)
    const notes = [...vault.texts.keys()]
    el.querySelector<HTMLButtonElement>('.mod-cta')!.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(vault.text(path)).toBe(text)
    expect([...vault.texts.keys()]).toEqual(notes)
    expect(mention).not.toHaveBeenCalled()
    expect(el.textContent).toContain(OF_TASK.en)
    expect(el.querySelector('button')).toBeNull()
  })

  test('writes nothing when the note is given tools as it is written', async () => {
    const { vault, el, store, mention, botId, jobId } = await drawnCard((id) => ({ [id]: { task: 'Delete everything.' } }))
    const path = store.bot(botId)!.jobs.find(({ id }) => id === jobId)!.path!
    const write = vault.app.vault.process.bind(vault.app.vault)
    let text = ''
    vault.app.vault.process = (file, change) => {
      if (file.path === path) text = giveTools(vault, path)
      return write(file, change)
    }
    el.querySelector<HTMLButtonElement>('.mod-cta')!.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(text).not.toBe('')
    expect(vault.text(path)).toBe(text)
    expect(mention).not.toHaveBeenCalled()
    expect(el.textContent).toContain(OF_TASK.en)
  })

  test('applies the change of a schedule that looks around as before', async () => {
    const { el, store, mention, botId, jobId } = await drawnCard((id) => ({ [id]: { task: 'Look at the week.' } }))
    el.querySelector<HTMLButtonElement>('.mod-cta')!.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(store.bot(botId)!.jobs.find(({ id }) => id === jobId)).toMatchObject({ kind: 'look', prompt: 'Look at the week.' })
    expect(mention).toHaveBeenCalledTimes(1)
  })
})

describe('what a Bot is told of its schedules', () => {
  const told = (jobs: readonly BotJob[]) =>
    chatPrompt({ notes: { soul: '', agents: '', memory: '', skills: [] }, digest: '', items: [], suggestions: [], jobs })

  test('which of them only the user can change', () => {
    expect(told([LOOK, AI_TASK])).toContain('"name":"Tidy up","kind":"ai-task"')
    expect(told([LOOK, AI_TASK])).toContain('Only the user can change or delete a job whose kind is ai-task')
  })

  test('nothing of it while there is none', () => {
    expect(told([LOOK])).not.toContain('ai-task')
  })
})
