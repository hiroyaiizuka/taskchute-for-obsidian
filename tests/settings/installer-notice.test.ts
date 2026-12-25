/**
 * LEV-762: the note in Pro settings for an Obsidian whose installer is old
 * enough to lose part of an AI's reply when the settings close. The installer
 * is told by the Electron it runs on, not by the version of the app.
 */
import { Platform, Setting, mockApp } from 'obsidian'
import { TaskChuteSettingTab } from '@/settings/SettingsTab'
import { createFakeLicenseManager } from '@tests/features/license/fakeLicenseManager'
import { findByName, isVisible } from './definitionHelpers'

jest.mock('@/features/ai-task', () => ({ createAiTaskManager: jest.fn() }))

const NOTICE = 'Your Obsidian installer is out of date'

function createTab({ aiTaskEnabled = true } = {}): TaskChuteSettingTab {
  return new TaskChuteSettingTab(mockApp, {
    app: mockApp,
    manifest: { id: 'taskchute-plus', version: '3.2.0' },
    settings: { slotKeys: {}, aiTaskEnabled },
    pathManager: { validatePath: () => ({ valid: true }) },
    saveSettings: jest.fn().mockResolvedValue(undefined),
    licenseManager: createFakeLicenseManager(),
  } as never)
}

const ownVersions = Object.getOwnPropertyDescriptor(process, 'versions')!

function runOnElectron(electron: string | undefined): void {
  Object.defineProperty(process, 'versions', { ...ownVersions, value: { ...process.versions, electron } })
}

function showsNotice(tab: TaskChuteSettingTab): boolean {
  const row = findByName(tab.getSettingDefinitions(), NOTICE)
  return row !== undefined && isVisible(row)
}

describe('the note about an old Obsidian installer', () => {
  afterEach(() => {
    jest.restoreAllMocks()
    Object.defineProperty(process, 'versions', ownVersions)
    Platform.isDesktop = true
  })

  test.each([
    ['39.5.1', true],
    ['43.3.0', true],
    ['43.7.6', true],
    ['43.7.7', false],
    ['43.7.8', false],
    ['43.7.10', false],
    ['43.8.9', false],
    ['43.10.0', false],
    ['45.3.4', false],
    ['100.0.0', false],
  ])('on Electron %s, shows: %s', (electron, expected) => {
    runOnElectron(electron)
    expect(showsNotice(createTab())).toBe(expected)
  })

  test.each([[undefined], [''], ['unknown'], ['43'], ['43.3'], ['43.3.0.1'], ['43.3.0-beta'], ['v43.3.0'], [' 43.3.0']])(
    'stays away when the version reads %p',
    (electron) => {
      runOnElectron(electron)
      expect(showsNotice(createTab())).toBe(false)
    },
  )

  test('comes and goes with the AI switch, at once', async () => {
    runOnElectron('43.3.0')
    const tab = createTab({ aiTaskEnabled: false })
    const row = findByName(tab.getSettingDefinitions(), NOTICE)!
    // Obsidian asks again what to show when the tab says so.
    let shown = isVisible(row)
    jest.spyOn(tab, 'refreshDomState').mockImplementation(() => {
      shown = isVisible(row)
    })
    expect(shown).toBe(false)
    await tab.setControlValue('aiTaskEnabled', true)
    expect(shown).toBe(true)
    await tab.setControlValue('aiTaskEnabled', false)
    expect(shown).toBe(false)
  })

  test('is not there on a phone', () => {
    runOnElectron('43.3.0')
    Platform.isDesktop = false
    expect(showsNotice(createTab())).toBe(false)
  })

  test('opens the download page', () => {
    runOnElectron('43.3.0')
    const row = findByName(createTab().getSettingDefinitions(), NOTICE)!
    const container = document.createElement('div')
    row.render!(new Setting(container), undefined as never)
    const open = jest.spyOn(activeWindow, 'open').mockReturnValue(null)
    const button = container.querySelector('button')!
    expect(button.textContent).toBe('Open the download page')
    button.click()
    expect(open).toHaveBeenCalledWith('https://obsidian.md/download', '_blank', 'noopener')
  })
})
