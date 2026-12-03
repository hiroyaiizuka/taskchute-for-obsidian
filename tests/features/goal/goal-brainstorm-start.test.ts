import { Notice, TFile } from 'obsidian'
import { startGoalBrainstorm } from '@/features/goal/goalBrainstorm'

/**
 * Iizuka's report on 3.0.9-beta.9 (Mac, AI tasks on): "Create goal ▾ → Brainstorm
 * it with AI" made the goal, then said "Turn on AI tasks in the settings" and
 * opened no terminal. The plugin had been updated in place, so it was still
 * using the AI runtime the previous release built, which has no
 * startAgentSession. AI tasks were on; the runtime was just older.
 */
describe('startGoalBrainstorm', () => {
  const NoticeMock = Notice as unknown as jest.Mock

  function plugin(aiTaskManager: unknown) {
    return {
      app: { workspace: {}, vault: { adapter: {} } },
      settings: { aiTaskEnabled: true },
      manifest: { id: 'taskchute-plus' },
      pathManager: { getAiLogsPath: () => 'AI/Logs', getAiLogsMonthPath: () => 'AI/Logs/2026-12' },
      licenseManager: { isActive: () => true },
      aiTaskManager,
    } as unknown as Parameters<typeof startGoalBrainstorm>[0]
  }

  const goal = Object.assign(new TFile(), { path: 'Goals/講座を出す.md', basename: '講座を出す' })
  const headings = { purpose: '目的', successLine: '達成ライン' }

  beforeEach(() => NoticeMock.mockClear())

  test('with AI tasks on but a runtime from before the update, it says to reload, not to turn AI tasks on', async () => {
    const olderRuntime = { isDisposed: () => false } // no startAgentSession

    await expect(startGoalBrainstorm(plugin(olderRuntime), goal, headings)).resolves.toBeNull()

    expect(NoticeMock).toHaveBeenCalledTimes(1)
    const message = String(NoticeMock.mock.calls[0][0])
    expect(message).not.toMatch(/Turn on AI tasks/)
    expect(message).toMatch(/Reload|restart/i)
  })

  test('with AI tasks off it still says to turn them on', async () => {
    const off = plugin({ startAgentSession: jest.fn() })
    off.settings.aiTaskEnabled = false

    await expect(startGoalBrainstorm(off, goal, headings)).resolves.toBeNull()

    expect(String(NoticeMock.mock.calls[0][0])).toMatch(/Turn on AI tasks/)
  })
})
