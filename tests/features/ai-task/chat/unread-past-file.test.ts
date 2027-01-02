/** What a card says of the file of a past chat: that it is there, that it is gone, or neither. */
import type { WorkspaceLeaf } from 'obsidian'
import type { AgentSessionSource, SessionFileSystem } from '@/features/ai-task/sessions/AgentSessionTypes'
import { AcpRequestError } from '@/features/ai-task/acp/AcpConnection'
import { ChatView } from '@/features/ai-task/ui/chat/ChatView'
import { World } from '../chatTabs/chatTabsWorld'
import { FakeAcpClient } from './fakeAcpClient'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('../chatTabs/fakeObsidian')>('../chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')),
)

type File = 'there' | 'gone' | 'locked' | 'of an AI whose files are not known'
/** What is on the disk now. */
let file: File
let world: World
const views: ChatView[] = []
const pass = () => world.pass(600)
const failure = (code: string) => Object.assign(new Error(`${code}: /sessions/past.jsonl`), { code })

beforeEach(() => {
  jest.useFakeTimers()
  file = 'there'
  const inside = World.prototype as unknown as { disk(): SessionFileSystem; sourceOf(host: string): AgentSessionSource }
  const { disk, sourceOf } = inside
  jest.spyOn(inside, 'disk').mockImplementation(function (this: World) {
    const fs = disk.call(this)
    return {
      ...fs,
      stat: (path) => (file === 'gone' && path.endsWith('.jsonl') ? Promise.resolve(null) : fs.stat(path)),
      readRange: (path, ...range) => (file === 'gone' ? Promise.reject(failure('ENOENT')) : fs.readRange(path, ...range)),
    }
  })
  jest.spyOn(inside, 'sourceOf').mockImplementation(function (this: World, host) {
    const source = sourceOf.call(this, host)
    // Asked each time: the disk changes while the chat is open.
    return Object.defineProperty({ ...source }, 'conversationUpdates', {
      get: () => {
        if (file === 'of an AI whose files are not known') return undefined
        return file === 'locked' ? () => Promise.reject(failure('EPERM')) : source.conversationUpdates
      },
    })
  })
  world = new World()
})

afterEach(async () => {
  for (const view of views.splice(0)) await view.onClose()
  while (world.panes.length) world.closePane()
  world.turnOff()
  jest.restoreAllMocks()
  jest.useRealTimers()
})

const places: Record<string, () => Promise<ChatView>> = {
  'the right sidebar': async () => {
    world.canRead = true
    const now = file
    file = 'there'
    world.openPane()
    await pass()
    await world.pane!.view.openShared('old-run')
    await pass()
    world.canRead = false
    file = now
    world.reload()
    await pass()
    return world.pane!.view
  },
  'a Bot': async () => {
    world.reopenBotThread()
    world.openPane(true)
    await pass()
    return world.pane!.view
  },
  'a project thread': async () => {
    const host = world['host']()
    const project = world.manager!.getChatThreads()!.find('claude', 'past-b')!.project!
    const view = new ChatView({ app: host.app } as unknown as WorkspaceLeaf, host, undefined, { id: 'old-run', project, permission: jest.fn() })
    views.push(view)
    document.body.append(view.containerEl)
    await view.onOpen()
    await pass()
    return view
  },
}

const cardOf = (view: ChatView) => view.contentEl.querySelector('.ai-chat__card.is-unread')
const button = (view: ChatView) => Array.from(view.contentEl.querySelectorAll<HTMLButtonElement>('button')).find((each) => each.textContent === 'Read again')
const refuse = () => jest.spyOn(FakeAcpClient.prototype, 'resumeSession').mockRejectedValue(new Error('Resource not found'))
async function readAgain(view: ChatView): Promise<void> {
  button(view)!.click()
  await pass()
}

const UNREAD = 'This conversation could not be read here'
const GONE = 'No record of this conversation was found on this computer'
const KEPT = 'Nothing was deleted'
const NOT_FOUND = 'Claude was asked too, and did not find it.'

describe.each(Object.keys(places))('the card of a past chat that is not shown, in %s', (place) => {
  const open = places[place]

  test('says that nothing was deleted when its file is there', async () => {
    const view = await open()
    expect(cardOf(view)?.textContent).toContain(UNREAD)
    expect(cardOf(view)?.textContent).toContain(KEPT)
  })

  test.each<File>(['locked', 'of an AI whose files are not known'])('says nothing of its file when that is %s', async (is) => {
    file = is
    const view = await open()
    expect(cardOf(view)?.textContent).toContain(UNREAD)
    expect(cardOf(view)?.textContent).not.toContain(KEPT)
    expect(cardOf(view)?.textContent).not.toContain(GONE)
    expect(button(view)?.disabled).toBe(false)
  })

  test('says that none was found when its file is gone, also after its AI does not know it', async () => {
    const view = await open()
    file = 'gone'
    refuse()
    await readAgain(view)
    for (let turn = 0; turn < 2; turn += 1) {
      expect(cardOf(view)?.textContent).toContain(GONE)
      expect(cardOf(view)?.textContent).toContain('may have deleted')
      expect(cardOf(view)?.textContent).toContain(NOT_FOUND)
      expect(cardOf(view)?.textContent).not.toContain(KEPT)
      expect(cardOf(view)?.textContent).not.toContain(UNREAD)
      expect(Array.from(cardOf(view)!.querySelectorAll('.mod-cta'), (el) => el.textContent)).toEqual(['Read again'])
      // It is looked for again, and its AI asked again.
      await readAgain(view)
    }
    expect(world.processes.flatMap(({ messages }) => messages)).toEqual([])
  })

  test('says that none was found as soon as that is known, when no AI can be asked', async () => {
    const view = await open()
    file = 'gone'
    jest.spyOn(world.manager!, 'resumeAgentSession').mockRejectedValue(new Error('no'))
    await readAgain(view)
    expect(cardOf(view)?.textContent).toContain(GONE)
    expect(cardOf(view)?.textContent).not.toContain(KEPT)
  })

  test('does not go on saying that nothing was deleted when its AI does not know it', async () => {
    const view = await open()
    refuse()
    for (let turn = 0; turn < 2; turn += 1) {
      await readAgain(view)
      expect(cardOf(view)?.textContent).toContain(UNREAD)
      expect(cardOf(view)?.textContent).toContain(NOT_FOUND)
      expect(cardOf(view)?.textContent).not.toContain(KEPT)
    }
  })
})

describe('the card of a chat of which something may be missing', () => {
  const PART = 'Some of this conversation may be missing here'
  /** One that its AI has said, and whose file changed since. */
  async function open(): Promise<ChatView> {
    world.reopenBotThread()
    world.openPane(true)
    await pass()
    const { view } = world.pane!
    await view.closeBotChat('bot-run')
    await pass()
    view.openBotChat('bot-run')
    await pass()
    world.sessions.get('past-bot')!.said.push({ by: 'agent', text: 'Said since' })
    return view
  }

  test.each<[File, boolean]>([['there', true], ['locked', false]])('says that nothing was deleted only when its file is there: %s', async (is, isKept) => {
    const view = await open()
    file = is
    view['openTab']('bot-run')
    await pass()
    expect(cardOf(view)?.textContent).toContain(PART)
    expect(cardOf(view)?.textContent?.includes(KEPT)).toBe(isKept)
  })

  test('says that no file was found when it is gone', async () => {
    const view = await open()
    view['openTab']('bot-run')
    await pass()
    file = 'gone'
    jest.spyOn(world.manager!, 'resumeAgentSession').mockRejectedValue(new Error('no'))
    await readAgain(view)
    expect(cardOf(view)?.textContent).toContain(PART)
    expect(cardOf(view)?.textContent).toContain(GONE)
    expect(cardOf(view)?.textContent).not.toContain(KEPT)
  })
})

describe.each(Object.keys(places))('a past chat that neither this computer nor its AI has, in %s', (place) => {
  const nameIn = () => world.pane?.tabs.map(({ name }) => name)
  /** As an agent answers, and as the error comes when it stopped over it. */
  const errors = { 'its AI goes on': () => new AcpRequestError(-32002, 'Resource not found'), 'its AI stopped': () => new Error('Resource not found: past') }

  test.each(Object.keys(errors) as (keyof typeof errors)[])('keeps its name, and says once that its AI did not find it either: %s', async (how) => {
    const view = await places[place]()
    const names = nameIn()
    const title = view['chatTab']?.title
    file = 'gone'
    jest.spyOn(FakeAcpClient.prototype, 'resumeSession').mockRejectedValue(errors[how]())
    for (let turn = 0; turn < 2; turn += 1) {
      await readAgain(view)
      expect(nameIn()).toEqual(names)
      expect(view['chatTab']?.title).toBe(title)
      const shown = view.contentEl.textContent ?? ''
      expect(shown).not.toContain('Resource not found')
      expect(shown.split(NOT_FOUND)).toHaveLength(2)
      // Only the button is left of what was said before it was pressed.
      expect(shown.split('Read again')).toHaveLength(2)
    }
  })
})

test('another failure of its AI keeps its own words, and may be tried again', async () => {
  const view = await places['a Bot']()
  file = 'gone'
  jest.spyOn(FakeAcpClient.prototype, 'resumeSession').mockRejectedValue(new Error('The disk is full'))
  await readAgain(view)
  expect(cardOf(view)?.textContent).toContain('The disk is full')
  expect(cardOf(view)?.textContent).toContain('looks for it once more')
  expect(cardOf(view)?.textContent).not.toContain(NOT_FOUND)
})
