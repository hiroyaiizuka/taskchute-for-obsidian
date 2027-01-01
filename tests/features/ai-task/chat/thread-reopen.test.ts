import { ThreadMarkStore } from '@/features/coordinator/threadMarks'
import { BotVault } from '@tests/features/bot/botVault'
import { ACTIONS } from '../chatTabs/chatTabsActions'
import { World } from '../chatTabs/chatTabsWorld'

jest.mock('obsidian', () => jest.requireActual('../chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')))

const project = 'A/Project.md'
const host = 'claude'
const cwd = '/vault'
let world: World
let marks: ThreadMarkStore
let files: BotVault

beforeEach(() => {
  jest.useFakeTimers()
  world = new World()
  files = new BotVault()
  files.add(project, '')
  marks = new ThreadMarkStore(files.app.vault, () => 'TaskChute/AI/Chats', files.paths.ensureFolderExists)
  Object.assign(world.manager!['deps'], { threadMarks: marks })
})

afterEach(() => {
  world.turnOff()
  jest.useRealTimers()
})

async function open() {
  const manager = world.manager!
  const record = await manager.startAgentSession({ host, project, cwd, prompt: 'initial', name: 'Chat' })
  await world.pass(100)
  const agent = world.processes[0]
  const closedAt = Date.now()
  await marks.close(record.id, closedAt)
  agent.reply()
  await world.pass(100)
  expect(await marks.read(record.id)).toEqual({ closedAt })
  return { manager, record, agent, chat: manager.getConversation(record.id)!, closedAt }
}

test('only a confirmed composer follow-up clears the close mark, keeping the pin', async () => {
  const { record, agent, closedAt } = await open()
  await marks.setPinned(record.id, closedAt)
  world.openPane()
  const pane = world.pane!
  pane.view.openRun(record.id)
  await world.pass(100)
  pane.input!.value = 'follow up'
  pane.input!.dispatchEvent(new Event('input'))
  expect(ACTIONS.send(world, pane)).toEqual({ sent: true })
  await world.pass(100)
  expect(agent.messages).toEqual(['initial', 'follow up'])
  agent.say('partial')
  expect(await marks.read(record.id)).toEqual({ closedAt, pinnedAt: closedAt })
  agent.reply()
  await world.pass(100)
  expect(await marks.read(record.id)).toEqual({ pinnedAt: closedAt })
})
