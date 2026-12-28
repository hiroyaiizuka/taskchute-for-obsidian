import { BotRunner } from '@/features/bot/BotRunner'
import type { BotPlugin } from '@/features/bot/BotService'
import { BotStore } from '@/features/bot/BotStore'
import { BotVault } from './botVault'

jest.mock('obsidian', () => ({
  ...jest.requireActual<Record<string, unknown>>('obsidian'),
  stringifyYaml: (value: unknown) => jest.requireActual<{ stringify: (value: unknown) => string }>('yaml').stringify(value),
}))
jest.mock('@/features/log/services/ExecutionLogService', () => ({ ExecutionLogService: jest.fn() }))
jest.mock('@/features/bot/botDigest', () => ({ readBotDigest: async () => ({ text: '', targets: new Map() }) }))

async function afterTenRuns() {
  const vault = new BotVault()
  const store = new BotStore(vault.app, vault.paths)
  const bot = await store.create('Course', [])
  for (let i = 0; i < 10; i++) await store.addRun(bot, { kind: 'patrol', status: 'done', skipped: null })
  const ask = jest.fn()
  const plugin = {
    app: vault.app,
    settings: { aiTaskEnabled: true, activeRunnerMachineId: 'here', aiTaskDefaultHost: 'claude' },
    licenseManager: { isActive: () => true },
    bots: { store },
    aiTaskManager: { ask },
  } as unknown as BotPlugin
  const runner = new BotRunner(plugin, store)
  runner['machineId'] = 'here'
  return { store, bot, runner, ask, plugin }
}

test('the eleventh patrol of the day runs once even when started twice together', async () => {
  const { store, bot, runner, ask } = await afterTenRuns()
  ask.mockResolvedValue('{"cards":[],"suggestions":[]}')
  await Promise.all([runner.run(bot, bot.jobs[0]), runner.run(bot, bot.jobs[0])])
  expect(store.runs(bot.id).map((run) => run.status)).toEqual(Array(11).fill('done'))
  expect(ask).toHaveBeenCalledTimes(1)
})

test('a reply after ten runs today is received once', async () => {
  const { store, bot, runner, ask } = await afterTenRuns()
  await store.addItem({ bot: bot.id, question: 'Go on?', options: ['Yes', 'No'], reason: '', dedupeKey: 'stalled:Course' })
  await store.reload()
  const [{ itemId }] = store.items(bot.id)
  await store.answer(itemId, 'Yes')
  ask.mockResolvedValue('{"answers":[{"item":"A1","reply":"Noted.","date":null}]}')
  const runs = jest.spyOn(runner, 'run')
  const check = () => runner['runDue']({ ...bot, jobs: [] })
  await check()
  await runs.mock.results[0]?.value
  expect(store.item(itemId)?.status).toBe('done')
  await check()
  expect(runs).toHaveBeenCalledTimes(1)
  expect(ask).toHaveBeenCalledTimes(1)
})
