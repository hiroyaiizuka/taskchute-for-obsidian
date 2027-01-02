import { getAiQuotas } from '@/features/ai-task/quota/AiQuotas'
import { BotRunner } from '@/features/bot/BotRunner'
import type { BotPlugin } from '@/features/bot/BotService'
import { BotStore } from '@/features/bot/BotStore'
import { BotVault } from './botVault'

jest.mock('obsidian', () => ({
  ...jest.requireActual<Record<string, unknown>>('obsidian'),
  stringifyYaml: (value: unknown) => jest.requireActual<{ stringify: (value: unknown) => string }>('yaml').stringify(value),
}))
jest.mock('@/features/log/services/ExecutionLogService', () => ({ ExecutionLogService: jest.fn() }))
jest.mock('@/features/bot/botDigest', () => ({ readBotDigest: async () => ({ text: '', targets: new Map([['T1', { kind: 'task', hasDay: true, key: 'Course' }]]) }) }))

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

async function waitingForReply() {
  const { store, bot, runner, ask, plugin } = await afterTenRuns()
  await store.addItem({ bot: bot.id, question: 'Go on?', options: ['Yes', 'No'], reason: '', dedupeKey: 'stalled:Course' })
  await store.reload()
  const [{ itemId }] = store.items(bot.id)
  await store.answer(itemId, 'Yes')
  const runs = jest.spyOn(runner, 'run')
  const check = () => runner['runDue']({ ...bot, jobs: [] })
  return { store, bot, itemId, ask, runs, check, plugin, runner }
}

test('a reply after ten runs today is received once', async () => {
  const { store, itemId, ask, runs, check } = await waitingForReply()
  ask.mockResolvedValue('{"answers":[{"item":"A1","reply":"Noted.","date":null}]}')
  await check()
  await runs.mock.results[0]?.value
  expect(store.item(itemId)?.status).toBe('done')
  await check()
  expect(runs).toHaveBeenCalledTimes(1)
  expect(ask).toHaveBeenCalledTimes(1)
})

function setQuota(plugin: BotPlugin, usedPercent: number) {
  const meter = { meterId: 'week', usedPercent, resetsAt: new Date(Date.now() + 3_600_000).toISOString() }
  getAiQuotas(plugin.app).set('claude', { pools: [{ poolId: 'plan', state: 'available', meters: [meter] }] })
}

test('an answer waits for AI quota and resumes when it returns', async () => {
  const { plugin, check, runs, ask, store, itemId } = await waitingForReply()
  setQuota(plugin, 100)
  await check()
  expect(runs).not.toHaveBeenCalled()
  expect(store.item(itemId)?.status).toBe('in_progress')
  setQuota(plugin, 20)
  ask.mockResolvedValue('{"answers":[{"item":"A1","reply":"Noted."}]}')
  await check()
  await runs.mock.results[0]?.value
  expect(store.item(itemId)?.status).toBe('done')
})

test.each([0, 6])('an answer from a clock %i hours ahead waits an hour and stops after three attempts', async (ahead) => {
  jest.useFakeTimers()
  try {
    const now = new Date(2026, 11, 22, 10).getTime()
    jest.setSystemTime(now + ahead * 3_600_000)
    const { check, runs, ask } = await waitingForReply()
    jest.setSystemTime(now)
    ask.mockResolvedValue('{"answers":[]}')
    for (let attempt = 1; attempt <= 3; attempt++) {
      await check()
      await runs.mock.results[attempt - 1]?.value
      await check()
      expect(runs).toHaveBeenCalledTimes(attempt)
      jest.setSystemTime(Date.now() + 61 * 60_000)
    }
    await check()
    expect(runs).toHaveBeenCalledTimes(3)
  } finally {
    jest.useRealTimers()
  }
})

test('a second question answered during a run is picked up even with the same timestamp', async () => {
  jest.useFakeTimers()
  try {
    const { store, bot, check, runs, ask } = await waitingForReply()
    await store.addItem({ bot: bot.id, question: 'Publish?', options: ['Yes', 'No'], reason: '', dedupeKey: 'publish:Course' })
    await store.reload()
    const next = store.items(bot.id).find((item) => item.status === 'needs_you')!
    ask.mockImplementationOnce(async () => {
      await store.answer(next.itemId, 'Yes')
      return '{"answers":[]}'
    }).mockResolvedValue('{"answers":[{"item":"A1","reply":"Noted."},{"item":"A2","reply":"OK."}]}')
    await check()
    await runs.mock.results[0]?.value
    await check()
    await runs.mock.results[1]?.value
    expect(store.item(next.itemId)?.status).toBe('done')
    await check()
    expect(runs).toHaveBeenCalledTimes(2)
  } finally {
    jest.useRealTimers()
  }
})

test('only the chosen computer can run the nightly tidy-up, even manually with no quota left', async () => {
  const { plugin, store, bot, runner, ask } = await afterTenRuns()
  const old = await store.addRun(bot, { kind: 'patrol', status: 'skipped', skipped: 'limit' })
  setQuota(plugin, 100)
  ask.mockResolvedValue('{"memory":"FAQ updated."}')
  plugin.settings.activeRunnerMachineId = 'elsewhere'
  await runner.run(bot, bot.jobs[1])
  expect(ask).not.toHaveBeenCalled()
  plugin.settings.activeRunnerMachineId = 'here'
  await runner.run(bot, bot.jobs[1])
  expect((await store.notesOf(bot.room)).memory.trim()).toBe('FAQ updated.')
  expect(store.runs(bot.id).find((run) => run.runId === old)).toMatchObject({ status: 'skipped', skipped: 'limit' })
})

test('a partial batch maps A2 to its original question and ignores a second reply for A2', async () => {
  const { store, bot, itemId, ask, check, runs } = await waitingForReply()
  await store.addItem({ bot: bot.id, question: 'Publish?', options: [], reason: '', dedupeKey: 'publish:Course' })
  await store.reload()
  const next = store.items(bot.id).find((item) => item.status === 'needs_you')!
  await store.answer(next.itemId, 'On Friday')
  ask.mockResolvedValue('{"answers":[{"item":"A2","reply":"First."},{"item":"A2","reply":"Duplicate."}]}')
  await check()
  await runs.mock.results[0].value
  expect(ask.mock.calls[0][0].message).toContain('A2 asked: Go on?\n  answered: Yes')
  expect(store.item(itemId)).toMatchObject({ status: 'done', exchanges: [{ reply: 'First.' }] })
  expect(store.item(next.itemId)).toMatchObject({ status: 'in_progress', exchanges: [{ reply: null }] })
})

test('a repeated identical answer while the bot works gets its own reply', async () => {
  const { store, itemId, ask, check, runs } = await waitingForReply()
  ask.mockImplementationOnce(async () => {
    await store.answer(itemId, 'Yes')
    return '{"answers":[{"item":"A1","reply":"First."}]}'
  }).mockResolvedValue('{"answers":[{"item":"A1","reply":"Again."}]}')
  await check()
  await runs.mock.results[0].value
  expect(store.item(itemId)).toMatchObject({ status: 'in_progress', exchanges: [{ reply: 'First.' }, { reply: null }] })
  await check()
  await runs.mock.results[1].value
  expect(store.item(itemId)).toMatchObject({ status: 'done', exchanges: [{ reply: 'First.' }, { reply: 'Again.' }] })
})

test('both an option and a free reply queued before a run reach the bot unchanged', async () => {
  const { store, itemId, ask, check, runs } = await waitingForReply()
  await store.answer(itemId, '  Monday\n午後  ')
  ask.mockResolvedValue('{"answers":[{"item":"A2","reply":"Monday."},{"item":"A1","reply":"OK."}]}')
  await check()
  await runs.mock.results[0].value
  expect(ask.mock.calls[0][0].message).toContain('A1 asked: Go on?\n  answered: Yes')
  expect(ask.mock.calls[0][0].message).toContain('A2 asked: Go on?\n  answered:   Monday\n午後  ')
  expect(store.item(itemId)).toMatchObject({ status: 'done', exchanges: [{ reply: 'OK.' }, { reply: 'Monday.' }] })
})

async function datedQuestion() {
  const { runner, store, bot, itemId, ask } = await waitingForReply()
  const move = jest.fn<Promise<void>, [string, string]>().mockResolvedValue(undefined)
  runner['moveTask'] = move
  const run = () => runner.run(bot, 'answer')
  return { move, store, itemId, ask, run }
}

test.each(['before', 'during'])('a note added %s the run does not cancel a requested date', async (when) => {
  const { move, store, itemId, ask, run } = await datedQuestion()
  const add = () => store.answer(itemId, 'Also check the draft')
  if (when === 'before') await add()
  ask.mockImplementationOnce(async () => {
    if (when === 'during') await add()
    const answers = [{ item: 'A1', reply: 'Moved.', date: '2099-04-01' }]
    return JSON.stringify({ answers: when === 'before' ? [{ item: 'A2', reply: 'Noted.' }, ...answers] : answers })
  })
  await run()
  expect(move).toHaveBeenCalledWith('Course', '2099-04-01')
  expect(store.item(itemId)?.status).toBe(when === 'before' ? 'done' : 'in_progress')
})

test.each([true, false])('a more recent date wins even when the old date arrives last, same batch: %s', async (together) => {
  const { move, store, itemId, ask, run } = await datedQuestion()
  await store.answer(itemId, 'Actually, next month')
  const earlier = { item: 'A1', reply: 'First.', date: '2099-04-01' }
  const later = { item: 'A2', reply: 'Second.', date: '2099-05-01' }
  ask.mockResolvedValueOnce(JSON.stringify({ answers: together ? [later, earlier] : [later] }))
  await run()
  if (!together) {
    ask.mockResolvedValueOnce(JSON.stringify({ answers: [earlier] }))
    await run()
  }
  expect(move.mock.calls).toEqual([['Course', '2099-05-01']])
  expect(store.item(itemId)?.status).toBe('done')
})
