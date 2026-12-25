/** LEV-727: a task with no start time gets a reminder without empty brackets. */
import { ReminderNotificationModal } from '@/features/reminder/modals/ReminderNotificationModal'
import { NotificationService } from '@/features/reminder/services/NotificationService'
import { setObsidianLanguage } from '@tests/utils/locale'

describe('What a reminder says', () => {
  afterEach(() => setObsidianLanguage('en'))

  test.each([
    ['en', '09:05', 'Starting soon (09:05)', 'Report - starting soon (09:05)'],
    ['en', '', 'Starting soon', 'Report - starting soon'],
    ['ja', '09:05', 'まもなく開始 (09:05)', 'Report - まもなく開始 (09:05)'],
    ['ja', '', 'まもなく開始', 'Report - まもなく開始'],
  ] as const)('%s, start time "%s"', (language, scheduledTime, dialog, system) => {
    setObsidianLanguage(language)
    const modal = new ReminderNotificationModal({} as never, { taskName: 'Report', scheduledTime, taskPath: 'TASKS/Report.md' })
    modal.onOpen()
    const service = new NotificationService({ showBuiltinReminder: jest.fn() })

    expect([modal.contentEl.querySelector('.modal-description')?.textContent, service.formatNotificationBody('Report', scheduledTime)])
      .toEqual([dialog, system])
  })
})
