/** From the time of a schedule to its chat, with the real runner, chats and screens. */
import { Notice } from 'obsidian'
import { AcpAuthRequiredError } from '@/features/ai-task/acp/AcpClient'
import { BotChats } from '@/features/bot/BotChats'
import { BotRunner } from '@/features/bot/BotRunner'
import type { BotPlugin, BotService } from '@/features/bot/BotService'
import { BotStore } from '@/features/bot/BotStore'
import type { BotJob } from '@/features/bot/botTypes'
import { BotView } from '@/features/bot/ui/BotView'
import { AI_TASK_HOSTS } from '@/features/ai-task/types'
import { createScreenButtons } from '@/ui/navigation/screenButtons'
import { AgentProcess, World } from '@tests/features/ai-task/chatTabs/chatTabsWorld'
import { setObsidianLanguage } from '@tests/utils/locale'
import { BotVault } from './botVault'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeObsidian')>('@tests/features/ai-task/chatTabs/fakeObsidian').fakeObsidian({
    ...jest.requireActual<Record<string, unknown>>('obsidian'),
    Platform: { isDesktop: true, isDesktopApp: true, isMobile: false },
    stringifyYaml: (value: unknown) => jest.requireActual<{ stringify: (value: unknown) => string }>('yaml').stringify(value),
  }),
)
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeShells')>('@tests/features/ai-task/chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeShells')>('@tests/features/ai-task/chatTabs/fakeShells').FakeFitAddon }))
jest.mock('@/features/log/services/ExecutionLogService', () => ({ ExecutionLogService: jest.fn() }))
jest.mock('@/features/bot/botDigest', () => ({ readBotDigest: async () => ({ text: '', targets: new Map() }) }))

const MINUTE = 60_000
/** In the week of Monday the 4th. */
const at = (hours: number, minutes: number, day = 4) => new Date(2027, 0, day, hours, minutes)

let world: World
let leave: (() => void)[] = []

beforeEach(() => {
  jest.useFakeTimers()
  setObsidianLanguage('ja')
})

afterEach(() => {
  for (const step of leave.splice(0)) step()
  while (world.pane) world.closePane()
  world.turnOff()
  jest.restoreAllMocks()
  jest.useRealTimers()
  setObsidianLanguage('en')
})

/** The command center with one Bot, whose schedule does the work, and its chats in the middle. */
async function open({ modes = ['default', 'auto'], ...schedule }: Partial<BotJob> & { modes?: string[] } = {}) {
  world = new World(AI_TASK_HOSTS)
  world.canRead = true
  jest.setSystemTime(at(8, 58))
  jest.spyOn(AgentProcess.prototype, 'start').mockImplementation(async function (this: AgentProcess) {
    this.configOptions = [
      { type: 'select', id: 'mode', name: 'Mode', category: 'mode', currentValue: 'default', options: modes.map((value) => ({ value, name: value })) },
    ] as never
    this.isRunning = true
  })

  const vault = new BotVault()
  const app = Object.assign(vault.app, { metadataCache: {}, workspace: {} })
  const store = new BotStore(app, vault.paths)
  const plugin = {
    app,
    pathManager: vault.paths,
    settings: { aiTaskEnabled: true, aiTaskDefaultHost: 'claude', aiTaskEnabledHosts: ['claude'] },
    licenseManager: { isActive: () => true },
    aiTaskManager: world.manager,
    saveSettings: async () => undefined,
  } as unknown as BotPlugin
  const runner = new BotRunner(plugin, store)
  jest.spyOn(runner['devices'], 'getOrCreateDeviceId').mockResolvedValue('here')
  plugin.settings.activeRunnerMachineId = 'here'
  const service = { store, runner, chats: new BotChats(plugin, store) } as unknown as BotService
  plugin.bots = service

  const { id } = await store.create('Course', [])
  const bot = () => store.bot(id)!
  for (const builtin of bot().jobs) await store.changeJob(bot(), builtin, { on: false })
  const job = await store.addJob(bot(), {
    name: 'Cleanup', prompt: 'Close what is finished.', on: true, days: [1, 2, 3, 4, 5], times: ['09:00', '15:00'],
    kind: 'ai-task', aiHost: 'claude', aiPermission: 'auto', ...schedule,
  })

  world.bot = bot()
  world.openPane(true)
  const pane = world.pane!
  const side = document.body.createDiv()
  const view = new BotView({ app } as never, plugin, service, jest.fn())
  Object.assign(view, { app, sideEl: side, chat: pane.view, isWide: true })
  view['buildSide'](bot())
  const buttons = createScreenButtons(document.body, plugin, 'today', () => undefined)
  leave = [store.onChange(() => view['home']?.draw(bot())), runner.start()]
  await world.pass(200)

  const find = <T extends HTMLElement = HTMLElement>(selector: string) => side.querySelector<T>(selector)
  return {
    store, bot, pane,
    /** The clock goes on to then, as when the computer slept, and the next look at what is due comes. */
    async until(time: Date) {
      jest.setSystemTime(time)
      await world.pass(2 * MINUTE)
    },
    state: () => find(`[data-job="${job.id}"] .bot-row__state`)?.textContent,
    waiting: () => find<HTMLButtonElement>('[data-section="items"] [data-chat]'),
    counts: () => [find('[data-section="items"] .bot-section__fold > span:nth-child(2)')?.textContent, buttons.querySelector('.bot-badge')?.textContent],
    run: () => ({ icon: find('.bot-run__icon')?.dataset['icon'], text: find('.bot-run__text')?.textContent, link: find('.bot-run__open')?.textContent }),
    again: () => Array.from(side.querySelectorAll<HTMLButtonElement>('.bot-run button')).find(({ textContent }) => textContent === 'もう一度動かす')!,
    openRun: async () => {
      find('.bot-run__open')!.click()
      await world.pass(500)
    },
    /** The agent asks to be allowed something. */
    async ask(title: string) {
      void world.processes[0].events.onPermission(
        {
          sessionId: 'new-1',
          toolCall: { toolCallId: 't-1', title },
          options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }],
        } as never,
        new AbortController().signal,
      )
      await world.pass(200)
    },
    /** Another chat comes on screen. */
    async lookElsewhere() {
      const talk = await world.manager!.startAgentSession({ host: 'claude', cwd: '/vault', name: 'Talk', prompt: 'Hello', bot: bot().room })
      pane.view.openBotRun(talk.id)
      await world.pass(500)
      expect(pane.shown).toBe(talk.id)
    },
  }
}

test('a schedule is followed from its time to its chat after it ended', async () => {
  const { store, bot, pane, until, state, waiting, counts, run, openRun, ask, lookElsewhere } = await open()
  expect(state()).toBeUndefined()
  await until(at(8, 59))
  expect(world.processes.map(({ messages }) => messages)).toEqual([['Close what is finished.']])
  expect(state()).toBe('実行中')
  expect(run()).toMatchObject({ icon: 'loader', text: '実行中' })
  await lookElsewhere()

  const chatRunId = store.runs(bot().id)[0].chatRunId!
  await ask('「資料の要約」を閉じる')
  expect(state()).toBe('許可待ち')
  expect(waiting()?.textContent).toBe('「Cleanup」が許可を待っています：「資料の要約」を閉じる')
  expect(counts()).toEqual(['1', '1'])
  waiting()!.click()
  await world.pass(500)
  expect(pane.shown).toBe(chatRunId)

  Array.from(pane.el.querySelectorAll<HTMLElement>('.ai-chat__card-buttons button'))[0].click()
  await world.pass(200)
  expect(waiting()).toBeNull()
  expect(counts()).toEqual(['0', '0'])
  expect(state()).toBe('実行中')

  await lookElsewhere()
  world.processes[0].reply()
  await world.pass(500)
  expect(state()).toBeUndefined()
  expect(run()).toEqual({ icon: 'check', text: 'Reply 1', link: '会話を開く ›' })
  // Its agent ended, and the chat is one of the past.
  expect(world.processes[0].isAlive).toBe(false)
  expect(world.manager!.getRun(chatRunId)).toBeUndefined()

  const started = world.processes.length
  await openRun()
  expect(pane.shown).toBe(chatRunId)
  expect(pane.el.textContent).toContain('Close what is finished.')
  expect(pane.el.textContent).toContain('Reply 1')
  expect(world.processes).toHaveLength(started)
  expect(Notice).not.toHaveBeenCalled()
})

test('a time that comes while the one before is at work says so, and opens that one', async () => {
  const { store, bot, pane, until, run, openRun, lookElsewhere } = await open()
  await until(at(8, 59))
  const { chatRunId } = store.runs(bot().id)[0]
  await lookElsewhere()
  await until(at(14, 59))
  expect(run()).toEqual({ icon: 'circle-alert', text: '前の回がまだ動いていたので、始めませんでした', link: '動いている会話を開く ›' })
  await openRun()
  expect(pane.shown).toBe(chatRunId)
})

test('a time that is more than an hour ago says so', async () => {
  const { until, run } = await open()
  await until(at(11, 0))
  expect(run()).toEqual({ icon: 'circle-alert', text: '1時間より遅れたので、始めませんでした', link: undefined })
  expect(world.processes).toHaveLength(0)
})

test('one whose permission could not be set says so', async () => {
  const { until, run } = await open({ modes: ['default'] })
  await until(at(8, 59))
  expect(world.processes.map(({ messages }) => messages)).toEqual([[]])
  expect(run()).toMatchObject({ icon: 'circle-alert', text: '選んだ権限に切り替えられなかったので、始めませんでした' })
})

describe('"Run again" of one whose AI had begun', () => {
  const dialogs = () => Array.from(document.querySelectorAll<HTMLElement>('.taskchute-confirm-modal'))
  const press = (label: string) => Array.from(world.confirm!.querySelectorAll('button')).find(({ textContent }) => textContent === label)!.click()

  async function cutOff() {
    const opened = await open()
    await opened.until(at(8, 59))
    world.processes[0].events.onUpdate({ sessionUpdate: 'tool_call', toolCallId: 't-1', title: 'Move a note', status: 'in_progress' })
    world.processes[0].fail(new AcpAuthRequiredError('', []))
    await world.pass(500)
    expect(opened.run()).toMatchObject({ text: 'AI にログインしていません', link: '会話を開く ›' })
    return opened
  }

  test('asks first, and does nothing when it is cancelled', async () => {
    const { store, bot, again } = await cutOff()
    const before = store.runs(bot().id)
    again().click()
    await world.pass(500)
    expect(world.confirm?.textContent).toContain('再送すると重複する可能性があります')
    press('キャンセル')
    await world.pass(2 * MINUTE)
    expect(store.runs(bot().id)).toEqual(before)
    expect(world.processes).toHaveLength(1)
  })

  test('asks once and runs once, however often it is pressed', async () => {
    const { store, bot, again } = await cutOff()
    again().click()
    again().click()
    await world.pass(500)
    expect(dialogs()).toHaveLength(1)
    press('もう一度動かす')
    await world.pass(2 * MINUTE)
    expect(dialogs()).toHaveLength(0)
    expect(store.runs(bot().id).map(({ status }) => status).sort()).toEqual(['failed', 'running'])
    expect(world.processes.map(({ messages }) => messages)).toEqual([['Close what is finished.'], ['Close what is finished.']])
  })

  test('does not ask when its AI was given nothing', async () => {
    const { store, bot, until, again } = await open()
    jest.spyOn(AgentProcess.prototype, 'authState').mockResolvedValue('unauthenticated')
    await until(at(8, 59))
    expect(store.runs(bot().id)).toMatchObject([{ status: 'failed', text: 'AI にログインしていません' }])
    again().click()
    await world.pass(500)
    expect(dialogs()).toHaveLength(0)
    expect(store.runs(bot().id)).toHaveLength(2)
    expect(world.processes.flatMap(({ messages }) => messages)).toEqual([])
  })
})
