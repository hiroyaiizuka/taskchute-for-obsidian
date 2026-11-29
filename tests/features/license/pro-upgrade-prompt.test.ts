import { Platform, type App } from 'obsidian'
import { renderProUpgradePrompt, shouldOfferProUpgrade } from '@/features/license/ui/ProUpgradePrompt'
import { createTaskActionsFields } from '@/features/task-actions/ui/TaskActionsFields'

const platform = Platform as unknown as { isDesktop: boolean; isMobile: boolean }

function createApp() {
  const storage = new Map<string, unknown>()
  const setting = { open: jest.fn(), openTabById: jest.fn() }
  const app = {
    vault: { getAbstractFileByPath: () => null },
    metadataCache: { getFileCache: () => null },
    loadLocalStorage: (key: string) => storage.get(key),
    saveLocalStorage: (key: string, value: unknown) => storage.set(key, value),
    setting,
  } as unknown as App
  return { app, storage, setting }
}

const licensed = (active: boolean) => ({
  settings: { aiTaskEnabled: false },
  licenseManager: { isActive: () => active },
})

describe('shouldOfferProUpgrade', () => {
  const original = { ...platform }
  afterEach(() => {
    platform.isDesktop = original.isDesktop
    platform.isMobile = original.isMobile
  })

  test('on desktop without a license, even with the AI setting off', () => {
    platform.isDesktop = true
    expect(shouldOfferProUpgrade(licensed(false))).toBe(true)
  })

  test('never with a license', () => {
    platform.isDesktop = true
    expect(shouldOfferProUpgrade(licensed(true))).toBe(false)
  })

  test('never on mobile, where Pro unlocks nothing', () => {
    platform.isDesktop = false
    platform.isMobile = true
    expect(shouldOfferProUpgrade(licensed(false))).toBe(false)
  })
})

describe('renderProUpgradePrompt', () => {
  afterEach(() => {
    document.body.replaceChildren()
  })

  test('says what Pro unlocks; one button opens the guide, the other the settings', () => {
    const { app, setting } = createApp()
    const open = jest.spyOn(window, 'open').mockImplementation(() => null)
    const parent = document.body.createDiv()
    const box = renderProUpgradePrompt(parent, { app, pluginId: 'taskchute-plus', message: 'Needs Pro.' })!
    expect(box.textContent).toContain('Needs Pro.')
    box.querySelector<HTMLButtonElement>('.taskchute-pro-upgrade__learn')!.click()
    expect(open).toHaveBeenCalledWith(expect.stringContaining('obsidian.levers.co.jp'))
    box.querySelector<HTMLButtonElement>('.taskchute-pro-upgrade__license')!.click()
    expect(setting.openTabById).toHaveBeenCalledWith('taskchute-plus')
    expect(box.querySelector('.taskchute-pro-upgrade__dismiss')).toBeNull()
    open.mockRestore()
  })

  test('a dismissible prompt, once closed, stays closed on this device', () => {
    const { app } = createApp()
    const parent = document.body.createDiv()
    const box = renderProUpgradePrompt(parent, { app, pluginId: 'p', dismissKey: 'here' })!
    box.querySelector<HTMLButtonElement>('.taskchute-pro-upgrade__dismiss')!.click()
    expect(parent.querySelector('.taskchute-pro-upgrade')).toBeNull()
    expect(renderProUpgradePrompt(parent, { app, pluginId: 'p', dismissKey: 'here' })).toBeNull()
    expect(renderProUpgradePrompt(parent, { app, pluginId: 'p', dismissKey: 'elsewhere' })).not.toBeNull()
  })

  test('the ⚡ Actions editor shows it, closable, only when asked to', () => {
    const { app } = createApp()
    const withPrompt = document.body.createDiv()
    createTaskActionsFields({
      parent: withPrompt,
      app,
      frontmatter: undefined,
      aiAvailability: { available: false, reason: 'unlicensed' },
      proUpgrade: { app, pluginId: 'p' },
    })
    expect(withPrompt.querySelector('.taskchute-pro-upgrade.is-dismissible')).not.toBeNull()
    const without = document.body.createDiv()
    createTaskActionsFields({
      parent: without,
      app,
      frontmatter: undefined,
      aiAvailability: { available: true },
    })
    expect(without.querySelector('.taskchute-pro-upgrade')).toBeNull()
  })
})
