import { Platform, mockApp } from 'obsidian'
import { prepareSettings } from '@/app/bootstrap'
import { DEFAULT_SETTINGS } from '@/settings'
import { TaskChuteSettingTab } from '@/settings/SettingsTab'
import { findByKey, headings, pageNamed } from './definitionHelpers'

function createTab() {
  const plugin = {
    app: mockApp,
    manifest: { id: 'taskchute-plus', version: '2.2.0' },
    settings: { slotKeys: {} } as Record<string, unknown>,
    pathManager: { validatePath: () => ({ valid: true }) },
    saveSettings: jest.fn<Promise<void>, []>().mockResolvedValue(undefined),
  }
  const tab = new TaskChuteSettingTab(mockApp, plugin as never)
  return { tab, plugin }
}

describe('TaskChute task creation advanced setting', () => {
  afterEach(() => {
    jest.clearAllMocks()
    mockApp.workspace.getLeavesOfType.mockReturnValue([])
  })

  test('is disabled by default', () => {
    expect(DEFAULT_SETTINGS.showTaskCreationAdvancedSettings).toBe(false)
  })

  test('declares the advanced toggle, reminder minutes and calendar toggle', () => {
    const { tab } = createTab()
    const items = tab.getSettingDefinitions()

    expect(findByKey(items, 'showTaskCreationAdvancedSettings')?.name).toBe(
      'Show advanced settings in the task creation modal',
    )
    expect(findByKey(items, 'defaultReminderMinutes')?.name).toBe(
      'Default reminder time (minutes)',
    )
    expect(findByKey(items, 'googleCalendar.enabled')?.name).toBe(
      'Enable Google Calendar registration',
    )

    expect(tab.getControlValue('showTaskCreationAdvancedSettings')).toBe(false)
    expect(tab.getControlValue('googleCalendar.enabled')).toBe(false)
    expect(tab.getControlValue('defaultReminderMinutes')).toBe(5)
  })

  test('persists each of the three settings', async () => {
    const { tab, plugin } = createTab()

    await tab.setControlValue('showTaskCreationAdvancedSettings', true)
    await tab.setControlValue('defaultReminderMinutes', 10)
    await tab.setControlValue('googleCalendar.enabled', true)

    expect(plugin.settings.showTaskCreationAdvancedSettings).toBe(true)
    expect(plugin.settings.defaultReminderMinutes).toBe(10)
    // Enabling the export also turns on note content, which the event body
    // is built from.
    expect(plugin.settings.googleCalendar).toEqual({
      enabled: true,
      includeNoteContent: true,
    })
    expect(plugin.saveSettings).toHaveBeenCalledTimes(3)
  })

  test('the times to end by are listed while estimates are on, which redraws the lists', async () => {
    const { tab, plugin } = createTab()
    const renderTaskList = jest.fn()
    mockApp.workspace.getLeavesOfType.mockReturnValue([{ view: { renderTaskList } }])
    const monday = () => findByKey(tab.getSettingDefinitions(), 'desiredEndTime.1') as { name: string; visible: () => boolean }

    expect(tab.getControlValue('estimateEnabled')).toBe(false)
    expect(monday().visible()).toBe(false)

    await tab.setControlValue('estimateEnabled', true)
    expect(plugin.settings.estimateEnabled).toBe(true)
    expect(monday().visible()).toBe(true)
    expect(monday().name).toBe('Day end: Monday')
    expect(renderTaskList).toHaveBeenCalled()
  })

  test.each([
    ['nobody set a time to end by', { desiredEndTimes: ['', ''] }, false],
    ['a time to end by was set before the setting was there', { desiredEndTimes: ['', '18:00'] }, true],
    ['they were turned off', { desiredEndTimes: ['', '18:00'], estimateEnabled: false }, false],
  ])('estimates, when %s', async (_name, stored, expected) => {
    const settings = await prepareSettings({ loadData: async () => stored } as never)
    expect(settings.estimateEnabled).toBe(expected)
  })

  test('clamps the reminder minutes rather than rejecting the value', async () => {
    const { tab, plugin } = createTab()

    await tab.setControlValue('defaultReminderMinutes', -3)
    expect(plugin.settings.defaultReminderMinutes).toBe(0)

    await tab.setControlValue('defaultReminderMinutes', Number.NaN)
    expect(plugin.settings.defaultReminderMinutes).toBe(5)
  })

  test('places task creation first in the advanced page, before recipes and sections', () => {
    const { tab } = createTab()

    const page = pageNamed(tab.getSettingDefinitions(), 'Advanced settings')
    expect(page).toBeDefined()
    const order = headings(page?.items ?? [])

    expect(order).toEqual([
      'Task creation',
      'Recipes',
      'Section',
      'External tools',
    ])
  })

  /**
   * The one row under "External tools" turns on a button that runs a command
   * from the desktop-only Terminal plugin, so on mobile it could only ever
   * enable a button that reports the plugin as missing.
   */
  test('drops the external tools group on mobile', () => {
    Platform.isDesktop = false
    Platform.isMobile = true
    try {
      const { tab } = createTab()
      const items = tab.getSettingDefinitions()

      expect(headings(items)).not.toContain('External tools')
      expect(findByKey(items, 'aiRobotButtonEnabled')).toBeUndefined()
      // The rest of the page is unaffected.
      expect(findByKey(items, 'showTaskCreationAdvancedSettings')).toBeDefined()
    } finally {
      Platform.isDesktop = true
      Platform.isMobile = false
    }
  })
})
