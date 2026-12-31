import type { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { t } from '@/i18n'
import { closeView, createPlugin, NoteVault, openView, row, TASKS, todayKey } from './noteEventsHarness'

describe('TaskChuteView calendar and reminder dialogs', () => {
  const path = `${TASKS}/Report.md`
  let vault: NoteVault
  let view: TaskChuteView

  beforeEach(async () => {
    jest.useFakeTimers({ now: new Date(2026, 11, 16, 7) })
    vault = new NoteVault()
    vault.note(path, { tags: ['task'], target_date: todayKey(), scheduled_time: '09:00', reminder_time: '08:30' })
    const plugin = createPlugin(vault)
    plugin.settings.googleCalendar = { enabled: true }
    view = await openView(vault, plugin)
    await jest.advanceTimersByTimeAsync(500)
  })

  afterEach(async () => {
    document.querySelector<HTMLButtonElement>('.modal .mod-cancel')?.click()
    await closeView(view)
    jest.restoreAllMocks()
    jest.useRealTimers()
  })

  test.each([
    { moved: false, expected: '2026-12-16', label: 'Today (12/16 Wed)' },
    { moved: true, expected: '2026-12-17', label: '12/17 Thu' },
  ])('calendar export follows the date only after a successful move (moved=$moved)', async ({ moved, expected, label }) => {
    const header = view.containerEl.createDiv()
    view.taskHeaderController.render(header)
    const open = jest.spyOn(view.googleCalendarService, 'open').mockImplementation(() => {})
    const write = jest.spyOn(vault.app.fileManager, 'processFrontMatter')
    if (!moved) write.mockRejectedValueOnce(new Error('write failed'))

    view['openGoogleCalendarExport'](row(view, path))
    await jest.advanceTimersByTimeAsync(0)
    const date = document.querySelector<HTMLInputElement>('.modal input[type=date]')!
    date.value = '2026-12-17'
    date.dispatchEvent(new Event('input', { bubbles: true }))
    await jest.advanceTimersByTimeAsync(0)
    document.querySelector<HTMLButtonElement>('.modal .create')!.click()
    await jest.advanceTimersByTimeAsync(500)

    expect(open).toHaveBeenCalledTimes(1)
    expect(write).toHaveBeenCalled()
    expect(vault.frontmatter(path).target_date).toBe(expected)
    expect(view.getCurrentDateString()).toBe(expected)
    expect(header.querySelector('.date-nav-label')?.textContent).toBe(label)
  })

  test.each([
    ['save', '.create'],
    ['clear', '.mod-warning'],
  ])('reminder %s keeps the input and warns when writing fails', async (_, button) => {
    jest.spyOn(vault.app.fileManager, 'processFrontMatter').mockRejectedValueOnce(new Error('write failed'))
    view['showReminderSettingsDialog'](row(view, path))
    const input = document.querySelector<HTMLInputElement>('.modal input[type=time]')!
    input.value = '08:45'
    document.querySelector<HTMLButtonElement>(`.modal ${button}`)!.click()
    await jest.advanceTimersByTimeAsync(0)

    expect(vault.frontmatter(path).reminder_time).toBe('08:30')
    expect(input.isConnected).toBe(true)
    expect(input.value).toBe('08:45')
    expect(document.querySelector('.modal [role=alert]')?.textContent).toBe(t('reminder.modal.saveUnconfirmed'))
  })

  test('a replaced note gets the reminder warning to reopen settings', async () => {
    view['showReminderSettingsDialog'](row(view, path))
    vault.remove(path)
    vault.note(path, { tags: ['task'], target_date: todayKey() })
    document.querySelector<HTMLButtonElement>('.modal .create')!.click()
    await jest.advanceTimersByTimeAsync(0)

    expect(vault.frontmatter(path).reminder_time).toBeUndefined()
    expect(document.querySelector('.modal [role=alert]')?.textContent).toBe(t('taskChuteView.notices.reopenTaskSettings'))
  })
})
