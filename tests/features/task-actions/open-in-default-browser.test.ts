import { openInDefaultBrowser } from '@/features/task-actions/openInDefaultBrowser'

describe('openInDefaultBrowser', () => {
  test("asks Electron's shell, not Obsidian, when it is there", async () => {
    const openExternal = jest.fn(async () => undefined)
    const fallback = jest.fn()
    await openInDefaultBrowser('https://zoom.us/j/1', fallback, () => ({
      shell: { openExternal },
    }))
    expect(openExternal).toHaveBeenCalledWith('https://zoom.us/j/1')
    expect(fallback).not.toHaveBeenCalled()
  })

  test.each([
    ['no electron module (mobile)', () => {
      throw new Error('Cannot find module')
    }],
    ['electron without a shell', () => ({})],
  ])('falls back to window.open with %s', async (_label, loader) => {
    const fallback = jest.fn()
    await openInDefaultBrowser('https://zoom.us/j/1', fallback, loader)
    expect(fallback).toHaveBeenCalledWith('https://zoom.us/j/1')
  })

  test('lets a failure from the shell reach the caller, which reports it', async () => {
    const fallback = jest.fn()
    await expect(
      openInDefaultBrowser('zoommtg://x', fallback, () => ({
        shell: { openExternal: () => Promise.reject(new Error('no handler')) },
      })),
    ).rejects.toThrow('no handler')
    expect(fallback).not.toHaveBeenCalled()
  })
})
