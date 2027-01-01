import { type App } from 'obsidian'
import { setSkipPermissionsAllowedOnThisDevice } from '@/features/ai-task/services/AiSkipPermissionsConsent'
import { BotStore } from '@/features/bot/BotStore'
import { allowSkipPermissions, maySkipPermissions } from '@/features/bot/botSkipConsent'
import type { ScheduledTaskLiveState, ScheduledWaitingItem } from '@/features/bot/botTaskRun'
import type { Bot, BotJob, BotRun } from '@/features/bot/botTypes'
import { BotHome, type BotHomeHost } from '@/features/bot/ui/BotHome'
import { BotView } from '@/features/bot/ui/BotView'
import { createScreenButtons } from '@/ui/navigation/screenButtons'
import { setObsidianLanguage } from '@tests/utils/locale'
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

afterEach(() => {
  setObsidianLanguage('en')
  document.body.replaceChildren()
})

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
      app, store, runner: { host: 'elsewhere', waitingTasks: () => [], taskState: () => null }, goals: () => [], goalOf: () => null,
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

/** A Bot with its patrol and one schedule that does the work, and what the runner would tell of that. */
async function homeWithTask(task: Partial<BotJob> = {}) {
  const { app, store } = await setup()
  const { id: botId } = await store.create('Course', [])
  const bot = () => store.bot(botId)!
  const job = await store.addJob(bot(), {
    name: 'Cleanup', prompt: 'Close what is finished.', on: true, days: [1, 2, 3, 4, 5], times: ['09:00'],
    kind: 'ai-task', aiHost: 'claude', aiPermission: 'auto', ...task,
  })
  let state: ScheduledTaskLiveState | null = null
  const waitingTasks = (of?: string): ScheduledWaitingItem[] =>
    state?.status === 'waiting' && (of === undefined || of === botId)
      ? [{ botId, jobId: job.id, jobName: job.name, chatRunId: state.chatRunId!, detail: state.detail }]
      : []
  const runner = {
    host: 'here', canRun: true, isAtWork: () => false, lowQuota: () => null, run: jest.fn(),
    taskState: (of: string, jobId: string) => (of === botId && jobId === job.id ? state : null),
    waitingTasks,
    waitingCount: (of?: string) => store.waiting(of) + waitingTasks(of).length,
  }
  const openChat = jest.fn()
  const el = document.body.createDiv()
  const home = new BotHome(el, { app, store, runner, goals: () => [], goalOf: () => null, openChat } as unknown as BotHomeHost)
  const draw = () => home.draw(bot())
  store.onChange(draw)
  draw()
  const find = <T extends HTMLElement = HTMLElement>(selector: string) => el.querySelector<T>(selector)
  return {
    app, store, bot, job, runner, openChat, el, find, draw,
    /** What the task is at from now on. */
    at: (next: ScheduledTaskLiveState | null) => {
      state = next
      store.tell()
    },
    addRun: (run: Partial<BotRun> & Pick<BotRun, 'status'>, when?: Date) =>
      store.addRun(bot(), { kind: job.id, name: job.name, skipped: null, aiTask: true, ...run }, when),
    row: () => find(`[data-job="${job.id}"]`)!,
    run: () => find('.bot-run')!,
    openLink: () => find<HTMLButtonElement>('.bot-run__open'),
  }
}

describe('a schedule that does the work, on the home screen', () => {
  test('its row says how it runs and with which permission, and a schedule that looks is drawn as before', async () => {
    setObsidianLanguage('ja')
    const { app, store, bot, job, row, find, draw } = await homeWithTask()
    expect(row().querySelector('.bot-row__name [data-icon="play"]')).not.toBeNull()
    expect(row().querySelector('.bot-row__name')!.textContent).toBe('Cleanup')
    expect(row().querySelector('.bot-row__how')!.textContent).toBe('作業まで実行 · Claude · オートモード')
    expect(row().querySelector('.bot-row__state')).toBeNull()

    const patrol = find('[data-job="patrol"]')!
    expect(patrol.className).toBe('bot-section__row bot-row')
    expect(Array.from(patrol.querySelector('.bot-row__text')!.children, (el) => el.className)).toEqual(['bot-row__name', 'bot-row__when'])
    expect(patrol.querySelector('[data-icon="play"]')).toBeNull()

    // What the note wants is not what it runs with until it was allowed here.
    await store.changeJob(bot(), job, { aiPermission: 'skip-permissions', aiHost: 'codex' })
    expect(row().querySelector('.bot-row__how')!.textContent).toMatch(/^作業まで実行 · Codex.* · オートモード$/)
    allowSkipPermissions(app, bot().id, bot().jobs.find(({ id }) => id === job.id)!)
    draw()
    expect(row().querySelector('.bot-row__how')!.textContent).toMatch(/ · 権限スキップ$/)
  })

  test('its row follows what it is at, and it is not started twice from the menu', async () => {
    const { at, row } = await homeWithTask()
    const runNow = () => {
      row().querySelector<HTMLElement>('button[aria-label="More"]')!.click()
      return mockMenu.rows.find(({ title }) => title === 'Run now')!
    }
    expect(runNow().disabled).toBe(false)
    at({ status: 'running', chatRunId: 'chat-1', detail: '' })
    expect(row().querySelector('.bot-row__state.is-running')!.textContent).toBe('Running')
    expect(runNow().disabled).toBe(true)
    at({ status: 'waiting', chatRunId: 'chat-1', detail: 'Close a task' })
    expect(row().querySelector('.bot-row__state.is-waiting')!.textContent).toBe('Needs permission')
    at(null)
    expect(row().querySelector('.bot-row__state')).toBeNull()
  })

  test('one that waits is counted and opens its chat until it is answered', async () => {
    const { at, find, el, openChat, store, bot, runner } = await homeWithTask()
    await store.addItem({ bot: bot().id, question: 'Continue?', options: [], reason: '', dedupeKey: 'course' })
    await store.reload()
    const count = () => find('[data-section="items"] .bot-section__fold > span:nth-child(2)')!.textContent
    expect(count()).toBe('1')
    at({ status: 'waiting', chatRunId: 'chat-1', detail: 'Close a task' })
    const waiting = () => find<HTMLButtonElement>('[data-section="items"] [data-chat="chat-1"]')
    expect(waiting()!.textContent).toBe('“Cleanup” is waiting for your permission: Close a task')
    expect(count()).toBe('2')
    expect(count()).toBe(String(runner.waitingCount(bot().id)))
    waiting()!.click()
    expect(openChat).toHaveBeenCalledWith('chat-1')
    // The question above it stays what it was.
    expect(el.querySelectorAll('[data-section="items"] [data-item]')).toHaveLength(1)

    at({ status: 'waiting', chatRunId: 'chat-1', detail: '' })
    expect(waiting()!.textContent).toBe('“Cleanup” is waiting for your answer')
    at({ status: 'running', chatRunId: 'chat-1', detail: '' })
    expect(waiting()).toBeNull()
    expect(count()).toBe('1')
  })

  test('the last run says what came of it and opens its chat', async () => {
    const { store, bot, at, addRun, run, openLink, openChat } = await homeWithTask()
    const id = await addRun({ status: 'running' })
    at({ status: 'running', chatRunId: null, detail: '' })
    expect(run().querySelector('.bot-run__text')!.textContent).toBe('Running')
    expect(openLink()).toBeNull()

    await store.setRunChat(bot(), id, 'chat-1')
    at({ status: 'waiting', chatRunId: 'chat-1', detail: 'Close a task' })
    expect(run().className).toContain('is-waiting')
    expect(run().querySelector('.bot-run__text')!.textContent).toBe('Needs permission')

    at(null)
    await store.endRun(bot(), id, { status: 'done', text: 'Closed two tasks.' })
    expect(run().querySelector('[data-icon="check"]')).not.toBeNull()
    expect(run().querySelector('.bot-run__head')!.textContent).toMatch(/^Today \d+:\d\d Cleanup$/)
    expect(run().querySelector('.bot-run__text')!.textContent).toBe('Closed two tasks.')
    expect(openLink()!.textContent).toBe('Open the chat ›')
    openLink()!.click()
    expect(openChat).toHaveBeenCalledWith('chat-1')

    await store.endRun(bot(), id, { status: 'failed', text: '' })
    expect(run().querySelector('[data-icon="circle-alert"]')).not.toBeNull()
    expect(run().querySelector('.bot-run__text')!.textContent).toBe('Stopped halfway')
  })

  test('a run that was skipped says why, and opens the chat that was in its way', async () => {
    setObsidianLanguage('ja')
    const { at, addRun, run, openLink, openChat } = await homeWithTask()
    const hour = (hours: number) => new Date(new Date().setHours(hours, 0, 0, 0))
    at({ status: 'running', chatRunId: 'chat-1', detail: '' })
    await addRun({ status: 'skipped', skipped: 'busy', chatRunId: 'chat-1' }, hour(1))
    expect(run().querySelector('[data-icon="circle-alert"]')).not.toBeNull()
    expect(run().querySelector('.bot-run__text')!.textContent).toBe('前の回がまだ動いていたので、始めませんでした')
    expect(openLink()!.textContent).toBe('動いている会話を開く ›')
    openLink()!.click()
    expect(openChat).toHaveBeenCalledWith('chat-1')
    // It ended since.
    at(null)
    expect(openLink()!.textContent).toBe('会話を開く ›')

    await addRun({ status: 'skipped', skipped: 'closed' }, hour(2))
    expect(run().querySelector('.bot-run__text')!.textContent).toBe('1時間より遅れたので、始めませんでした')
    expect(openLink()).toBeNull()
  })

  test('a run of a schedule that looks is drawn as before', async () => {
    const { addRun, run } = await homeWithTask()
    await addRun({ kind: 'patrol', name: 'Patrol', status: 'skipped', skipped: 'closed', aiTask: undefined })
    expect(run().className).toBe('bot-section__row bot-run is-skipped')
    expect(Array.from(run().children, (el) => el.tagName)).toEqual(['SPAN', 'SPAN'])
    expect(run().querySelector('[data-icon="circle-minus"]')).not.toBeNull()
    expect(run().textContent).toMatch(/ Patrol · Did not run, Obsidian was closed$/)
  })

  test('the keyboard stays on its button while a task at work draws the screen again', async () => {
    const { at, find, el, row } = await homeWithTask()
    row().querySelector<HTMLElement>('button[aria-label="More"]')!.focus()
    at({ status: 'waiting', chatRunId: 'chat-1', detail: '' })
    expect(document.activeElement).toBe(row().querySelector('button[aria-label="More"]'))
    find('[data-chat="chat-1"]')!.focus()
    at({ status: 'waiting', chatRunId: 'chat-1', detail: 'Close a task' })
    expect(document.activeElement).toBe(find('[data-chat="chat-1"]'))
    // Answered: what it was on is gone, and the screen still hears the keys.
    at(null)
    expect(document.activeElement).toBe(el)
  })

  test('every count agrees, and a chat that cannot be opened is told', async () => {
    const { app, store, bot, runner, at } = await homeWithTask()
    at({ status: 'waiting', chatRunId: 'chat-1', detail: '' })
    const service = { store, runner, chats: { canOpen: false } }
    const plugin = { app, settings: { aiTaskEnabled: true }, licenseManager: { isActive: () => true }, bots: service }
    const view = new BotView({ app } as never, plugin as never, service as never, jest.fn())
    const rows = document.body.createDiv()
    const main = document.body.createDiv()
    const list = main.createDiv({ cls: 'bot-view__open-list' })
    const listBadge = list.createSpan({ cls: 'bot-badge' })
    const sideButton = document.body.createDiv()
    const sideBadge = sideButton.createSpan({ cls: 'bot-badge' })
    const openBotRun = jest.fn<boolean, [string]>().mockReturnValue(false)
    Object.assign(view, { app, rowsEl: rows, mainEl: main, sideButton, isWide: false, chat: { openBotRun } })
    view['botRow'](rows, bot(), false)
    view['drawWaiting']()
    view['built'] = `bot:${bot().id}:${bot().createdAt}:${bot().room}:false`
    view['drawMain']()
    const buttons = createScreenButtons(document.body, plugin as never, 'today', () => undefined)
    const badges = [rows.querySelector('.bot-badge'), listBadge, sideBadge, buttons.querySelector('.bot-badge')]
    expect(badges.map((badge) => badge?.textContent)).toEqual(['1', '1', '1', '1'])

    const obsidian = jest.requireMock<{ Notice: jest.Mock }>('obsidian')
    obsidian.Notice.mockClear()
    view['openChat']('gone')
    expect(openBotRun).toHaveBeenCalledWith('gone')
    expect(obsidian.Notice).toHaveBeenCalledWith('This chat cannot be opened here. It was deleted, or it is on another computer.')

    // Narrow, the column is over the chat: it goes away for it.
    Object.assign(view, { isDrawerOpen: true })
    openBotRun.mockReturnValue(true)
    view['openChat']('chat-1')
    expect(view['isDrawerOpen']).toBe(false)
  })
})
