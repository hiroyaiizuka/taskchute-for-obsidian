import { BotNoteFollower } from '@/features/ai-task/chat/BotNoteFollower'
import { AI_TASK_HOSTS } from '@/features/ai-task/types'
import { BotChats } from '@/features/bot/BotChats'
import { BotRunner } from '@/features/bot/BotRunner'
import type { BotPlugin, BotService } from '@/features/bot/BotService'
import { BotStore } from '@/features/bot/BotStore'
import { AgentProcess, World } from '@tests/features/ai-task/chatTabs/chatTabsWorld'
import { BotVault } from './botVault'

/** The Web Locks of one vault: one holder each, whichever window asks. */
export class FakeLocks {
  private readonly held = new Set<string>()

  async request(name: string, _options: { ifAvailable: true }, callback: (lock: object | null) => unknown): Promise<void> {
    await Promise.resolve()
    if (this.held.has(name)) return void (await callback(null))
    this.held.add(name)
    await callback({ name })
    this.held.delete(name)
  }
}

export const MODES = (currentValue: string, values: readonly string[]) => [
  {
    type: 'select',
    id: 'mode',
    name: 'Mode',
    category: 'mode',
    currentValue,
    options: values.map((value) => ({ value, name: value })),
  },
]

const DEFAULT_AGENT_MODES: Record<'claude' | 'codex', ReturnType<typeof MODES>> = {
  claude: MODES('auto', ['default', 'auto', 'bypassPermissions']),
  codex: MODES('agent', ['workspace-write', 'agent', 'agent-full-access']),
}

export const TASK = {
  name: 'Cleanup',
  prompt: 'Clean up.',
  on: true,
  days: [1],
  times: ['09:00'],
  kind: 'ai-task' as const,
  aiHost: 'claude' as const,
  aiPermission: 'auto' as const,
}

let world: World | null = null

/** Closes what `createHarness` opened. */
export function leaveWorld(): void {
  if (world) {
    while (world.panes.length > 0) world.closePane()
    world.turnOff()
    world = null
  }
  World.leave = 'handled'
}

/** `opening` holds every agent back while it starts. */
export async function createHarness(now = new Date(2027, 0, 4, 9, 5), opening?: () => Promise<void>) {
  jest.setSystemTime(now)
  world = new World(AI_TASK_HOSTS)
  world.canRead = true
  jest.setSystemTime(now)

  jest.spyOn(AgentProcess.prototype, 'start').mockImplementation(async function (this: AgentProcess) {
    if (this.host === 'claude' || this.host === 'codex') {
      this.configOptions = DEFAULT_AGENT_MODES[this.host] as never
    }
    await opening?.()
    this.isRunning = true
  })

  const vault = new BotVault()
  const store = new BotStore(vault.app, vault.paths)
  const plugin: BotPlugin = {
    app: vault.app,
    pathManager: vault.paths as never,
    settings: {
      aiTaskEnabled: true,
      activeRunnerMachineId: 'here',
      aiTaskDefaultHost: 'claude',
      aiTaskEnabledHosts: ['claude', 'codex'],
    } as never,
    licenseManager: { isActive: () => true },
    aiTaskManager: world.manager,
    saveSettings: jest.fn().mockResolvedValue(undefined),
    loadData: jest.fn().mockResolvedValue(null),
  } as unknown as BotPlugin

  const runner = new BotRunner(plugin, store)
  const chats = new BotChats(plugin, store)
  plugin.bots = { store, runner, chats } as unknown as BotService
  world.isOfSchedule = (botId, chatRunId) => chats.isOfSchedule(botId, chatRunId)
  runner['machineId'] = 'here'

  const managerDeps = world.manager!['deps']
  managerDeps.chatOriginProvider!.getBotInstructions = (room, runId) => chats.instructions(room, runId)
  managerDeps.recordChat = (conversation, thread) => {
    const notes = new BotNoteFollower(conversation, (blockId, code) => {
      const room = thread()?.bot
      if (room !== undefined) chats.writeNotes(room, blockId, code)
    })
    return { look: () => notes.look() }
  }

  let bot = await store.create('Course', [])
  for (const builtin of bot.jobs) {
    await store.changeJob(bot, builtin, { on: false })
  }
  bot = store.bot(bot.id)!
  return { world, vault, store, plugin, runner, chats, bot }
}

export function setHandledBefore(vault: BotVault, botId: string, jobId: string, days: readonly number[], times: readonly string[], before: Date) {
  const prev = (vault.app.loadLocalStorage('taskchute-plus.bot-handled.v1') ?? {}) as Record<string, unknown>
  vault.app.saveLocalStorage('taskchute-plus.bot-handled.v1', {
    ...prev,
    [`${botId}:${jobId}`]: { at: before.getTime(), times: `${days.join()} ${times.join()}` },
  })
}
