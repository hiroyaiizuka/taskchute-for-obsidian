/**
 * A checked comment save (a rewrite, a post from the project screen) of a day
 * the store has just forgotten: it is written, or it fails. It never reports a
 * comment as saved that is in no file.
 */
import DayStatePersistenceService from '@/services/DayStatePersistenceService'
import { DayStateStoreService } from '@/services/DayStateStoreService'
import type { DayState } from '@/types'
import { createPlugin, NoteVault } from '@tests/views/taskchute-view/noteEventsHarness'

const DAY = '2026-12-16'
const FILE = 'TaskChute/Log/2026-12-state.json'
const original = { id: 'old', at: 1, updatedAt: 1, text: 'old' }

async function setup() {
  const vault = new NoteVault()
  vault.write(FILE, JSON.stringify({ days: { [DAY]: { comments: [original] } } }))
  const plugin = createPlugin(vault)
  const store = new DayStateStoreService({
    dayStateService: new DayStatePersistenceService(plugin),
    getCurrentDateString: () => DAY,
    getLogDataPath: () => plugin.pathManager.getLogDataPath(),
    parseDateString: () => new Date(2026, 11, 16),
  })
  await store.ensure(DAY)
  store.clear(DAY)
  const saved = () => (JSON.parse(vault.files.get(FILE)!.text) as { days: Record<string, DayState> }).days[DAY].comments?.map(({ text }) => text)
  return { store, saved }
}

test('a rewrite of a comment is saved', async () => {
  const { store, saved } = await setup()
  await store.saveCommentEdit(DAY, 'TaskChute/Log', original, 'rewritten')
  expect(saved()).toEqual(['rewritten'])
})

test('a post from the project screen is saved', async () => {
  const { store, saved } = await setup()
  await store.addCommentAndPersist({ text: 'post' }, DAY)
  expect(saved()).toEqual(['old', 'post'])
})
