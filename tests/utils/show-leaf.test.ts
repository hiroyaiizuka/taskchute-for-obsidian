import type { WorkspaceLeaf } from 'obsidian'
import { revealView, showLeaf } from '@/utils/showLeaf'
import { FakeTabs } from './fakeTabs'

const leaf = {} as WorkspaceLeaf

describe('showLeaf', () => {
  test('brings the leaf forward, then makes it the current leaf', async () => {
    const calls: string[] = []
    const workspace = {
      revealLeaf: jest.fn(async () => {
        calls.push('reveal')
      }),
      setActiveLeaf: jest.fn(() => {
        calls.push('activate')
      }),
    }

    await showLeaf(workspace, leaf)

    expect(workspace.revealLeaf).toHaveBeenCalledWith(leaf)
    expect(workspace.setActiveLeaf).toHaveBeenCalledWith(leaf, { focus: true })
    // revealLeaf may first load a deferred view; activate only after it.
    expect(calls).toEqual(['reveal', 'activate'])
  })

  test('passes focus: false through', async () => {
    const workspace = { revealLeaf: jest.fn(async () => undefined), setActiveLeaf: jest.fn() }
    await showLeaf(workspace, leaf, { focus: false })
    expect(workspace.setActiveLeaf).toHaveBeenCalledWith(leaf, { focus: false })
  })

  test('still makes the leaf current where revealLeaf is missing', async () => {
    const workspace = { setActiveLeaf: jest.fn() }
    await showLeaf(workspace, leaf)
    expect(workspace.setActiveLeaf).toHaveBeenCalledWith(leaf, { focus: true })
  })
})

describe('revealView', () => {
  test('a new tab is in front, and the current one', async () => {
    const tabs = new FakeTabs()
    tabs.finishLoading()

    expect(await revealView(tabs.workspace, 'taskchute-issues')).toBe(tabs.newTab)

    expect(tabs.newTab.setViewState).toHaveBeenCalledWith(expect.objectContaining({ type: 'taskchute-issues' }))
    expect(tabs.front).toBe(tabs.newTab)
    expect(tabs.current).toBe(tabs.newTab)
  })

  test('a new tab stays behind the one the user went to while it was loading (LEV-757)', async () => {
    const tabs = new FakeTabs()

    const opening = revealView(tabs.workspace, 'taskchute-issues')
    const todaysList = {}
    tabs.goTo(todaysList)
    tabs.finishLoading()
    await opening

    expect(tabs.front).toBe(todaysList)
    expect(tabs.current).toBe(todaysList)
  })
})
