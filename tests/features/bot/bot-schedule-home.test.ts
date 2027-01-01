import { type App } from 'obsidian'
import { setSkipPermissionsAllowedOnThisDevice } from '@/features/ai-task/services/AiSkipPermissionsConsent'
import { BotStore } from '@/features/bot/BotStore'
import { maySkipPermissions } from '@/features/bot/botSkipConsent'
import type { Bot } from '@/features/bot/botTypes'
import { BotHome, type BotHomeHost } from '@/features/bot/ui/BotHome'
import { BotVault } from './botVault'

type MenuRow = { title: string; disabled: boolean; click: () => void }
const mockMenu: { rows: MenuRow[] } = { rows: [] }

jest.mock('obsidian', () => ({
  ...jest.requireActual<Record<string, unknown>>('obsidian'),
  Menu: class {
    private readonly rows: MenuRow[] = []
    addItem(build: (item: unknown) => void) {
      const row: MenuRow = { title: '', disabled: false, click: () => undefined }
      const item = {
        setTitle: (title: string) => ((row.title = title), item),
        setDisabled: (disabled: boolean) => ((row.disabled = disabled), item),
        onClick: (click: () => void) => ((row.click = click), item),
        setIcon: () => item,
        setChecked: () => item,
        setWarning: () => item,
      }
      build(item)
      this.rows.push(row)
      return this
    }
    addSeparator() {
      return this
    }
    showAtPosition() {
      mockMenu.rows = this.rows
    }
  },
  stringifyYaml: (value: unknown) => jest.requireActual<{ stringify: (value: unknown) => string }>('yaml').stringify(value),
}))

afterEach(() => document.body.replaceChildren())

async function setup() {
  const vault = new BotVault()
  const storage = new Map<string, unknown>()
  const app = Object.assign(vault.app, {
    loadLocalStorage: (key: string) => storage.get(key) ?? null,
    saveLocalStorage: (key: string, value: unknown) => void storage.set(key, value),
  }) as App
  const store = new BotStore(app, vault.paths)
  Object.assign(app, { plugins: { plugins: { 'taskchute-plus': { settings: { aiTaskEnabled: true }, bots: { store } } } } })
  setSkipPermissionsAllowedOnThisDevice(app, true)

  const open = (bot: Bot) => {
    const el = document.body.createDiv()
    const home = new BotHome(el, {
      app, store, runner: { host: 'elsewhere' }, goals: () => [], goalOf: () => null,
    } as unknown as BotHomeHost)
    home.draw(store.bot(bot.id)!)
    const find = (selector: string) => el.querySelector<HTMLElement>(selector)!
    const add = () => find('.bot-schedule__add').click()
    const edit = (jobName: string) => {
      const row = Array.from(el.querySelectorAll<HTMLElement>('.bot-row')).find((each) => each.textContent?.includes(jobName))!
      row.querySelector<HTMLElement>('button[aria-label="More"]')!.click()
      mockMenu.rows.find(({ title }) => title === 'Edit')!.click()
    }
    return { add, edit }
  }
  return { vault, app, store, open }
}

const modal = () => document.querySelector<HTMLElement>('.bot-job-modal')

/** Fills in the schedule on screen and saves it with skip permissions. */
async function saveWithSkip(name: string, prompt: string): Promise<void> {
  const root = modal()!
  root.querySelector<HTMLInputElement>('input[type="text"]')!.value = name
  root.querySelector<HTMLButtonElement>('[data-way="ai-task"]')!.click()
  const mode = root.querySelector<HTMLSelectElement>('.ai-task-exec-mode')!
  mode.value = 'skip-permissions'
  mode.dispatchEvent(new Event('change'))
  root.querySelector<HTMLTextAreaElement>('textarea')!.value = prompt
  root.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('two bots with a schedule of the same name', () => {
  const skipNote = (id: string | null) =>
    [
      '---', 'schemaVersion: 1', ...(id ? [`id: ${id}`] : []), 'kind: ai-task', 'enabled: true', 'days: [mon]', 'times: [ai 09:00]',
      'aiHost: claude', 'aiPermission: skip-permissions', '---', 'Close what is finished.', '',
    ].join('\n')

  const jobOf = (store: BotStore, bot: Bot) => store.bot(bot.id)!.jobs.find(({ name }) => name === 'Cleanup')!

  test('a new one gets the consent of its own bot, and only that', async () => {
    const { vault, app, store, open } = await setup()
    const first = await store.create('First', [])
    const second = await store.create('Second', [])
    vault.add(`${first.room}/schedules/Cleanup.md`, skipNote('job-first'))
    await store.reload()

    open(second).add()
    await saveWithSkip('Cleanup', 'Close what is finished.')

    expect(modal()).toBeNull()
    expect(maySkipPermissions(app, second.id, jobOf(store, second))).toBe(true)
    expect(maySkipPermissions(app, first.id, jobOf(store, first))).toBe(false)
  })

  test('one that has no id yet leaves the schedule of the other bot without consent', async () => {
    const { vault, app, store, open } = await setup()
    const first = await store.create('First', [])
    const second = await store.create('Second', [])
    vault.add(`${first.room}/schedules/Cleanup.md`, skipNote('job-first'))
    vault.add(`${second.room}/schedules/Cleanup.md`, skipNote(null))
    await store.reload()

    open(second).edit('Cleanup')
    await saveWithSkip('Cleanup', 'Close what is finished.')

    expect(modal()).toBeNull()
    expect(maySkipPermissions(app, first.id, jobOf(store, first))).toBe(false)
    expect(maySkipPermissions(app, second.id, jobOf(store, second))).toBe(false)
  })

  test('a copy that shares an id gives the one it was copied from no consent', async () => {
    const { vault, app, store, open } = await setup()
    const bot = await store.create('First', [])
    vault.add(`${bot.room}/schedules/Cleanup.md`, skipNote('job-first'))
    vault.add(`${bot.room}/schedules/Cleanup copy.md`, skipNote('job-first'))
    await store.reload()

    open(bot).edit('Cleanup copy')
    await saveWithSkip('Cleanup copy', 'Close what is finished.')

    expect(modal()).toBeNull()
    expect(maySkipPermissions(app, bot.id, jobOf(store, bot))).toBe(false)
  })

  test('the AI of the bot is chosen first', async () => {
    const { store, open } = await setup()
    const bot = await store.create('First', [], { host: 'codex' })
    open(bot).add()
    expect(modal()!.querySelector('.ai-task-agent-card.is-selected')?.getAttribute('data-ai-host')).toBe('codex')
  })
})
