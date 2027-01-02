/**
 * A task is started, and its chat is stopped before the AI is there. The
 * task's own request waits until it is chosen, like every other message (the
 * owner's answer of 2026-12-30), and is never kept as something the person wrote.
 */
import { Notice } from 'obsidian'
import { retainAiTaskManager, forgetRetainedAiTaskManager } from '@/features/ai-task/services/AiTaskRuntimeLease'
import { registerAiTaskAppShutdownCleanup } from '@/features/ai-task/registerProcessCleanup'
import { closeChatRun, pendingChatStops } from '@/features/goal/closeChatRun'
import { resumeChatTask } from '@/features/goal/resumeSessionTask'
import { AgentSessionHistory } from '@/features/ai-task/sessions/AgentSessionHistory'
import type { AgentSessionSource } from '@/features/ai-task/sessions/AgentSessionTypes'
import { SessionArchiveStore } from '@/features/ai-task/sessions/SessionArchiveStore'
import { memorySessionFs } from '../sessions/memorySessionFs'
import { AcpAuthRequiredError } from '@/features/ai-task/acp/AcpClient'
import { ChatConversation } from '@/features/ai-task/chat/ChatConversation'
import { ChatThreadStore } from '@/features/ai-task/chat/ChatThreadStore'
import type { AiRunSessionStateStore } from '@/features/ai-task/services/AiRunSessionStateStore'
import { ChatView, type ChatViewHost } from '@/features/ai-task/ui/chat/ChatView'
import { VIEW_TYPE_AI_CHAT } from '@/types'
import { flush, type Device, type Window } from '../aiRunTurnsHarness'
import { EarlierChat, REPORT, TIMERS } from '../earlierChatHarness'
import { RUN_ID_ENV } from '@/features/ai-task/services/AiRunEnv'
import type { AiStreamEvent } from '@/features/ai-task/types'
import { ChatPane } from './chatPane'
import { FakeAcpClient, fakeConversation } from './fakeAcpClient'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeObsidian(jest.requireActual<Record<string, unknown>>('../../../../__mocks__/obsidian.js')),
)
jest.mock('@/features/ai-task/ui/chat/ChatList', () => jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeChatList())
jest.mock('@/features/ai-task/ui/TerminalViewAdapter', () => jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeTerminalScreen())

const REQUEST = 'Do the thing'
let days: EarlierChat
let pane: ChatPane

/** Until the pane has drawn what happened. */
const drawn = async (): Promise<void> => {
  await flush()
  await new Promise((resolve) => setTimeout(resolve, 200))
  await flush()
}
const el = (): HTMLElement => (pane.view as unknown as { chatEl: HTMLElement }).chatEl
const rows = (): HTMLElement[] => Array.from(el().querySelectorAll<HTMLElement>('.ai-chat__queued'))
const textOf = (row: HTMLElement): string => row.querySelector('.ai-chat__queued-text')?.textContent ?? ''
const waiting = (): string[] => rows().map((row) => `${row.querySelector('.ai-chat__queued-label')?.textContent ?? ''}: ${textOf(row)}`)
const said = (): string[] => Array.from(el().querySelectorAll('.ai-chat__user-text'), ({ textContent }) => textContent ?? '')
const sent = (): string[] => days.app.agents.flatMap(({ prompts }) => prompts).map((blocks) => blocks.map((block) => ('text' in block ? block.text : '')).join(''))

async function press(name: string, row: HTMLElement = el()): Promise<void> {
  const button = Array.from(row.querySelectorAll('button')).find(({ textContent }) => textContent === name)
  if (!button) throw new Error(`No "${name}"`)
  button.click()
  await drawn()
}

async function sendNow(text: string): Promise<void> {
  const row = rows().find((each) => textOf(each) === text)
  if (!row) throw new Error(`"${text}" does not wait`)
  await press('Send now', row)
}

async function reply(): Promise<void> {
  days.app.agents[days.app.agents.length - 1].finish()
  await drawn()
}

async function write(text: string): Promise<void> {
  await pane.send(text)
  await drawn()
}

/** From its next start on, the AI answers. */
let heal: () => void
function hang(): void {
  const start = jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementation(() => new Promise(() => undefined))
  heal = () => start.mockRestore()
}

/** What the pane waits for once the task runs again, before it hears of it. */
let heardOf: Promise<void> | undefined

async function openPane(): Promise<void> {
  const { app } = days
  pane = new ChatPane()
  Object.assign(pane, { app: app.vault.app })
  pane.manager = app.manager
  await pane.open()
  const { host } = pane.view as unknown as { host: ChatViewHost }
  host.resumeTask = async (chat) => {
    const id = await resumeChatTask(app.plugin, chat)
    await heardOf
    return id
  }
}

/** The AI of the task starts, and `written` was sent meanwhile. */
async function started(...written: string[]): Promise<string> {
  await days.app.play(REPORT)
  await flush()
  const [{ id }] = days.live()
  await pane.openRun(id)
  for (const text of written) await write(text)
  return id
}

/** The chat is stopped with ■ while its AI starts. */
async function stopped(...written: string[]): Promise<string> {
  const id = await started(...written)
  days.chat().stopReply()
  await drawn()
  heal()
  return id
}

beforeEach(async () => {
  heardOf = undefined
  days = new EarlierChat()
  const { app } = days
  const { deps } = (app as unknown as { window: Window }).window
  deps.chatThreads = new ChatThreadStore((deps.sessionState as AiRunSessionStateStore)['storage'])
  deps.listTaskNotes = () => app.vault.app.vault.getMarkdownFiles()
  app.aiTask('Report', 'tc-report', days.daily())
  Object.assign(app.vault.app, { loadLocalStorage: () => null, saveLocalStorage: () => undefined })
  // ChatPane's ItemView expects cleanup functions. Only the vault returns an event reference.
  const registerEvent = ChatView.prototype.registerEvent
  jest.spyOn(ChatView.prototype, 'registerEvent').mockImplementation(function (this: ChatView, ref) {
    registerEvent.call(this, typeof ref === 'function' ? ref : () => app.vault.app.vault.offref(ref))
  })
  Object.assign(app.vault.app.metadataCache, { on: () => () => undefined })
  Object.assign(app.vault.app.workspace, { offref: () => undefined, iterateAllLeaves: () => undefined })
  await openPane()
  const { workspace } = app.vault.app
  const leaves = workspace.getLeavesOfType.bind(workspace)
  Object.assign(workspace, {
    getLeavesOfType: (type: string) => type === VIEW_TYPE_AI_CHAT ? (pane.isOpen ? [{ view: pane.view }] : []) : leaves(type),
    revealLeaf: () => Promise.resolve(),
  })
  await app.openView()
  hang()
})

afterEach(async () => {
  if (pane.isOpen) await pane.close()
  days.end()
  jest.restoreAllMocks()
})

test('Continue sends nothing by itself, and each message goes out once when it is chosen', async () => {
  await stopped('Keep it short.')
  expect(waiting()).toEqual([`Not sent: ${REQUEST}`, 'Not sent: Keep it short.'])
  await press('Continue')
  expect(sent()).toEqual([])
  await sendNow(REQUEST)
  await reply()
  expect(sent()).toEqual([REQUEST])
  expect(said()).toEqual([REQUEST])
  expect(waiting()).toEqual(['Not sent: Keep it short.'])
  await sendNow('Keep it short.')
  await reply()
  expect(sent()).toEqual([REQUEST, 'Keep it short.'])
  expect(waiting()).toEqual([])
})

test('after Continue, a new message goes out alone', async () => {
  await stopped()
  await press('Continue')
  await write('Add a table.')
  await reply()
  expect(sent()).toEqual(['Add a table.'])
  expect(waiting()).toEqual([`Not sent: ${REQUEST}`])
})

test('× closes the chat when only the request of the task waits', async () => {
  await stopped()
  await pane.press('Report', 'close')
  await press('Stop and close', document.body)
  expect(pane.tabs).toEqual(['New chat'])
  expect(days.notices().join()).not.toMatch(/not s(aved|ent)/i)
})

/** Obsidian closes and opens again, with a new pane. */
async function restart(id: string): Promise<void> {
  await pane.close()
  await days.reopen(5)
  await openPane()
  if (days.app.manager.getRun(id)) await pane.openRun(id)
  await drawn()
}

/** Obsidian ends at once: nothing is saved then. */
async function crash(id: string): Promise<void> {
  jest.spyOn(days.app.manager, 'prepareForRendererReload').mockImplementation(() => undefined)
  jest.spyOn(days.app.manager, 'dispose').mockImplementation(() => undefined)
  await restart(id)
}

/** ■ on the row of the task. */
async function stopTask(): Promise<void> {
  await days.app.stop(REPORT)
  await drawn()
}

/** ▶ on the task that was stopped: it is done, and goes on in a second row. */
async function playAgain(): Promise<void> {
  await days.app.views[0].startInstance(await days.app.duplicate(REPORT))
  await drawn()
}

describe.each([['the row of the task', false], ['the chat, and then the row', true]])('after ■ on %s', (_where, inChat) => {
  const stopBoth = async (...written: string[]): Promise<string> => {
    const id = await started(...written)
    if (inChat) days.chat().stopReply()
    await drawn()
    await stopTask()
    heal()
    return id
  }

  test('a new message in the same chat goes out alone, and the request waits until it is chosen', async () => {
    await stopBoth('Keep it short.')
    expect(waiting()).toEqual([`Not sent: ${REQUEST}`, 'Not sent: Keep it short.'])
    await write('Add a table.')
    await reply()
    await reply()
    expect(sent()).toEqual(['Add a table.'])
    expect(said()).toEqual([REQUEST, 'Add a table.'])
    expect(waiting()).toEqual([`Not sent: ${REQUEST}`, 'Not sent: Keep it short.'])
    await sendNow(REQUEST)
    await reply()
    expect(sent()).toEqual(['Add a table.', REQUEST])
    expect(said().filter((text) => text === REQUEST)).toHaveLength(1)
    expect(waiting()).toEqual(['Not sent: Keep it short.'])
  })

  test('the new message is timed and logged as work on the task', async () => {
    const id = await stopBoth()
    await write('Add a table.')
    await reply()
    const [run] = days.live()
    expect(run).toMatchObject({ taskPath: REPORT, taskId: 'tc-report' })
    expect(run.id).not.toBe(id)
    expect(days.timers()).toEqual(['Report 16 09:00'])
    days.app.wait(5)
    const [view] = days.app.views
    await view.stopInstance(view.taskInstances.find(({ state }) => state === 'running')!)
    await drawn()
    expect(days.timers()).toEqual([])
    expect(days.logged()).toContain('Report 16 09:00-09:05')
    expect(waiting()).toEqual([`Not sent: ${REQUEST}`])
  })

  test('the request that was taken away does not go out with the next message', async () => {
    await stopBoth()
    rows()[0].querySelector<HTMLButtonElement>('[aria-label="Remove"]')!.click()
    await drawn()
    await write('Add a table.')
    await reply()
    expect(sent()).toEqual(['Add a table.'])
    expect(waiting()).toEqual([])
  })

  test('▶ asks the request once, and the one that waited cannot be sent beside it', async () => {
    await stopBoth()
    await playAgain()
    await reply()
    expect(sent()).toEqual([REQUEST])
    // The chat that was stopped has ended: nothing in it can be sent from there.
    expect(rows().flatMap((row) => Array.from(row.querySelectorAll('button'), ({ textContent }) => textContent))).not.toContain('Send now')
    const [{ id }] = days.live()
    await pane.openRun(id)
    await drawn()
    expect(waiting()).toEqual([])
    expect(sent()).toEqual([REQUEST])
  })

  test('▶ is refused, as before, while what the person wrote still waits', async () => {
    await stopBoth('Keep it short.')
    await playAgain()
    expect(sent()).toEqual([])
    expect(days.notices().join()).toContain('A message in a past chat was not sent yet')
    expect(waiting()).toEqual([`Not sent: ${REQUEST}`, 'Not sent: Keep it short.'])
  })
})

test('stopped with the row of the task once its chat has an id: the request still waits', async () => {
  heal()
  const mode = jest.spyOn(FakeAcpClient.prototype, 'newSession').mockImplementationOnce(async function (this: FakeAcpClient) {
    Object.assign(this, { currentSessionId: 'named' })
    this.sessions.push('named')
    return new Promise(() => undefined)
  })
  await started()
  mode.mockRestore()
  await stopTask()
  expect(waiting()).toEqual([`Not sent: ${REQUEST}`])
  await write('Add a table.')
  await reply()
  expect(sent()).toEqual(['Add a table.'])
  await sendNow(REQUEST)
  expect(sent()).toEqual(['Add a table.', REQUEST])
})

describe('while the task starts again for a new message', () => {
  let hear: () => void
  /** The task runs again, and the pane has not heard of it. */
  async function begun(): Promise<string> {
    await started('Keep it short.')
    await stopTask()
    heal()
    heardOf = new Promise((resolve) => { hear = resolve })
    await write('Add a table.')
    const [{ id }] = days.live()
    return id
  }
  /** Everything that is on screen or in the box. */
  const kept = (): string => [...waiting(), pane.input.value].join()

  test('another chat is looked at: the new message goes out alone, and the others wait', async () => {
    const id = await begun()
    await pane.openPast('other')
    expect(el().textContent).not.toContain(REQUEST)
    hear()
    await drawn()
    await reply()
    expect(sent()).toEqual(['Add a table.'])
    await pane.openRun(id)
    await drawn()
    expect(waiting()).toEqual([`Not sent: ${REQUEST}`, 'Not sent: Keep it short.'])
  })

  test('the pane is closed: the request waits in the chat of the task', async () => {
    const id = await begun()
    await pane.close()
    hear()
    await drawn()
    expect(sent()).not.toContain(REQUEST)
    await openPane()
    await pane.openRun(id)
    await reply()
    expect(waiting()).toContain(`Not sent: ${REQUEST}`)
    await sendNow(REQUEST)
    expect(sent().filter((text) => text === REQUEST)).toHaveLength(1)
  })

  test('it does not start: everything is still there', async () => {
    const id = await started('Keep it short.')
    await stopTask()
    heal()
    const { host } = pane.view as unknown as { host: ChatViewHost }
    host.resumeTask = () => Promise.resolve(null)
    await write('Add a table.')
    expect(sent()).toEqual([])
    expect(days.live().map((run) => run.id)).not.toContain(id)
    expect(waiting()).toEqual([`Not sent: ${REQUEST}`, 'Not sent: Keep it short.'])
    expect(kept()).toContain('Add a table.')
  })
})

describe('after a restart of Obsidian', () => {
  test('that followed ■ in the chat, Continue sends nothing by itself, and the request goes out once when it is chosen', async () => {
    const id = await stopped('Keep it short.')
    await restart(id)
    expect(waiting()).toEqual([`Not sent: ${REQUEST}`])
    expect(el().textContent).not.toContain('Delivery unconfirmed')
    await press('Continue')
    expect(sent()).toEqual([])
    expect(pane.input.value).toBe('Keep it short.')
    expect(waiting()).toEqual([`Not sent: ${REQUEST}`])
    await sendNow(REQUEST)
    await reply()
    expect(sent()).toEqual([REQUEST])
    expect(waiting()).toEqual([])
  })

  test('twice, the request is still the one of the task, and waits', async () => {
    const id = await stopped()
    await restart(id)
    hang()
    await write('Add a table.')
    const [{ id: next }] = days.live()
    await restart(next)
    heal()
    expect(waiting()).toEqual([`Not sent: ${REQUEST}`])
    await press('Continue')
    expect(sent()).toEqual([])
    await sendNow(REQUEST)
    expect(sent()).toEqual([REQUEST])
  })

  test('that followed ■ on the row of the task, nothing goes out, and ▶ asks the request once', async () => {
    const id = await started()
    await stopTask()
    heal()
    await restart(id)
    expect(sent()).toEqual([])
    await days.app.play(REPORT)
    await drawn()
    expect(sent()).toEqual([REQUEST])
  })

  test('that followed ■, a new message goes out alone without Continue', async () => {
    const id = await stopped()
    await restart(id)
    await write('Add a table.')
    await reply()
    expect(sent()).toEqual(['Add a table.'])
    expect(waiting()).toEqual([`Not sent: ${REQUEST}`])
    await sendNow(REQUEST)
    expect(sent()).toEqual(['Add a table.', REQUEST])
  })

  test('that ended with no time to save anything, what ■ stopped still waits', async () => {
    const id = await stopped()
    await crash(id)
    expect(waiting()).toEqual([`Not sent: ${REQUEST}`])
    await press('Continue')
    expect(sent()).toEqual([])
  })

  test('that ended as soon as the request was chosen, it is not offered as unsent again', async () => {
    const id = await stopped()
    await press('Continue')
    await sendNow(REQUEST)
    expect(sent()).toEqual([REQUEST])
    await crash(id)
    expect(waiting()).toEqual([])
    expect(el().textContent).toContain('Delivery unconfirmed')
    await press('Continue')
    expect(sent()).not.toContain(REQUEST)
  })

  test('that followed ■ while the AI replied, the request does not wait: the AI has it', async () => {
    heal()
    const id = await started()
    expect(sent()).toEqual([REQUEST])
    days.app.agents[0].say('On it.')
    days.chat().stopReply()
    await drawn()
    await restart(id)
    expect(waiting()).toEqual([])
    await write('Add a table.')
    expect(sent()).toEqual(['Add a table.'])
  })

  test('that followed a reply to a new message, the request still waits, and goes out once when it is chosen', async () => {
    await stopped()
    await stopTask()
    await write('Add a table.')
    days.app.agents[0].say('Added.')
    await reply()
    const [{ id }] = days.live()
    await restart(id)
    expect(waiting()).toEqual([`Not sent: ${REQUEST}`])
    await write('And a chart.')
    await reply()
    expect(sent()).toEqual(['And a chart.'])
    await sendNow(REQUEST)
    expect(sent()).toEqual(['And a chart.', REQUEST])
  })

  describe('in the middle of a reply', () => {
    /** Its AI has the chat, as Obsidian and the device do. */
    const know = () => {
      const { app } = days
      const { window, device } = app as unknown as { window: Window; device: Device }
      const file = { host: 'claude' as const, id: 'session-1', path: '/s/session-1.jsonl', size: 1, mtimeMs: 1 }
      const source: AgentSessionSource = {
        listFiles: () => Promise.resolve([file]),
        lastMessageAt: () => Promise.resolve(1),
        summarize: () => Promise.resolve({ ...file, cwd: '/vault', title: 'Report' }),
        resumeArgs: () => [],
      }
      const more = () => ({
        listTaskNotes: () => days.app.vault.app.vault.getMarkdownFiles(),
        chatThreads: new ChatThreadStore(device.storage()),
        sessionHistory: new AgentSessionHistory(memorySessionFs('/home/me', { [file.path]: { content: 'x' } }, ['/vault']).fs, new Map([['claude', source]]), new SessionArchiveStore({})),
      })
      const { chatThreads } = window.deps
      Object.assign(window.deps, more(), { chatThreads })
      device.more = more
      Object.defineProperty(FakeAcpClient.prototype, 'currentSessionId', { configurable: true, get: () => file.id })
    }
    afterEach(() => { delete (FakeAcpClient.prototype as { currentSessionId?: string }).currentSessionId })
    /** Obsidian ends for good: what this module knows of closed tabs goes too. */
    const again = async () => {
      await pane.close()
      pane.view['closed'].clear()
      await days.reopen(5)
      await openPane()
      await drawn()
    }
    const openCopy = async () => {
      const { workspace } = days.app.vault.app
      const leaves = workspace.getLeavesOfType.bind(workspace)
      Object.assign(workspace, { getLeavesOfType: (type: string) => type === VIEW_TYPE_AI_CHAT ? (pane.isOpen ? [{ view: pane.view }] : []) : leaves(type) })
      pane.view['activeChats']().find((row) => row.recover)!.recover!()
      await drawn()
    }

    test('what the person wrote is in the copy of the chat once, without the request, and only what is chosen goes out', async () => {
      const id = await stopped()
      know()
      await press('Continue')
      await write('Add a table.')
      await write('Keep it short.')
      expect(sent()).toEqual(['Add a table.'])
      await again()
      const store = (days.app as unknown as { window: Window }).window.deps.sessionState as AiRunSessionStateStore
      expect(store.readClosed()).toMatchObject([{ owner: { runId: id, sessionId: 'session-1' }, rows: [{ text: REQUEST, taskPrompt: true, evidence: 'notDelivered' },
        { text: 'Add a table.', evidence: 'unknown' }, { text: 'Keep it short.', evidence: 'queued' }] }])
      expect([waiting(), sent()]).toEqual([[], []])

      await openCopy()
      const both = ['Delivery unconfirmed: Add a table.', 'Not sent: Keep it short.']
      expect(waiting()).toEqual(both)
      expect(el().textContent).not.toContain(REQUEST)
      await press('Resume conversation')
      expect(sent()).toEqual([])
      // The device has the run on record 0.3 s later.
      await new Promise((resolve) => setTimeout(resolve, 400))
      await openCopy()
      expect(waiting()).toEqual(both)
      await sendNow('Keep it short.')
      await reply()
      expect(sent()).toEqual(['Keep it short.'])

      // The request is in the note of the task: it goes out from there, once, and leaves the copy alone.
      await stopTask()
      await playAgain()
      await reply()
      expect(sent()).toEqual(['Keep it short.', REQUEST])
      await openCopy()
      expect(waiting()).toEqual([both[0]])
      expect(sent()).toEqual(['Keep it short.', REQUEST])
    })

    test.each(['again', 'crash'])('the request is handed over then, and Obsidian ends (%s): it is not offered as unsent again', async (end) => {
      const id = await stopped()
      know()
      await press('Continue')
      const agent = days.app.agents[days.app.agents.length - 1]
      agent.steering = () => new Promise(() => undefined)
      await write('Add a table.')
      await sendNow(REQUEST)
      expect(agent.steered.flat()).toMatchObject([{ text: REQUEST }])
      await (end === 'crash' ? crash(id) : again())
      expect([waiting(), sent()]).toEqual([[], []])
      await openCopy()
      expect(waiting()).toEqual(['Delivery unconfirmed: Add a table.'])
      expect(el().textContent).not.toContain(REQUEST)
      await press('Continue')
      await reply()
      expect(sent()).toEqual(['Continue'])
      await openCopy()
      expect(waiting()).toEqual(['Delivery unconfirmed: Add a table.'])
    })

    test('Continue in the copy goes on with the timer of the task, and what waits stays there', async () => {
      heal()
      await started('Keep it short.')
      know()
      expect([sent(), days.timers()]).toEqual([[REQUEST], ['Report 16 09:00']])
      await again()
      await openCopy()
      expect(waiting()).toEqual(['Not sent: Keep it short.'])
      await press('Continue')
      expect([sent(), days.timers(), days.logged()]).toEqual([['Continue'], ['Report 16 09:00'], []])
      await reply()
      days.app.wait(10)
      await openCopy()
      expect(waiting()).toEqual(['Not sent: Keep it short.'])
      await stopTask()
      expect([sent(), days.timers(), days.logged()]).toEqual([['Continue'], [], ['Report 16 09:00-09:15']])
    })
  })

  test('that followed the removal of the request, nothing asks it by itself', async () => {
    const id = await stopped()
    rows()[0].querySelector<HTMLButtonElement>('[aria-label="Remove"]')!.click()
    await drawn()
    await press('Continue')
    expect([waiting(), sent()]).toEqual([[], []])
    await restart(id)
    await press('Continue')
    await write('Add a table.')
    expect(sent()).not.toContain(REQUEST)
  })

  test.each(['before', 'after'])('that followed the removal of the request, and a new message whose AI was still starting, removed %s the first restart: nothing asks it', async (when) => {
    const id = await stopped()
    if (when === 'after') await restart(id)
    rows()[0].querySelector<HTMLButtonElement>('[aria-label="Remove"]')!.click()
    await drawn()
    if (when === 'before') await stopTask()
    hang()
    await write('Add a table.')
    const [{ id: next }] = days.live()
    await restart(next)
    heal()
    expect(waiting()).toEqual([])
    await press('Continue')
    await reply()
    expect(sent().join()).not.toContain(REQUEST)
    expect(pane.input.value).toBe('Add a table.')
  })

  describe('that followed a sign-in which was cancelled', () => {
    let auth: jest.SpyInstance
    async function cancelled(): Promise<string> {
      heal()
      auth = jest.spyOn(FakeAcpClient.prototype, 'authState').mockImplementation(async () => 'unauthenticated')
      const id = await started()
      days.chat().cancelSignIn()
      await drawn()
      expect(waiting()).toEqual([`Not sent: ${REQUEST}`])
      return id
    }

    test('the request waits until it is chosen, and is not called unconfirmed', async () => {
      await restart(await cancelled())
      auth.mockRestore()
      expect(waiting()).toEqual([`Not sent: ${REQUEST}`])
      expect(el().textContent).not.toContain('Delivery unconfirmed')
      await press('Continue')
      expect(sent()).toEqual([])
      await sendNow(REQUEST)
      expect(sent()).toEqual([REQUEST])
    })

    test('and a message that was answered since, the request still waits', async () => {
      const id = await cancelled()
      await write('Add a table.')
      auth.mockRestore()
      await days.chat().recheckSignIn()
      await drawn()
      expect(sent()).toEqual(['Add a table.'])
      days.app.agents[days.app.agents.length - 1].say('Added.')
      await reply()
      await restart(id)
      expect(waiting()).toEqual([`Not sent: ${REQUEST}`])
      await write('And a chart.')
      await reply()
      expect(sent()).toEqual(['And a chart.'])
    })

    test('▶ asks the request once, and the one that waited cannot be sent beside it', async () => {
      await cancelled()
      auth.mockRestore()
      await stopTask()
      await playAgain()
      await reply()
      expect(sent()).toEqual([REQUEST])
      expect(waiting()).toEqual([])
    })
  })

  // The owner's answer of 12-30: what ■ did not stop is asked once by itself.
  describe('without ■', () => {
    test('Continue asks the request, and only what the person wrote is given back to the box', async () => {
      const id = await started('Keep it short.')
      await restart(id)
      heal()
      expect(sent()).toEqual([])
      await press('Continue')
      expect(sent()).toEqual([REQUEST])
      expect(pane.input.value).toBe('Keep it short.')
    })

    test('it is asked once, however often Continue is pressed and Obsidian is opened', async () => {
      const id = await started()
      await restart(id)
      heal()
      const button = Array.from(el().querySelectorAll('button')).find(({ textContent }) => textContent === 'Continue')!
      button.click()
      button.click()
      await drawn()
      expect(sent()).toEqual([REQUEST])
      const [{ id: next }] = days.live()
      await restart(next)
      expect(sent()).toEqual([])
      await press('Continue')
      expect(sent()).not.toContain(REQUEST)
    })

    test('once the AI was given it, and Obsidian closed before a word came back: unconfirmed, and not sent again by itself', async () => {
      heal()
      const id = await started()
      expect(sent()).toEqual([REQUEST])
      await restart(id)
      expect(waiting()).toEqual([])
      expect(el().textContent).toContain('Delivery unconfirmed')
      expect(sent()).toEqual([])
      await press('Continue')
      expect(sent()).not.toContain(REQUEST)
    })
  })
})

describe('which message is the request of the task, after a restart', () => {
  const words = (text: string) => ({ text, attachments: [] })
  const drawnOnce = () => new Promise((resolve) => setTimeout(resolve, 20))

  test('the one that was given as such, also where it came into a chat that already had messages', async () => {
    heal()
    const first = fakeConversation({ env: { [RUN_ID_ENV]: 'first' } })
    first.chat.start(words(REQUEST), true)
    first.chat.stopReply()
    await drawnOnce()
    first.chat.goOn('Continue')
    await drawnOnce()
    first.chat.send(words('Hello'))
    await drawnOnce()
    first.clients[first.clients.length - 1].finish()
    await drawnOnce()
    first.chat.end()
    expect(first.chat.sessionId).toBeDefined()
    // Another pane went on with the same chat meanwhile.
    const events: AiStreamEvent[] = []
    const second = fakeConversation({ env: { [RUN_ID_ENV]: 'second' }, sessionId: first.chat.sessionId, onEvent: (event) => events.push(event) })
    second.chat.start(undefined, true)
    await drawnOnce()
    second.chat.send(words('Mine'))
    await drawnOnce()
    second.clients[0].say('Yes.')
    second.clients[0].finish()
    await drawnOnce()
    second.chat.takeQueue(first.chat)
    second.chat.end()
    expect(events.flatMap((event) => (event.kind === 'user-text' ? [event.text] : []))).toEqual(['Mine', REQUEST])

    const restored = fakeConversation({ sessionId: first.chat.sessionId })
    restored.chat.showEvents(events, undefined, true)
    expect(restored.chat.queue.map(({ text }) => text)).toEqual([REQUEST])
  })

  test('none, where it is not told: what the person wrote is not taken for it, and nothing asks it by itself', () => {
    const { chat } = fakeConversation()
    chat.showEvents([{ kind: 'user-text', text: 'Mine' }, { kind: 'assistant-text', text: 'Yes.' }], undefined, true)
    expect(chat.queue).toEqual([])
    expect(chat.holdsRequest).toBe(true)
  })
})

test('× ends the second row sharing the chat after ■ ended the first row', async () => {
  heal()
  const { app } = days
  const id = await started()
  await reply()
  const first = app.row(REPORT)
  app.wait(5)
  await playAgain()
  app.wait(5)
  await app.views[0].stopInstance(first)
  await drawn()
  expect(days.live().map(run => run.id)).toEqual([id])
  expect(days.timers()).toEqual(['Report 16 09:05'])

  app.wait(5)
  pane.view['host'].stop = record => closeChatRun(app.plugin, record.id)
  await pane.press('Report', 'close')
  await press('Stop and close', document.body)
  expect(days.live()).toEqual([])
  expect(days.timers()).toEqual([])
  expect(days.logged()).toEqual(['Report 16 09:00-09:10', 'Report 16 09:05-09:15'])
})

test('× stops the AI even if another view fails to reload after the timer was saved', async () => {
  heal()
  const { app } = days
  const id = await started()
  const other = await app.openView()
  const failure = new Error('EIO')
  jest.spyOn(other, 'reloadTasksAndRestore').mockRejectedValue(failure)
  app.wait(10)
  await expect(closeChatRun(app.plugin, id)).rejects.toBe(failure)
  await drawn()
  expect([...pendingChatStops(app.plugin)]).toEqual([])
  expect(days.timers()).toEqual([])
  expect(days.logged()).toEqual(['Report 16 09:00-09:10'])
  expect(days.live().map(run => run.id)).toEqual([])
})

test.each(['tc-report', undefined])('quit waits for × on a task started with id %s', async (taskId) => {
  heal()
  const { app } = days
  const { plugin, vault, manager } = app
  app.closeViews()
  Object.assign(plugin.pathManager, { requireGroupFolderPath: async () => 'TaskChute/Log' })
  app.aiTask('Report', taskId)
  const other = app.aiTask('Other', 'tc-other')
  await app.openView()
  const id = await started('Wait for me.')
  await app.play(other)
  app.wait(10)

  let quit!: () => void
  const tasks: Promise<unknown>[] = []
  Object.assign(plugin.app.workspace, { on: (name: string, listener: (tasks: { addPromise(p: Promise<unknown>): void }) => void) => {
    if (name === 'quit') quit = () => listener({ addPromise: p => tasks.push(p) })
  } })
  retainAiTaskManager(plugin.app, manager)
  registerAiTaskAppShutdownCleanup(Object.assign(plugin, { registerEvent: () => undefined }))
  pane.view['host'].stop = record => closeChatRun(plugin, record.id)
  await pane.press('Report', 'close')
  const yes = Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Stop and close')!
  let resume!: () => void
  const paused = new Promise<void>(resolve => { resume = resolve })
  const { read } = vault.adapter
  jest.spyOn(vault.adapter, 'read').mockImplementationOnce(async path => {
    await paused
    return read(path)
  })
  yes.click()
  await flush()
  quit()
  const atExit = Promise.all(tasks).then(() => ({ timers: days.timers(), logged: days.logged() }))
  await flush()
  app.wait(1)
  resume()
  const saved = await atExit
  await drawn()
  forgetRetainedAiTaskManager(manager)

  expect(saved).toEqual({ timers: ['Other 16 09:00'], logged: ['Report 16 09:00-09:10'] })
  expect(days.logged()).toEqual(saved.logged)
  const month = JSON.parse(vault.files.get('TaskChute/Log/2026-12-tasks.json')!.text) as { dailySummary: Record<string, { completedTasks: number }> }
  expect(month.dailySummary[app.today].completedTasks).toBe(1)
  const store = (app as unknown as { window: Window }).window.deps.sessionState as AiRunSessionStateStore
  expect(store.readClosed()).toMatchObject([{ owner: { runId: id }, rows: [{ taskPrompt: true }, { text: 'Wait for me.', evidence: 'queued' }] }])
  expect(sent()).not.toContain('Wait for me.')
})

test.each(['send', 'fail'])('a checked task starts its timer only for the first submission (%s)', async action => {
  heal()
  await started()
  await reply()
  await stopTask()
  const host = pane.view['host']
  host.stop = record => closeChatRun(days.app.plugin, record.id)
  const resume = jest.spyOn(host, 'resumeTask')
  pane.write('/')
  await press('Connect to check')
  expect(resume).not.toHaveBeenCalled()
  expect(sent()).toEqual([REQUEST])
  expect(days.timers()).toEqual([])
  if (action === 'fail') jest.spyOn(FakeAcpClient.prototype, 'start').mockRejectedValueOnce(new Error('offline'))
  await write('/review main')
  expect(resume).toHaveBeenCalledTimes(1)
  if (action === 'fail') {
    expect(days.timers()).toEqual([])
    expect(pane.input.value).toBe('/review main')
    expect(sent()).toEqual([REQUEST])
    return
  }
  expect(days.timers()).toEqual(['Report 16 09:00'])
  expect(sent()).toEqual([REQUEST, '/review main'])
  await reply()
  days.app.wait(5)
  const [view] = days.app.views
  await view.stopInstance(view.taskInstances.find(({ state }) => state === 'running')!)
  await drawn()
  expect(days.timers()).toEqual([])
  expect(days.logged()).toContain('Report 16 09:00-09:05')
})

test.each([true, false])('sending before the chat has a number only restarts a task with its note (present: %s)', async present => {
  await started()
  await stopTask()
  heal()
  const host = pane.view['host']
  const resume = jest.spyOn(host, 'resumeTask')
  const vault = days.app.vault.app.vault
  if (!present) jest.spyOn(vault, 'getFileByPath').mockReturnValue(null)
  expect(pane.view['conversation']?.sessionId).toBeUndefined()
  pane.write('/')
  expect(el().querySelector('.ai-chat__slash-message')?.textContent).toBe(present
    ? "Commands can't be listed before you send in this chat. Sending a message starts the task again."
    : "This chat can't be continued. Start a new chat.")
  expect(el().querySelector('.ai-chat__slash-check')).toBeNull()
  expect(sent()).toEqual([])
  expect(days.timers()).toEqual([])
  await write('Add a table.')
  expect(resume).toHaveBeenCalledTimes(1)
  expect(sent()).toEqual(present ? ['Add a table.'] : [])
  expect(days.timers()).toEqual(present ? ['Report 16 09:00'] : [])
  if (present) expect(days.live()).toMatchObject([{ taskPath: REPORT }])
  else expect(pane.input.value).toBe('Add a table.')
})

test.each(['Manual', 'Bypass permissions', 'refused', 'disconnected', 'not applied'])(
  'a checked permission keeps the timer stopped until confirmed (%s)', async choice => {
    heal()
    const begin = FakeAcpClient.prototype.newSession
    jest.spyOn(FakeAcpClient.prototype, 'newSession').mockImplementationOnce(function (this: FakeAcpClient) {
      // The task ran in the one its chat comes back in.
      this.startingMode = 'auto'
      return begin.call(this)
    })
    await started()
    await reply()
    await stopTask()
    const host = pane.view['host']
    host.stop = record => closeChatRun(days.app.plugin, record.id)
    const resume = jest.spyOn(host, 'resumeTask')
    const load = FakeAcpClient.prototype.resumeSession
    jest.spyOn(FakeAcpClient.prototype, 'resumeSession').mockImplementation(async function (this: FakeAcpClient, id) {
      const result = await load.call(this, id)
      this.configOptions = [{
        id: 'mode', name: 'Mode', type: 'select', category: 'mode', currentValue: 'auto',
        options: [{ value: 'auto', name: 'Auto' }, { value: 'default', name: 'Manual' }, { value: 'bypassPermissions', name: 'Bypass permissions' }],
      }]
      this.events.onConfig?.(this.configOptions)
      return result
    })
    await press('Permissions: Not connected')
    await press('Connect to check', document.body)
    const preview = days.app.agents.at(-1)!
    jest.mocked(Notice).mockClear()
    const set = FakeAcpClient.prototype.setConfigOption
    const change = jest.spyOn(FakeAcpClient.prototype, 'setConfigOption')
    let release!: () => void
    const wait = new Promise<void>(resolve => { release = resolve })
    change.mockImplementationOnce(async function (this: FakeAcpClient, id, value) {
      await wait
      if (choice === 'refused') throw new Error('Refused')
      if (choice !== 'not applied') await set.call(this, id, value)
    })
    await press('Auto')
    const full = choice === 'Bypass permissions'
    const rows = Array.from(document.querySelectorAll<HTMLButtonElement>('.ai-chat-mode__row'))
    rows.find(row => row.textContent?.startsWith(full ? choice : 'Manual'))!.click()
    if (full) await press('Allow everything', document.body)
    await write('Review this')
    const startsBeforeConfirmation = resume.mock.calls.length
    const beforeConfirmation = days.timers()
    expect(sent()).toEqual([REQUEST])
    if (choice === 'disconnected') preview.die()
    release()
    await drawn()
    expect(preview.prompts).toEqual([])
    expect([startsBeforeConfirmation, beforeConfirmation]).toEqual([0, []])
    if (choice === 'Manual' || full) {
      const value = full ? 'bypassPermissions' : 'default'
      expect(resume).toHaveBeenCalledTimes(1)
      expect(change.mock.calls.map(([id, value]) => [id, value])).toEqual([['mode', value], ['mode', value]])
      expect(sent()).toEqual([REQUEST, 'Review this'])
      expect(days.timers()).toEqual(['Report 16 09:00'])
      return
    }
    expect(resume).not.toHaveBeenCalled()
    expect(Notice).toHaveBeenCalledWith('Permissions: Unconfirmed — select again')
    expect(change).toHaveBeenCalledTimes(1)
    expect(days.timers()).toEqual([])
    expect(sent()).toEqual([REQUEST])
    expect(pane.input.value).toBe('Review this')
  },
)

test('a task interrupted by a window reload keeps its timer until explicitly stopped', async () => {
  heal()
  const id = await started()
  expect(sent()).toEqual([REQUEST])
  days.app.wait(3)
  await restart(id)
  expect(days.app.manager.getRun(id)?.status).toBe('interrupted')
  expect(days.timers()).toEqual(['Report 16 09:00'])
  expect(days.logged()).toEqual([])
  expect(sent()).toEqual([])
  days.app.wait(2)
  await closeChatRun(days.app.plugin, id)
  await drawn()
  expect(days.timers()).toEqual([])
  expect(days.logged()).toEqual(['Report 16 09:00-09:10'])
})

describe('after checking a task connection', () => {
  async function check(wait = false, extra = false) {
    heal()
    await started()
    await reply()
    if (wait) {
      await write('First')
      days.app.agents.at(-1)!.say('Partial reply')
      await write('Waiting')
      if (extra) await write('Another')
      days.chat().stopReply()
      await drawn()
    }
    days.app.wait(5)
    await stopTask()
    days.app.wait(10)
    await days.app.views[0].reloadTasksAndRestore({ runBoundaryCheck: false, queueIfInProgress: true })
    const host = pane.view['host']
    host.stop = record => closeChatRun(days.app.plugin, record.id)
    host.cancelStart = record => closeChatRun(days.app.plugin, record.id, true)
    const resume = jest.spyOn(host, 'resumeTask')
    pane.write('/')
    await press('Connect to check')
    pane.write('')
    expect(resume).not.toHaveBeenCalled()
    expect(sent()).toEqual(wait ? [REQUEST, 'First'] : [REQUEST])
    expect(days.timers()).toEqual([])
    return resume
  }

  function rowsAndNote() {
    return {
      note: { ...days.app.vault.frontmatter(REPORT) },
      rows: days.app.views.flatMap(view => view.taskInstances.map(row => [
        row.instanceId, row.state, row.date, row.slotKey, row.originalSlotKey,
        row.startTime?.getTime(), row.stopTime?.getTime(), row.comment,
      ])),
      timers: days.timers(),
    }
  }

  function work() {
    const month = JSON.parse(days.app.vault.files.get('TaskChute/Log/2026-12-tasks.json')!.text) as {
      taskExecutions: Record<string, unknown[]>
      dailySummary: Record<string, { completedTasks: number; completionRate: number }>
    }
    const today = month.dailySummary[days.app.today]
    return { entries: Object.values(month.taskExecutions).flat(), completed: today?.completedTasks ?? 0, rate: today?.completionRate ?? 0 }
  }

  function delayStart() {
    let ready!: () => void
    jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementationOnce(function (this: FakeAcpClient) {
      return new Promise<void>(resolve => { ready = () => { this.isRunning = true; resolve() } })
    })
    return () => ready()
  }

  test.each(['twice', 'yesterday', 'no list', 'linked', 'linked today', 'future', 'open', 'sign in', 'permission', 'three minutes'])('no work recorded on failure (%s)', async reason => {
    if (reason.startsWith('linked')) {
      days.app.humanRoutine('Write', 'tc-write')
      days.app.linkedRoutine('Report', 'tc-report', 'Write')
      await days.nextDay(0)
    }
    if (reason === 'future') {
      days.app.aiTask('Report', 'tc-report')
      await days.nextDay(0)
    }
    const resume = await check()
    if (reason === 'future') {
      const { vault } = days.app
      vault.note(REPORT, { ...vault.frontmatter(REPORT), target_date: '2026-12-20' })
      await days.nextDay()
    }
    if (reason === 'yesterday' || reason === 'linked') await days.nextDay()
    if (reason === 'no list') days.app.closeViews()
    const before = work()
    const original = rowsAndNote()
    if (reason === 'linked today') {
      expect(days.logged()).toEqual(['Report 16 09:00-09:05', 'Write 16 09:00-09:05'])
      expect(before).toMatchObject({ completed: 2, rate: 2 })
    }
    for (let i = 0; i < (reason === 'twice' ? 2 : 1); i++) {
      if (reason === 'sign in') jest.spyOn(FakeAcpClient.prototype, 'resumeSession').mockRejectedValueOnce(new AcpAuthRequiredError('sign in', []))
      else if (reason === 'open') jest.spyOn(FakeAcpClient.prototype, 'resumeSession').mockRejectedValueOnce(new Error('gone'))
      else if (reason === 'permission') jest.spyOn(ChatConversation.prototype, 'matchCheckedSettings').mockResolvedValueOnce('mode')
      else jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementationOnce(async () => {
        if (reason === 'three minutes') days.app.wait(3)
        throw new Error('offline')
      })
      await write('New message')
      expect(rowsAndNote()).toEqual(original)
      expect(work()).toEqual(before)
      expect(pane.input.value).toBe('New message')
      expect(days.timers()).toEqual([])
      expect(sent()).toEqual([REQUEST])
    }
    expect(resume).toHaveBeenCalledTimes(reason === 'twice' ? 2 : 1)
    expect(work()).toEqual(before)
  })

  test('closing during startup cancels both runs and the timer before startup answers', async () => {
    await check()
    const before = work()
    const original = rowsAndNote()
    const ready = delayStart()
    await write('New message')
    expect(days.timers()).toHaveLength(1)
    await pane.press(pane.tabs.find(name => name !== 'New chat')!, 'close')
    await press('Stop and close', document.body)
    expect(days.timers()).toEqual([])
    expect(days.live()).toEqual([])
    expect(rowsAndNote()).toEqual(original)
    expect(work()).toEqual(before)
    ready()
    await drawn()
    expect(days.timers()).toEqual([])
    expect(days.live()).toEqual([])
    expect(work()).toEqual(before)
    expect(sent()).toEqual([REQUEST])
  })

  test('stopping the task row during startup keeps the manual stop time', async () => {
    await check()
    const ready = delayStart()
    await write('New message')
    days.app.wait(3)
    await days.app.views[0].stopInstance(days.app.views[0].taskInstances.find(row => row.state === 'running')!)
    ready()
    await drawn()
    expect(days.logged()).toEqual(['Report 16 09:00-09:05', 'Report 16 09:15-09:18'])
    expect(days.timers()).toEqual([])
    expect(sent()).toEqual([REQUEST])
  })

  test.each(['replaced', 'write failed'])('a timer that cannot be rolled back is not recorded or removed (%s)', async why => {
    await check()
    const before = work()
    const ready = delayStart()
    await write('New message')
    const { vault } = days.app
    if (why === 'replaced') {
      vault.put(TIMERS, JSON.stringify([{ ...days.app.timers()[0], startTime: new Date(2026, 11, 16, 9, 30).toISOString() }]))
    } else {
      const { write } = vault.adapter
      vault.adapter.write = async (path, text) => {
        if (path === TIMERS) throw new Error('disk full')
        await write(path, text)
      }
    }
    const timers = days.app.timers()
    await pane.press(pane.tabs.find(name => name !== 'New chat')!, 'close')
    await press('Stop and close', document.body)
    ready()
    await drawn()
    expect(days.app.timers()).toEqual(timers)
    expect(work()).toEqual(before)
    expect(sent()).toEqual([REQUEST])
  })

  test('a failure after handoff keeps the work when stopped', async () => {
    await check()
    await write('New message')
    expect(sent()).toEqual([REQUEST, 'New message'])
    days.app.wait(3)
    days.app.agents.at(-1)!.fail(new Error('offline'))
    await drawn()
    await days.app.views[0].stopInstance(days.app.views[0].taskInstances.find(row => row.state === 'running')!)
    expect(days.logged()).toEqual(['Report 16 09:00-09:05', 'Report 16 09:15-09:18'])
    expect(days.timers()).toEqual([])
  })

  test.each(['deleted', 'renamed', 'disabled'])('continues as a chat when the task is %s', async why => {
    const resume = await check()
    const { vault } = days.app
    if (why === 'deleted') vault.files.delete(REPORT)
    else if (why === 'renamed') await vault.rename(REPORT, REPORT.replace('Report', 'Renamed'))
    else vault.note(REPORT, { ...vault.frontmatter(REPORT), ai_task: false })
    await write('One')
    expect(sent()).toEqual([REQUEST, 'One'])
    await reply()
    await write('Two')
    expect(sent()).toEqual([REQUEST, 'One', 'Two'])
    expect(resume).toHaveBeenCalledTimes(1)
    expect(days.timers()).toEqual([])
  })

  test.each([true, false])('follows a renamed task identified by the conversation (opens: %s)', async opens => {
    const resume = await check()
    const renamed = REPORT.replace('Report', 'Renamed')
    await days.app.vault.rename(REPORT, renamed)
    resume.mockImplementation(chat => resumeChatTask(days.app.plugin, { ...chat, taskPath: renamed }))
    if (!opens) jest.spyOn(FakeAcpClient.prototype, 'start').mockRejectedValueOnce(new Error('offline'))
    const before = work()
    await write('One')
    expect(sent()).toEqual(opens ? [REQUEST, 'One'] : [REQUEST])
    expect(days.timers()).toEqual(opens ? ['Renamed 16 09:15'] : [])
    expect(work()).toEqual(before)
  })

  afterEach(() => { delete (FakeAcpClient.prototype as { currentSessionId?: string }).currentSessionId })

  test('Send now stops the new timer if the device cannot mark the selected copy', async () => {
    Object.defineProperty(FakeAcpClient.prototype, 'currentSessionId', { configurable: true, get: () => 'session-1' })
    await check(true)
    const before = work()
    const { deps } = (days.app as unknown as { window: Window }).window
    const store = deps.sessionState as AiRunSessionStateStore
    const save = store.writeClosed.bind(store)
    jest.spyOn(store, 'writeClosed').mockImplementation(copy =>
      'owner' in copy && copy.rows.some(row => row.intent === 'unverified') ? 'unsaved' : save(copy))
    await sendNow('Waiting')
    expect(sent()).toEqual([REQUEST, 'First'])
    expect(days.timers()).toEqual([])
    expect(work()).toEqual(before)
    expect(days.app.manager.chatRecoveries().flatMap(copy => copy.rows.filter(row => row.text === 'Waiting'))).toHaveLength(1)
  })

  test.each([true, false])('Send now keeps exactly the undelivered copy on reopening (opens: %s)', async opens => {
    const { device } = days.app as unknown as { device: Device }
    device.more = () => ({
      chatThreads: new ChatThreadStore(device.storage()),
      listTaskNotes: () => days.app.vault.app.vault.getMarkdownFiles(),
    })
    Object.assign(days.app.vault.app, device.storage())
    Object.defineProperty(FakeAcpClient.prototype, 'currentSessionId', { configurable: true, get: () => 'session-1' })
    const resume = await check(true)
    const copies = () => days.app.manager.chatRecoveries().flatMap(copy => copy.rows.map(row => row.text))
    expect(copies()).toContain('Waiting')
    if (!opens) jest.spyOn(FakeAcpClient.prototype, 'start').mockRejectedValueOnce(new Error('offline'))
    await sendNow('Waiting')
    expect(resume).toHaveBeenCalledTimes(1)
    if (opens) {
      expect(sent()).toEqual([REQUEST, 'First', 'Waiting'])
      const { deps } = (days.app as unknown as { window: Window }).window
      const saved = (deps.sessionState as AiRunSessionStateStore).readClosed()
      expect(saved?.flatMap(copy => 'owner' in copy ? copy.rows : [])).toContainEqual(
        expect.objectContaining({ text: 'Waiting', intent: 'unverified', evidence: 'unknown' }),
      )
      await reply()
      expect(copies()).not.toContain('Waiting')
      await days.app.views[0].stopInstance(days.app.views[0].taskInstances.find(row => row.state === 'running')!)
      await drawn()
    } else {
      expect(sent()).toEqual([REQUEST, 'First'])
      expect([pane.input.value, ...waiting()].join(' ').split('Waiting')).toHaveLength(2)
    }
    const kept = copies()
    await pane.close()
    pane.view['closed'].clear()
    await days.reopen(5)
    await openPane()
    await pane.openPast('session-1')
    await drawn()
    expect([pane.input.value, ...waiting(), ...copies()].join(' ').split('Waiting')).toHaveLength(opens ? 1 : 2)
    expect(kept.filter(text => text === 'Waiting')).toHaveLength(opens ? 0 : 1)
    expect(sent()).toEqual([])
  })

  async function chooseFullAccess() {
    const preview = days.app.agents.at(-1)!
    preview.configOptions = [{
      id: 'mode', name: 'Mode', type: 'select', category: 'mode', currentValue: 'default',
      options: [{ value: 'default', name: 'Manual' }, { value: 'bypassPermissions', name: 'Bypass permissions' }],
    }]
    preview.events.onConfig?.(preview.configOptions)
    await drawn()
    await press('Manual')
    document.querySelector<HTMLButtonElement>('.ai-chat-mode__row:last-child')!.click()
    await press('Allow everything', document.body)
  }

  test.each(['empty', 'start', 'open', 'sign in', 'permission'])('a failed restart returns one draft and revokes full access without recording work (%s)', async reason => {
    const resume = await check()
    await chooseFullAccess()
    const before = work()
    const original = rowsAndNote()
    expect(el().querySelector('.ai-chat-mode__trigger')?.textContent).toBe('Bypass permissions')
    if (reason === 'empty') resume.mockResolvedValueOnce(undefined)
    if (reason === 'start') jest.spyOn(FakeAcpClient.prototype, 'start').mockRejectedValueOnce(new Error('offline'))
    if (reason === 'open') jest.spyOn(FakeAcpClient.prototype, 'resumeSession').mockRejectedValueOnce(new Error('gone'))
    if (reason === 'sign in') jest.spyOn(FakeAcpClient.prototype, 'resumeSession').mockRejectedValueOnce(new AcpAuthRequiredError('sign in', []))
    if (reason === 'permission') {
      // The new one does not offer full access.
      const { sayMode } = FakeAcpClient.prototype
      jest.spyOn(FakeAcpClient.prototype, 'sayMode').mockImplementation(function (this: FakeAcpClient) { sayMode.call(this) })
    }
    await write('Keep this once')
    expect(resume).toHaveBeenCalledTimes(1)
    expect(rowsAndNote()).toEqual(original)
    expect(work()).toEqual(before)
    expect(sent()).toEqual([REQUEST])
    expect(pane.input.value).toBe('Keep this once')
    expect(waiting()).toEqual([])
    expect(el().querySelector('.ai-chat-mode__trigger')?.textContent).toBe('Permissions: Unconfirmed — select again')
  })

  test('stopping Send now during a permission change keeps the selected copy only in the queue', async () => {
    Object.defineProperty(FakeAcpClient.prototype, 'currentSessionId', { configurable: true, get: () => 'session-1' })
    const resume = await check(true)
    const before = work()
    const queued = rows().map(textOf)
    expect(queued).toEqual(['First', 'Waiting'])
    let release!: () => void
    const wait = new Promise<void>(resolve => { release = resolve })
    const apply = FakeAcpClient.prototype.setConfigOption
    jest.spyOn(FakeAcpClient.prototype, 'setConfigOption').mockImplementationOnce(async function (this: FakeAcpClient, id, value) {
      await wait
      await apply.call(this, id, value)
    })
    await chooseFullAccess()
    await sendNow('Waiting')
    el().querySelector<HTMLButtonElement>('.ai-chat__send[aria-label="Stop"]')!.click()
    release()
    await drawn()
    expect(resume).not.toHaveBeenCalled()
    expect(sent()).toEqual([REQUEST, 'First'])
    expect(rows().map(textOf)).toEqual(queued)
    expect(pane.input.value).toBe('')
    expect(el().querySelector('.ai-chat-mode__trigger')?.textContent).toBe('Permissions: Unconfirmed — select again')
    expect(days.timers()).toEqual([])
    expect(work()).toEqual(before)
  })

  test.each(['switch', 'switch with another', 'close', 'stop'])('Send now during startup after checking (%s)', async action => {
    Object.defineProperty(FakeAcpClient.prototype, 'currentSessionId', { configurable: true, get: () => 'session-1' })
    const switched = action.startsWith('switch')
    const extra = action === 'switch with another'
    const resume = await check(true, extra)
    const ready = delayStart()
    const own = pane.tabs.find(name => name !== 'New chat')!
    await sendNow('Waiting')
    expect(days.timers()).toHaveLength(1)
    if (switched) {
      pane.view.openNew({ host: 'claude' })
      await drawn()
      expect(pane.screen).toBe('chat New chat')
    } else if (action === 'close') {
      await pane.press(own, 'close')
      await press('Stop and close', document.body)
    } else {
      const view = days.app.views[0]
      await view.stopInstance(view.taskInstances.find(row => row.state === 'running')!)
      await drawn()
    }
    ready()
    await drawn()
    expect(resume).toHaveBeenCalledTimes(1)
    expect(sent()).toEqual(switched ? [REQUEST, 'First', 'Waiting'] : [REQUEST, 'First'])
    expect(days.timers()).toHaveLength(switched ? 1 : 0)
    if (switched) {
      await pane.press(own)
      await reply()
      expect(waiting()).toEqual(['Delivery unconfirmed: First', ...(extra ? ['Not sent: Another'] : [])])
      expect(sent()).toEqual([REQUEST, 'First', 'Waiting'])
      expect(days.app.manager.chatRecoveries().flatMap(copy => copy.rows.map(row => row.text))).not.toContain('Waiting')
    }
  })

  test.each([true, false])('a confirmed close during checked startup closes only with a safe copy (saved: %s)', async saved => {
    Object.defineProperty(FakeAcpClient.prototype, 'currentSessionId', { configurable: true, get: () => 'session-1' })
    const { deps } = (days.app as unknown as { window: Window }).window
    const file = { host: 'claude' as const, id: 'session-1', path: '/s/session-1.jsonl', size: 1, mtimeMs: 1 }
    const source: AgentSessionSource = {
      listFiles: async () => [file], lastMessageAt: async () => 1, resumeArgs: () => [],
      summarize: async () => ({ ...file, cwd: '/vault', title: 'Report' }),
    }
    deps.sessionHistory = new AgentSessionHistory(memorySessionFs('/home/me', { [file.path]: { content: 'x' } }, ['/vault']).fs,
      new Map([['claude', source]]), new SessionArchiveStore({}))
    await check()
    const ready = delayStart()
    const own = pane.tabs.find(name => name !== 'New chat')!
    await write('New message')
    if (!saved) jest.spyOn(days.app.manager, 'prepareChatClose').mockReturnValue('unsaved')
    await pane.press(own, 'close')
    await press('Stop and close', document.body)
    ready()
    await drawn()
    expect(days.timers()).toEqual([])
    expect(days.live()).toEqual([])
    expect(sent()).toEqual([REQUEST])
    if (!saved) {
      expect(pane.tabs).toContain(own)
      expect(pane.view['chatTab']?.isEnded).not.toBe(true)
      expect(waiting()).toEqual(['Not sent: New message'])
      return
    }
    expect(pane.tabs).not.toContain(own)
    const copies = days.app.manager.chatRecoveries()
    expect(copies.flatMap(copy => [copy.draft, ...copy.rows.map(row => row.text)]).filter(text => text === 'New message')).toHaveLength(1)
    const recover = () => pane.view['activeChats']().find(row => row.recover)!.recover!()
    recover()
    await drawn()
    await press('Resume conversation')
    await drawn()
    recover()
    await drawn()
    expect(pane.input.value).toBe('New message')
    await press('Send draft')
    expect(sent()).toEqual([REQUEST, 'New message'])
  })

  test.each(['replacement', 'reused name'])('a different task never owns a continuation (%s)', async change => {
    const resume = await check()
    const { vault } = days.app
    if (change === 'reused name') await vault.rename(REPORT, REPORT.replace('Report', 'Renamed'))
    else vault.files.delete(REPORT)
    days.app.aiTask('Report', 'tc-other', days.daily())
    await days.app.views[0].reloadTasksAndRestore({ runBoundaryCheck: false, queueIfInProgress: true })
    const before = { work: work(), ...rowsAndNote() }
    await write('One')
    expect(resume).toHaveBeenCalledTimes(1)
    const messages = [REQUEST, 'One']
    expect({ work: work(), ...rowsAndNote(), sent: sent() }).toEqual({ ...before, sent: messages })
    expect(days.live().map(run => run.taskPath)).toEqual([''])
    await reply()
    expect(sent()).toEqual(messages)
    expect(waiting()).toEqual([])
    expect({ work: work(), ...rowsAndNote() }).toEqual(before)
  })

  test.each([
    ['deleted', 'close'], ['deleted', 'send'], ['deleted', 'refused'],
    ['replacement', 'close'], ['replacement', 'send'], ['replacement', 'refused'],
    ['reused name', 'send'],
  ])('only the original chat keeps the waiting rows (%s, %s)', async (change, action) => {
    const { device, window: { deps } } = days.app as unknown as { device: Device; window: Window }
    const file = { host: 'claude' as const, id: 'session-1', path: '/s/session-1.jsonl', size: 1, mtimeMs: 1 }
    const source: AgentSessionSource = {
      listFiles: async () => [file], lastMessageAt: async () => 1, resumeArgs: () => [],
      summarize: async () => ({ ...file, cwd: '/vault', title: 'Report' }),
    }
    const sessionHistory = new AgentSessionHistory(memorySessionFs('/home/me', { [file.path]: { content: 'x' } }, ['/vault']).fs,
      new Map([['claude', source]]), new SessionArchiveStore({}))
    deps.sessionHistory = sessionHistory
    device.more = () => ({
      sessionHistory, chatThreads: new ChatThreadStore(device.storage()),
      listTaskNotes: () => days.app.vault.app.vault.getMarkdownFiles(),
    })
    Object.assign(days.app.vault.app, device.storage())
    Object.defineProperty(FakeAcpClient.prototype, 'currentSessionId', { configurable: true, get: () => 'session-1' })
    await check(true, true)
    const { vault } = days.app
    if (change === 'reused name') await vault.rename(REPORT, REPORT.replace('Report', 'Renamed'))
    else vault.files.delete(REPORT)
    if (change !== 'deleted') days.app.aiTask('Report', 'tc-other', days.daily())
    await days.app.views[0].reloadTasksAndRestore({ runBoundaryCheck: false, queueIfInProgress: true })
    const before = { work: work(), ...rowsAndNote() }
    const own = pane.tabs.find(name => name !== 'New chat')!
    const store = deps.sessionState as AiRunSessionStateStore
    const save = store.writeClosed.bind(store)
    const mark = jest.spyOn(store, 'writeClosed').mockImplementation(copy =>
      action === 'refused' && 'owner' in copy && copy.rows.some(row => row.intent === 'unverified') ? 'unsaved' : save(copy))
    const delivered = action === 'send'
    if (action !== 'close') await sendNow('Waiting')
    expect(sent()).toEqual(delivered ? [REQUEST, 'First', 'Waiting'] : [REQUEST, 'First'])
    if (delivered) {
      expect(store.readClosed()?.flatMap(copy => 'owner' in copy ? copy.rows : [])).toContainEqual(
        expect.objectContaining({ text: 'Waiting', intent: 'unverified', evidence: 'unknown' }))
      await reply()
    }
    if (action === 'refused') expect(mark).toHaveBeenCalledWith(expect.objectContaining({
      rows: expect.arrayContaining([expect.objectContaining({ text: 'Waiting', intent: 'unverified' })]),
    }))
    mark.mockRestore()
    const expected = ['Delivery unconfirmed: First', ...delivered ? [] : ['Not sent: Waiting'], 'Not sent: Another']
    expect(waiting()).toEqual(expected)
    expect(days.live().map(run => run.taskPath)).toEqual([''])
    expect({ work: work(), ...rowsAndNote() }).toEqual(before)
    await pane.press(own, 'close')
    await press('Stop and close', document.body)
    expect(pane.tabs).not.toContain(own)
    const recover = async () => {
      const copies = pane.view['activeChats']().filter(row => row.recover)
      expect(copies).toHaveLength(1)
      copies[0].recover!()
      await drawn()
      expect(waiting()).toEqual(expected)
    }
    await recover()
    expect(sent()).toEqual(delivered ? [REQUEST, 'First', 'Waiting'] : [REQUEST, 'First'])
    await pane.close()
    pane.view['closed'].clear()
    await days.reopen(5)
    await openPane()
    const { workspace } = days.app.vault.app
    const leaves = workspace.getLeavesOfType.bind(workspace)
    Object.assign(workspace, { getLeavesOfType: (type: string) => type === VIEW_TYPE_AI_CHAT ? [{ view: pane.view }] : leaves(type) })
    await recover()
    expect(sent()).toEqual([])
    if (!delivered) {
      await press('Resume conversation')
      await drawn()
      await recover()
      expect(sent()).toEqual([])
      await sendNow('Waiting')
      await reply()
      expect(sent()).toEqual(['Waiting'])
      expect(waiting()).toEqual(['Delivery unconfirmed: First', 'Not sent: Another'])
    }
    expect(days.timers()).toEqual([])
    expect(work()).toEqual(before.work)
  })

  test.each(['same id on another file', 'other session', 'other Bot', 'other run'])(
    'checking a queue grants no access to a different owner (%s)', async change => {
      Object.defineProperty(FakeAcpClient.prototype, 'currentSessionId', { configurable: true, get: () => 'session-1' })
      await check(true)
      const { manager, vault } = days.app
      const { deps } = (days.app as unknown as { window: Window }).window
      const store = deps.sessionState as AiRunSessionStateStore
      const before = store.readClosed()
      const thread = manager.getChatThreads()!.find('claude', 'session-1')!
      expect(thread.checkedCard).toBeDefined()
      vault.files.delete(REPORT)
      if (change === 'same id on another file') days.app.aiTask('Report', 'tc-report', days.daily())
      if (change === 'other session') thread.sessionId = 'session-2'
      if (change === 'other Bot') thread.bot = 'Bots/Other'
      if (change === 'other run') thread.id = 'other-run'
      expect(manager.chatRecoveries()).toEqual([])
      expect(store.readClosed()).toEqual(before)
      expect(sent()).toEqual([REQUEST, 'First'])
      expect(days.timers()).toEqual([])
    },
  )

  function historyOnDevice() {
    const { device, window: { deps } } = days.app as unknown as { device: Device; window: Window }
    const file = { host: 'claude' as const, id: 'session-1', path: '/s/session-1.jsonl', size: 1, mtimeMs: 1 }
    const source: AgentSessionSource = {
      listFiles: async () => [file], lastMessageAt: async () => 1, resumeArgs: () => [],
      summarize: async () => ({ ...file, cwd: '/vault', title: 'Report' }),
    }
    deps.sessionHistory = new AgentSessionHistory(memorySessionFs('/home/me', { [file.path]: { content: 'x' } }, ['/vault']).fs,
      new Map([['claude', source]]), new SessionArchiveStore({}))
    Object.assign(days.app.vault.app, device.storage())
    const note = { path: 'Notes/Other.md' }
    Object.assign(days.app.vault.app.workspace, { getActiveFile: () => note, getMostRecentLeaf: () => ({ view: { file: note } }) })
    return device
  }

  async function closeStarting() {
    const tab = pane.view['chatTab']!
    const own = pane.tabs.find(name => name !== 'New chat')!
    await pane.press(own, 'close')
    await press('Stop and close', document.body)
    expect(pane.view['paneTabs'].includes(tab)).toBe(false)
  }

  const storedWords = () => days.app.manager.chatRecoveries().flatMap(copy => [copy.draft, ...copy.rows.map(row => row.text)])

  test('Send now closed during restart leaves one choice on a fresh load', async () => {
    Object.defineProperty(FakeAcpClient.prototype, 'currentSessionId', { configurable: true, get: () => 'session-1' })
    const device = historyOnDevice()
    await check(true)
    const ready = delayStart()
    await sendNow('Waiting')
    const tab = pane.view['chatTab']!
    expect(tab.resuming?.draft).toBe(tab.conversation!.queue.find(row => row.text === 'Waiting'))
    await closeStarting()
    ready()
    await drawn()
    expect(sent()).toEqual([REQUEST, 'First'])
    expect(days.timers()).toEqual([])
    const copies = storedWords().filter(word => word === 'Waiting')
    await pane.close()
    days.app.manager.prepareForRendererReload()
    await withFreshChat(device, async recover => {
      await recover()
      expect({ copies, input: pane.input.value, rows: rows().map(textOf), sent: sent() })
        .toEqual({ copies: ['Waiting'], input: '', rows: ['First', 'Waiting'], sent: [] })
      await press('Resume conversation')
      await recover()
      expect(pane.input.value).toBe('')
      expect(sent()).toEqual([])
      await sendNow('Waiting')
      await reply()
      expect(sent()).toEqual(['Waiting'])
      expect(storedWords()).not.toContain('Waiting')
    })
  })

  test.each(['before', 'starting', 'preparing', 'handoff', 'handed'].flatMap(stage =>
    [true, false].map(held => [stage, held] as const)))('one copy on close at %s (held: %s)', async (stage, held) => {
    Object.defineProperty(FakeAcpClient.prototype, 'currentSessionId', { configurable: true, get: () => 'session-1' })
    historyOnDevice()
    const resume = FakeAcpClient.prototype.resumeSession
    jest.spyOn(FakeAcpClient.prototype, 'resumeSession').mockImplementationOnce(function (this: FakeAcpClient, id) {
      this.events.onUpdate({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: REQUEST } })
      return resume.call(this, id)
    })
    await check(held)
    let release: (() => void) | undefined
    if (stage === 'before') {
      const ready = new Promise<void>(resolve => { release = resolve })
      jest.spyOn(pane.view['chatTab']!.conversation!, 'whenOpened').mockReturnValueOnce(ready)
    }
    if (stage === 'starting') release = delayStart()
    // The transferred row leaves the queue in the same turn as handoff.
    // Press × even in that synchronous gap. Confirmation can only follow it.
    const tab = pane.view['chatTab']!
    const atHandoff: boolean[] = []
    if (stage === 'handoff') {
      const prototype = ChatConversation.prototype as unknown as { record: ChatConversation['record'] }
      const record = prototype.record
      jest.spyOn(prototype, 'record').mockImplementation(function (this: ChatConversation, draft, change) {
        if (draft.text === 'Waiting' && change.handed) {
          atHandoff.push(this.queue.some(row => row.text === draft.text))
          pane.view.contentEl.querySelector<HTMLElement>('.ai-chat__open-tab.is-active .ai-chat__open-tab-close')!.click()
        }
        record.call(this, draft, change)
      })
    }
    if (stage === 'preparing') {
      const ready = new Promise<void>(resolve => { release = resolve })
      const prototype = ChatConversation.prototype as unknown as { toPrompt: ChatConversation['toPrompt'] }
      const prepare = prototype.toPrompt
      jest.spyOn(prototype, 'toPrompt').mockImplementationOnce(async function (this: ChatConversation, draft, client) {
        await ready
        return prepare.call(this, draft, client)
      })
    }
    if (held) await sendNow('Waiting')
    else await write('Waiting')
    if (stage === 'preparing' || stage === 'handed') {
      const chat = pane.view['chatTab']!.conversation!
      expect(chat.queue.some(row => row.text === 'Waiting')).toBe(held && stage === 'preparing')
      expect(chat.deliveries.some(row => row.text === 'Waiting' && row.handed)).toBe(stage === 'handed')
    }
    if (stage === 'handoff') {
      expect(atHandoff).toEqual([false])
      await press('Stop and close', document.body)
      expect(pane.view['paneTabs'].includes(tab)).toBe(false)
    } else await closeStarting()
    release?.()
    await drawn()
    expect(sent().filter(word => word === 'Waiting')).toHaveLength(stage === 'handed' || stage === 'handoff' ? 1 : 0)
    expect(storedWords().filter(word => word === 'Waiting')).toHaveLength(1)
    expect(pane.view['paneTabs'].flatMap(tab => tab.kind === 'chat' ? [
      tab.draft?.text, ...tab.conversation?.queue.map(row => row.text) ?? [],
    ] : [])).not.toContain('Waiting')
  })

  test.each(['another', 'equal', 'failure', 'stop', 'settings', 'image', 'caption'])('one place during Send now (%s)', async action => {
    Object.defineProperty(FakeAcpClient.prototype, 'currentSessionId', { configurable: true, get: () => 'session-1' })
    const device = historyOnDevice()
    const send = pane.send.bind(pane)
    jest.spyOn(pane, 'send').mockImplementation(async text => {
      if (text === 'Waiting' && (action === 'image' || action === 'caption')) {
        pane.view['screen']!.composer.restore({ text: '', attachments: [{ kind: 'image', name: 'p.png', mimeType: 'image/png', data: 'AAAA' }] })
        if (action === 'image') text = ''
      }
      await send(action === 'equal' && text === 'Another' ? 'Waiting' : text)
    })
    await check(true, action === 'another' || action === 'equal')
    if (action === 'failure') jest.spyOn(FakeAcpClient.prototype, 'start').mockRejectedValueOnce(new Error('offline'))
    const release = action === 'failure' ? undefined : delayStart()
    const tab = pane.view['chatTab']!
    const notices = days.notices().length
    await sendNow(action === 'image' ? 'p.png' : 'Waiting')
    if (action === 'settings') {
      const { sessionHistory } = (days.app as unknown as { window: Window }).window.deps
      device.more = () => ({ sessionHistory, chatThreads: new ChatThreadStore(device.storage()),
        listTaskNotes: () => days.app.vault.app.vault.getMarkdownFiles() })
      expect(sent()).toEqual([REQUEST, 'First'])
      days.app.manager.dispose()
      await pane.turnOff()
      expect([tab.saved?.text, ...tab.conversation!.queue.map(row => row.text)].filter(word => word === 'Waiting')).toHaveLength(1)
      await days.app.reload({ crash: true, view: false })
      pane.manager = days.app.manager
      pane.view.onAiTaskSettingsChanged()
    } else if (action === 'stop') {
      const view = days.app.views[0]
      await view.stopInstance(view.taskInstances.find(row => row.state === 'running')!)
    } else if (action !== 'failure') {
      expect(tab.resuming).toBeDefined()
      await closeStarting()
    }
    release?.()
    await drawn()
    expect(sent()).toEqual(action === 'settings' ? [] : [REQUEST, 'First'])
    if (action === 'settings') {
      expect([tab.draft?.text, ...tab.conversation!.queue.map(row => row.text)].filter(word => word === 'Waiting')).toHaveLength(1)
      pane.view['activeChats']().find(row => row.recover)!.recover!()
      await drawn()
      expect([pane.input.value, ...rows().map(textOf)].filter(word => word === 'Waiting')).toHaveLength(1)
      expect(sent()).toEqual([])
    } else if (action === 'failure' || action === 'stop') {
      expect([pane.input.value, ...rows().map(textOf)].filter(word => word === 'Waiting')).toHaveLength(1)
    } else {
      expect(storedWords().filter(word => word === 'Waiting' || word === 'Another')).toEqual(
        action === 'image' ? [] : action === 'caption' ? ['Waiting'] : ['Waiting', action === 'equal' ? 'Waiting' : 'Another'])
      if (action === 'image' || action === 'caption') {
        const added = days.notices().slice(notices)
        expect(added.filter(text => text.includes('Images were not saved'))).toHaveLength(1)
        expect(added.filter(text => text.includes('was not sent.'))).toHaveLength(action === 'image' ? 0 : 1)
      }
    }
  })

  test('closing Send now during startup keeps one copy and clears confirmed full access', async () => {
    Object.defineProperty(FakeAcpClient.prototype, 'currentSessionId', { configurable: true, get: () => 'session-1' })
    historyOnDevice()
    const resume = await check(true)
    await chooseFullAccess()
    const preview = pane.view['chatTab']!.conversation!
    expect(preview['modeForTask']).toBe('bypassPermissions')
    const change = jest.spyOn(FakeAcpClient.prototype, 'setConfigOption')
    const ready = delayStart()
    await sendNow('Waiting')
    expect(days.timers()).toHaveLength(1)
    await closeStarting()
    expect(preview['modeForTask']).toBeUndefined()
    ready()
    await drawn()
    expect(resume).toHaveBeenCalledTimes(1)
    expect(days.timers()).toEqual([])
    expect(sent()).toEqual([REQUEST, 'First'])
    expect(change.mock.calls.map(([, value]) => value)).not.toContain('bypassPermissions')
    expect(storedWords().filter(word => word === 'Waiting')).toEqual(['Waiting'])
    expect(pane.view['paneTabs'].flatMap(tab => tab.kind === 'chat'
      ? [tab.draft?.text, ...tab.conversation?.queue.map(row => row.text) ?? []] : [])).not.toContain('Waiting')
  })

  async function sendFromHistory(replaced: boolean) {
    Object.defineProperty(FakeAcpClient.prototype, 'currentSessionId', { configurable: true, get: () => 'session-1' })
    const device = historyOnDevice()
    const { sessionHistory } = (days.app as unknown as { window: Window }).window.deps
    device.more = () => ({ sessionHistory, chatThreads: new ChatThreadStore(device.storage()),
      listTaskNotes: () => days.app.vault.app.vault.getMarkdownFiles() })
    heal()
    await started()
    await reply()
    days.app.wait(5)
    await pane.close()
    pane.view['closed'].clear()
    await days.reopen(5)
    await openPane()
    const refresh = () => days.app.views[0].reloadTasksAndRestore({ runBoundaryCheck: false, queueIfInProgress: true })
    await refresh()
    await stopTask()
    days.app.wait(10)
    if (replaced) {
      days.app.vault.files.delete(REPORT)
      days.app.aiTask('Report', 'tc-other', days.daily())
    }
    await refresh()
    const before = days.logged()
    const { history, folder } = days.app.manager.getSessionHistory()!
    await history.refresh()
    const { items } = await history.page({ folder: folder, limit: 5 })
    await pane.view['openPast'](items[0])
    await drawn()
    expect(pane.view['shown']?.kind).toBe('past')
    await write('Later words')
    expect(sent()).toEqual(['Later words'])
    expect(days.timers()).toHaveLength(replaced ? 0 : 1)
    expect(days.live().map(run => run.taskPath)).toEqual([replaced ? '' : REPORT])
    await reply()
    return before
  }

  test.each([true, false])('history uses the original task identity after reload (replacement: %s)', async replaced => {
    const before = await sendFromHistory(replaced)
    await closeChatRun(days.app.plugin, days.live()[0].id)
    await drawn()
    if (replaced) expect(days.logged()).toEqual(before)
  })

  async function withFreshChat(device: Device, verify: (recover: () => Promise<void>) => Promise<void>) {
    const saved = JSON.parse(JSON.stringify([...device.stored])) as [string, unknown][]
    days.end()
    await jest.isolateModulesAsync(async () => {
      const fresh = jest.requireActual<typeof import('../earlierChatHarness')>('../earlierChatHarness')
      const { ChatPane: FreshPane } = jest.requireActual<typeof import('./chatPane')>('./chatPane')
      const { ChatView: FreshView } = jest.requireActual<typeof import('@/features/ai-task/ui/chat/ChatView')>('@/features/ai-task/ui/chat/ChatView')
      const { ChatThreadStore: Threads } = jest.requireActual<typeof import('@/features/ai-task/chat/ChatThreadStore')>('@/features/ai-task/chat/ChatThreadStore')
      const { FakeAcpClient: Agent } = jest.requireActual<typeof import('./fakeAcpClient')>('./fakeAcpClient')
      Object.defineProperty(Agent.prototype, 'currentSessionId', { configurable: true, get: () => 'session-1' })
      days = new fresh.EarlierChat()
      const { app } = days
      app.aiTask('Report', 'tc-report', days.daily())
      const next = historyOnDevice()
      for (const [key, value] of saved) next.stored.set(key, value)
      const { sessionHistory } = (app as unknown as { window: Window }).window.deps
      next.more = () => ({ sessionHistory, chatThreads: new Threads(next.storage()), listTaskNotes: () => app.vault.app.vault.getMarkdownFiles() })
      await app.reload({ crash: true, view: false })
      days['ready']()
      await app.openView()
      pane = new FreshPane()
      Object.assign(pane, { app: app.vault.app })
      pane.manager = app.manager
      const register = FreshView.prototype.registerEvent
      jest.spyOn(FreshView.prototype, 'registerEvent').mockImplementation(function (this: ChatView, ref) {
        register.call(this, typeof ref === 'function' ? ref : () => app.vault.app.vault.offref(ref))
      })
      Object.assign(app.vault.app.metadataCache, { on: () => () => undefined })
      const { workspace } = app.vault.app
      const leaves = workspace.getLeavesOfType.bind(workspace)
      Object.assign(workspace, { offref: () => undefined, iterateAllLeaves: () => undefined,
        getLeavesOfType: (type: string) => type === VIEW_TYPE_AI_CHAT ? [{ view: pane.view }] : leaves(type) })
      await pane.open()
      const { resumeChatTask: resume } = jest.requireActual<typeof import('@/features/goal/resumeSessionTask')>('@/features/goal/resumeSessionTask')
      pane.view['host'].resumeTask = chat => resume(app.plugin, chat)
      const recover = async () => {
        pane.view['activeChats']().find(row => row.recover)!.recover!()
        await drawn()
      }
      await verify(recover)
    })
  }

  test.each(['list quit', 'list crash', 'run crash', 'pane closed', 'Remove', 'Edit'])(
    'Send now has one owner away from the original queue (%s)', async action => {
      Object.defineProperty(FakeAcpClient.prototype, 'currentSessionId', { configurable: true, get: () => 'session-1' })
      const device = historyOnDevice()
      await check(true)
      const list = action.startsWith('list')
      if (list) Object.assign(days.app.vault.app.workspace, { getMostRecentLeaf: () => days.app.views[0].leaf })
      let fail!: (error: Error) => void
      jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementationOnce(() => new Promise<void>((_, reject) => { fail = reject }))
      const original = pane.view['conversation']!
      await sendNow('Waiting')
      expect(original.queue.map(row => row.text)).toContain('Waiting')
      if (list) {
        await pane.showList()
        await drawn()
      } else if (action === 'run crash') {
        await pane.openRun(days.live().find(run => run.taskPath)!.id)
        await drawn()
      } else {
        if (action === 'pane closed') await pane.close()
        else {
          const row = rows().find(each => textOf(each) === 'Waiting')!
          row.querySelector<HTMLElement>(`[aria-label="${action}"]`)!.click()
          await drawn()
        }
        fail(new Error('offline'))
        await drawn()
        if (!pane.isOpen) {
          await openPane()
          await pane.openRun(days.live()[0].id)
          await drawn()
        }
      }
      const edited = action === 'Edit'
      const kept = !edited && action !== 'Remove'
      expect(original.queue.filter(row => row.text === 'Waiting')).toHaveLength(kept ? 1 : 0)
      const before = pane.view.contentEl.querySelector<HTMLTextAreaElement>('.ai-chat__input')?.value ?? ''
      expect(sent()).toEqual([REQUEST, 'First'])
      if (!action.endsWith('crash')) {
        await pane.close()
        days.app.manager.prepareForRendererReload()
      }
      await withFreshChat(device, async recover => {
        const box = pane.input.value
        await recover()
        expect({ before, box, waiting: rows().map(textOf), sent: sent() }).toEqual({
          before: edited ? 'Waiting' : '', box: edited ? 'Waiting' : '',
          waiting: kept ? ['First', 'Waiting'] : ['First'], sent: [],
        })
        if (kept) {
          await press('Resume conversation')
          await recover()
          await sendNow('Waiting')
          await reply()
          expect(sent()).toEqual(['Waiting'])
          expect(storedWords()).not.toContain('Waiting')
        }
      })
    })

  test('two simultaneous checks share one task launch and one timer', async () => {
    heal()
    historyOnDevice()
    await started()
    await reply()
    days.app.wait(5)
    await stopTask()
    days.app.wait(10)
    await days.app.views[0].reloadTasksAndRestore({ runBoundaryCheck: false, queueIfInProgress: true })
    const { history, folder } = days.app.manager.getSessionHistory()!
    await history.refresh()
    const { items } = await history.page({ folder, limit: 5 })
    jest.spyOn(days.app.manager, 'readPastChat').mockImplementation(async session => ({ session, version: '1', items: [] }))
    const first = pane
    await first.view['openPast'](items[0])
    await openPane()
    await pane.view['openPast'](items[0])
    await drawn()
    const manager = days.app.manager
    const resume = manager.resumeAgentSession.bind(manager)
    let ready!: () => void
    const gate = new Promise<void>(resolve => { ready = resolve })
    const starts = jest.spyOn(manager, 'resumeAgentSession').mockImplementation(async options => {
      await gate
      return resume(options)
    })
    const before = days.logged().length
    for (const view of [first, pane]) {
      expect(view.view['shown']?.kind).toBe('past')
      expect(view.view['conversation']!.phase.kind).toBe('ended')
      view.write('/')
      view.view.contentEl.querySelector<HTMLButtonElement>('.ai-chat__slash-check')!.click()
    }
    ready()
    await drawn()
    const checked = { starts: starts.mock.calls.length, live: days.live().length, timers: days.timers().length, sent: sent() }
    await first.send('One')
    await drawn()
    await write('Two')
    const pending = days.live().flatMap(run => manager.getConversation(run.id)!.queue.map(row => row.text))
    for (let i = 0; i < 2; i++) {
      days.app.agents.filter(a => a.isRunning).forEach(a => a.finish())
      await drawn()
    }
    const running = days.live()
    const active = { live: running.length, timers: days.timers().length, sent: sent(),
      left: running.flatMap(run => manager.getConversation(run.id)!.queue.map(row => row.text)) }
    for (const run of running) await closeChatRun(days.app.plugin, run.id)
    await drawn()
    await first.close()
    expect({ checked, pending, active, logs: days.logged().length - before }).toEqual({
      checked: { starts: 1, live: 1, timers: 0, sent: [REQUEST] }, pending: ['Two'],
      active: { live: 1, timers: 1, sent: [REQUEST, 'One', 'Two'], left: [] }, logs: 1,
    })
  })

  test.each(['stop', 'reload'])('history keeps the original task identity through a chat-only run (%s)', async action => {
    const before = await sendFromHistory(true)
    const id = days.live()[0].id
    if (action === 'reload') await restart(id)
    else {
      await closeChatRun(days.app.plugin, id)
      await drawn()
    }
    const delivered = action === 'reload' ? [] : ['Later words']
    for (const text of ['Second', 'Third']) {
      await write(text)
      delivered.push(text)
      const timers = days.timers()
      const live = days.live().map(run => [run.taskPath, run.taskId])
      await reply()
      await closeChatRun(days.app.plugin, days.live()[0].id)
      await drawn()
      expect({ timers, live, sent: sent(), log: days.logged(), other: work().entries.filter(
        entry => (entry as { taskId?: string }).taskId === 'tc-other',
      ) }).toEqual({ timers: [], live: [['', undefined]], sent: delivered, log: before, other: [] })
    }
  })
})

test.each(['send', 'check'])('a simultaneous project reply and sidebar %s run the task and its timer once', async action => {
  heal()
  const { app } = days
  const { device, window: { deps } } = app as unknown as { device: Device; window: Window }
  const file = { host: 'claude' as const, id: 'session-1', path: '/s/session-1.jsonl', size: 1, mtimeMs: 1 }
  const source: AgentSessionSource = {
    listFiles: async () => [file], lastMessageAt: async () => 1, resumeArgs: () => [],
    summarize: async () => ({ ...file, cwd: '/vault', title: 'Report' }),
  }
  deps.sessionHistory = new AgentSessionHistory(memorySessionFs('/home/me', { [file.path]: { content: 'x' } }, ['/vault']).fs,
    new Map([['claude', source]]), new SessionArchiveStore({}))
  Object.assign(app.vault.app, device.storage())
  const id = await started()
  await reply()
  app.wait(5)
  await stopTask()
  app.wait(10)
  const { manager } = app
  const project = 'Projects/Report.md'
  const thread = manager.getChatThreads()!.find('claude', file.id)!
  Object.assign(thread, { project })
  await app.views[0].reloadTasksAndRestore({ runBoundaryCheck: false, queueIfInProgress: true })
  const { history, folder } = manager.getSessionHistory()!
  await history.refresh()
  const { items } = await history.page({ folder, limit: 5 })
  jest.spyOn(manager, 'readPastChat').mockImplementation(async session => ({ session, version: '1', items: [] }))
  await pane.view['openPast'](items[0])
  const host = pane.view['host']
  const fixed = new ChatView(pane.view.leaf, host, undefined, { id, project, permission: jest.fn() })
  await fixed.onOpen()
  await drawn()
  try {
    expect(days.timers()).toHaveLength(0)
    const before = days.logged().length
    const task = jest.spyOn(host, 'resumeTask')
    const input = fixed.contentEl.querySelector('textarea')!
    input.value = 'Project reply'
    input.dispatchEvent(new Event('input'))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    if (action === 'send') await pane.send('Sidebar reply')
    else {
      pane.write('/')
      el().querySelector<HTMLButtonElement>('.ai-chat__slash-check')!.click()
    }
    await drawn()
    expect(task).toHaveBeenCalledTimes(1)
    expect(thread.task).toBe(REPORT)
    expect(task.mock.calls[0][0].taskPath).toBe(REPORT)
    expect(days.live()).toHaveLength(1)
    expect(days.timers()).toHaveLength(1)
    await reply()
    if (action === 'send') await reply()
    expect(sent()).toEqual([REQUEST, 'Project reply', ...(action === 'send' ? ['Sidebar reply'] : [])])
    await closeChatRun(app.plugin, days.live()[0].id)
    await drawn()
    expect(days.timers()).toEqual([])
    expect(days.logged().length - before).toBe(1)
  } finally {
    await fixed.onClose()
  }
})

async function pastProjectThread() {
  heal()
  const { app } = days
  const { device, window: { deps } } = app as unknown as { device: Device; window: Window }
  const file = { host: 'claude' as const, id: 'session-1', path: '/s/session-1.jsonl', size: 1, mtimeMs: 1 }
  const source: AgentSessionSource = {
    listFiles: async () => [file], lastMessageAt: async () => 1, resumeArgs: () => [],
    summarize: async () => ({ ...file, cwd: '/vault', title: 'Report' }),
  }
  deps.sessionHistory = new AgentSessionHistory(memorySessionFs('/home/me', { [file.path]: { content: 'x' } }, ['/vault']).fs,
    new Map([['claude', source]]), new SessionArchiveStore({}))
  Object.assign(app.vault.app, device.storage())
  const id = await started()
  await reply()
  app.wait(5)
  await stopTask()
  app.wait(10)
  const { manager } = app
  const project = 'Projects/Report.md'
  const thread = manager.getChatThreads()!.find('claude', file.id)!
  Object.assign(thread, { project })
  await app.views[0].reloadTasksAndRestore({ runBoundaryCheck: false, queueIfInProgress: true })
  const { history, folder } = manager.getSessionHistory()!
  await history.refresh()
  const { items } = await history.page({ folder, limit: 5 })
  jest.spyOn(manager, 'readPastChat').mockImplementation(async session => ({ session, version: '1', items: [] }))
  const host = pane.view['host']
  host.stop = record => closeChatRun(app.plugin, record.id)
  host.cancelStart = record => closeChatRun(app.plugin, record.id, true)
  const open = async () => {
    const view = new ChatView(pane.view.leaf, host, undefined, { id, project, permission: jest.fn() })
    await view.onOpen()
    await drawn()
    return view
  }
  const side = async () => {
    await pane.view['openPast'](items[0])
    await drawn()
    return pane.view
  }
  return { open, side, before: days.logged().length }
}

function writeReply(view: ChatView, text: string, send = true) {
  const input = view.contentEl.querySelector('textarea')!
  input.value = text
  input.dispatchEvent(new Event('input'))
  if (send) input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
}

function connectPane(view: ChatView) {
  const state = view['screen']!.composer['options'].connection
  if (!state || !('connect' in state)) throw new Error('No connection button')
  state.connect()
}

test.each(['tab', 'list'])('sidebar %s close confirms and logs once while a project thread stays open', async where => {
  const { open, side, before } = await pastProjectThread()
  const right = await side()
  const thread = await open()
  try {
    writeReply(thread, 'Go')
    await drawn()
    await reply()
    days.app.wait(5)
    expect(days.timers()).toHaveLength(1)
    writeReply(thread, 'Unfinished', false)
    const confirm = jest.spyOn(right as unknown as { confirmStop(): Promise<boolean> }, 'confirmStop').mockResolvedValue(true)
    await right['closeChat']('Report', days.live()[0].id, where === 'tab' ? right['chatTab']! : undefined)
    await drawn()
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(days.live()).toHaveLength(0)
    expect(days.timers()).toHaveLength(0)
    expect(days.logged().length - before).toBe(1)
    expect(thread['conversation']?.phase.kind).toBe('ended')
    expect(thread.contentEl.querySelector('textarea')?.value).toBe('Unfinished')
    writeReply(thread, 'Again')
    await drawn()
    expect(sent()).toEqual([REQUEST, 'Go', 'Again'])
    expect(days.live()).toHaveLength(1)
    expect(days.timers()).toHaveLength(1)
    await reply()
    days.app.wait(3)
    await closeChatRun(days.app.plugin, days.live()[0].id)
    await drawn()
    expect(days.logged().length - before).toBe(2)
  } finally {
    await thread.onClose()
  }
})

describe.each(['reopened thread', 'other thread', 'sidebar', 'thread from sidebar'])('send from %s after closing the connecting pane', where => {
  test.each(['during', 'after'])('%s connection, start and log exactly one task', async when => {
    const { open, side, before } = await pastProjectThread()
    const starter = where === 'thread from sidebar' ? await side() : await open()
    const manager = days.app.manager
    const resume = manager.resumeAgentSession.bind(manager)
    let go!: () => void
    const gate = new Promise<void>(resolve => { go = resolve })
    jest.spyOn(manager, 'resumeAgentSession').mockImplementation(async options => {
      await gate
      return resume(options)
    })
    connectPane(starter)
    await drawn()
    const close = () => starter === pane.view ? pane.close() : starter.onClose()
    if (where === 'reopened thread') await close()
    const sender = where === 'sidebar' ? await side() : await open()
    try {
      if (when === 'during') writeReply(sender, 'Words')
      else connectPane(sender)
      await drawn()
      if (where !== 'reopened thread') await close()
      go()
      await drawn()
      if (when === 'after') writeReply(sender, 'Words')
      await drawn()
      expect(sent()).toEqual([REQUEST, 'Words'])
      expect(days.live()).toHaveLength(1)
      expect(days.live()[0].taskPath).toBe(REPORT)
      expect(days.timers()).toHaveLength(1)
      await reply()
      days.app.wait(5)
      await closeChatRun(days.app.plugin, days.live()[0].id)
      await drawn()
      expect(days.timers()).toEqual([])
      expect(days.logged().length - before).toBe(1)
    } finally {
      go()
      if (sender !== pane.view) await sender.onClose()
    }
  })
})
