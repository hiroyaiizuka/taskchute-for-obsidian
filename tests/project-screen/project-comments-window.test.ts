import { mockApp, Notice, TFile } from 'obsidian'
import { readProjectComments } from '@/features/project/services/projectNoteComments'
import { ProjectNoteSyncService } from '@/features/project/services/ProjectNoteSyncService'
import { ProjectCommentsWindow } from '@/features/project/ui/ProjectCommentsWindow'
import type TaskChutePlusPlugin from '@/main'
import { DEFAULT_SETTINGS } from '@/settings'
import { TaskChuteSettingTab } from '@/settings/SettingsTab'
import type { TaskChutePluginLike } from '@/types'

test('a new project screen hides the comments button by default', () => {
  const root = document.createElement('div')
  const comments = new ProjectCommentsWindow({
    root,
    plugin: { settings: { ...DEFAULT_SETTINGS } } as TaskChutePluginLike,
    getProject: () => ({ path: 'Projects/Course.md' }) as TFile,
    getCards: () => [],
    openCard: jest.fn(),
    reloadLists: jest.fn(),
  })
  expect(root.querySelector<HTMLButtonElement>('.taskchute-day-comments-button')?.hidden).toBe(true)
  comments.destroy()
})

test.each(['same', 'separate'])('changing day comments keeps focus in settings in the %s document', async where => {
  const root = document.body.appendChild(document.createElement('div'))
  const frame = where === 'separate' ? root.appendChild(document.createElement('iframe')) : null
  const preferences = frame ? frame.contentDocument! : document
  const toggle = (frame ? preferences.body : root).appendChild(preferences.createElement('input'))
  toggle.type = 'checkbox'
  const plugin = {
    app: { ...mockApp, vault: { ...mockApp.vault, cachedRead: async () => '' } },
    settings: { ...DEFAULT_SETTINGS, projectCommentsEnabled: true, dayCommentsEnabled: false },
    saveSettings: jest.fn(),
  } as unknown as TaskChutePlusPlugin
  const tab = new TaskChuteSettingTab(plugin.app, plugin)
  const project = { path: 'Projects/Course.md' } as TFile
  const comments = new ProjectCommentsWindow({
    root,
    plugin,
    getProject: () => project,
    getCards: () => [],
    openCard: jest.fn(),
    reloadLists: jest.fn(),
  })
  const post = jest.spyOn(ProjectNoteSyncService.prototype, 'changeProjectComment').mockResolvedValue(true)
  const enter = () => new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
  try {
    root.querySelector<HTMLButtonElement>('.taskchute-day-comments-button')!.click()
    const input = root.querySelector('textarea')!
    expect(document.activeElement).toBe(input)
    input.value = 'Next lesson'
    input.dispatchEvent(new Event('input'))

    toggle.focus()
    expect(preferences.activeElement).toBe(toggle)
    expect(document.activeElement).toBe(frame ?? toggle)
    await tab.setControlValue('dayCommentsEnabled', true)
    preferences.activeElement!.dispatchEvent(enter())
    expect(post).not.toHaveBeenCalled()
    expect(preferences.activeElement).toBe(toggle)
    expect(document.activeElement).toBe(frame ?? toggle)
    expect(root.querySelector('.ai-board-view-switch')).not.toBeNull()
    const draft = root.querySelector('textarea')!
    expect(draft.value).toBe('Next lesson')

    draft.focus()
    document.activeElement!.dispatchEvent(enter())
    expect(post).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledWith(project.path, 'add', expect.objectContaining({ text: 'Next lesson' }))
  } finally {
    post.mockRestore()
    comments.destroy()
    root.remove()
  }
})

test.each(['day', 'project'])('a failed post leaves the newer draft in place after changing the %s setting', async setting => {
  const root = document.body.appendChild(document.createElement('div'))
  const project = Object.assign(new TFile(), { path: 'Projects/Course.md' })
  let body = '## Log\n- [[2026-12-18]]\n    - 💬 11:02 Earlier\n'
  let fail!: (error: Error) => void
  const pending = new Promise<string>((_, reject) => { fail = reject })
  const processNote = jest.fn(async (_file: TFile, update: (source: string) => string) => {
    body = update(body)
    return body
  }).mockReturnValueOnce(pending)
  const vault = {
    ...mockApp.vault,
    cachedRead: async () => body,
    read: async () => body,
    getAbstractFileByPath: (path: string) => path === project.path ? project : null,
    process: processNote,
  }
  const plugin = {
    app: { ...mockApp, vault },
    settings: { ...DEFAULT_SETTINGS, projectCommentsEnabled: true, dayCommentsEnabled: setting === 'project' },
    dayStateService: { loadDay: async () => ({ comments: [] }) },
    saveSettings: jest.fn(),
  } as unknown as TaskChutePlusPlugin
  const settings = new TaskChuteSettingTab(plugin.app, plugin)
  const comments = new ProjectCommentsWindow({
    root, plugin, getProject: () => project, getCards: () => [], openCard: jest.fn(), reloadLists: jest.fn(),
  })
  const toggle = () => root.querySelector<HTMLButtonElement>('.taskchute-day-comments-button')!.click()
  const input = () => root.querySelector<HTMLTextAreaElement>('.taskchute-comment-input')!
  const type = (text: string) => {
    input().value = text
    input().dispatchEvent(new Event('input'))
  }
  const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0))
  const enter = async () => {
    input().focus()
    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await tick()
  }
  const posts = () => readProjectComments(body).map(comment => comment.text)
  const tabs = () => root.querySelectorAll<HTMLButtonElement>('.taskchute-day-comments-window__title .ai-board-view-switch__segment')
  const recover = () => root.querySelector<HTMLButtonElement>('.taskchute-day-comments-window__composer .has-draft')
  try {
    toggle()
    type('A')
    await enter()
    expect(processNote).toHaveBeenCalledTimes(1)
    if (setting === 'day') {
      await settings.setControlValue('dayCommentsEnabled', true)
    } else {
      await settings.setControlValue('projectCommentsEnabled', false)
      await settings.setControlValue('projectCommentsEnabled', true)
      toggle()
    }
    type('B')
    fail(new Error('disk full'))
    await tick()
    expect(input().value).toBe('B')
    toggle()
    toggle()
    expect(input().value).toBe('B')
    tabs()[1].click()
    expect(input().value).toBe('')
    expect(recover()).toBeNull()
    tabs()[0].click()
    expect(input().value).toBe('B')
    expect(posts()).toEqual(['Earlier'])

    await enter()
    expect(posts()).toEqual(['Earlier', 'B'])
    toggle()
    toggle()
    expect(input().value).toBe('')
    await enter()
    expect(recover()?.textContent).toContain('A')
    recover()!.click()
    expect(input().value).toBe('A')
    expect(processNote).toHaveBeenCalledTimes(2)
    await enter()
    expect(posts()).toEqual(['Earlier', 'B', 'A'])
    expect(processNote).toHaveBeenCalledTimes(3)
    expect(input().value).toBe('')
    expect(recover()).toBeNull()
  } finally {
    comments.destroy()
    root.remove()
  }
})

function openRenamableProject() {
  const root = document.body.appendChild(document.createElement('div'))
  const original = Object.assign(new TFile(), {
    path: 'Projects/One.md',
    body: '## Log\n- [[2026-12-18]]\n    - 💬 11:02 Earlier\n',
  })
  const other = Object.assign(new TFile(), { path: original.path, body: 'Another project\n' })
  const files = [original]
  const read = jest.fn(async (file: typeof original) => file.body)
  const write = jest.fn(async (file: typeof original, update: (body: string) => string) => {
    file.body = update(file.body)
    return file.body
  })
  const vault = {
    ...mockApp.vault,
    getAbstractFileByPath: (path: string) => files.find(file => file.path === path) ?? null,
    cachedRead: jest.fn(async (file: typeof original) => file.body),
    read,
    process: write,
  }
  const plugin = {
    app: { ...mockApp, vault },
    settings: { ...DEFAULT_SETTINGS, projectCommentsEnabled: true, dayCommentsEnabled: false },
    dayStateService: { loadDay: async () => ({ comments: [] }) },
    saveSettings: jest.fn(),
  } as unknown as TaskChutePlusPlugin
  const settings = new TaskChuteSettingTab(plugin.app, plugin)
  const host = { root, plugin, getProject: (): typeof original | null => original, getCards: () => [], openCard: jest.fn(), reloadLists: jest.fn() }
  const comments = new ProjectCommentsWindow(host)
  const toggle = () => root.querySelector<HTMLButtonElement>('.taskchute-day-comments-button')!.click()
  const input = () => root.querySelector<HTMLTextAreaElement>('.taskchute-comment-input')!
  const type = (text: string) => {
    input().value = text
    input().dispatchEvent(new Event('input'))
  }
  const enter = async () => {
    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await new Promise(resolve => setTimeout(resolve, 0))
  }
  const rename = () => {
    original.path = 'Projects/Moved.md'
    files.push(other)
  }
  const recreate = async ({ gap = false, update = true }) => {
    files.pop()
    host.getProject = () => vault.getAbstractFileByPath(original.path)
    if (gap) {
      await comments.update()
      expect(input()).toBeNull()
    }
    other.body = original.body.replace('Earlier', 'Current')
    files.push(other)
    if (update) await comments.update()
  }
  const destroy = () => {
    comments.destroy()
    root.remove()
  }
  toggle()
  return { original, other, host, read, write, settings, input, type, enter, rename, recreate, toggle, destroy, vault }
}

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0))
const postsOf = (body: string) => readProjectComments(body).map(post => post.text)

test('a recovered failed post needs confirmation even when it was the only draft left', async () => {
  const { original, other, host, write, input, type, enter, recreate, toggle, destroy } = openRenamableProject()
  let fail!: (error: Error) => void
  write.mockReturnValueOnce(new Promise<string>((_, reject) => { fail = reject }))
  try {
    type('A')
    await enter()
    type('B')
    fail(new Error('disk full'))
    await tick()
    expect(input().value).toBe('B')
    await enter()
    expect(postsOf(original.body)).toEqual(['Earlier', 'B'])
    await recreate({})
    const before = other.body
    toggle()
    toggle()
    await tick()
    host.root.querySelector<HTMLButtonElement>('.has-draft')!.click()
    expect(input().value).toBe('A')
    jest.mocked(Notice).mockClear()
    await enter()
    expect(other.body).toBe(before)
    expect(input().value).toBe('A')
    expect(Notice).toHaveBeenCalledWith(expect.stringMatching(/recreated/i))
    await enter()
    expect(postsOf(other.body)).toEqual(['Current', 'B', 'A'])
    expect(postsOf(original.body)).toEqual(['Earlier', 'B'])
    expect(input().value).toBe('')
    expect(write).toHaveBeenCalledTimes(3)
  } finally {
    destroy()
  }
})

test('a save failure after reopening a recreated note still requires confirmation', async () => {
  const { original, other, write, input, type, enter, recreate, toggle, destroy } = openRenamableProject()
  let fail!: (error: Error) => void
  write.mockReturnValueOnce(new Promise<string>((_, reject) => { fail = reject }))
  try {
    type('A')
    await enter()
    await recreate({})
    const before = other.body
    toggle()
    toggle()
    fail(new Error('disk full'))
    await tick()
    expect(input().value).toBe('A')
    jest.mocked(Notice).mockClear()
    await enter()
    expect(other.body).toBe(before)
    expect(input().value).toBe('A')
    expect(Notice).toHaveBeenCalledWith(expect.stringMatching(/recreated/i))
    await enter()
    expect(postsOf(other.body)).toEqual(['Current', 'A'])
    expect(postsOf(original.body)).toEqual(['Earlier'])
    expect(write).toHaveBeenCalledTimes(2)
  } finally {
    destroy()
  }
})

test.each(['held Enter', 'double click', 'another click'])('%s cannot post to a recreated note before its comments appear', async action => {
  const { original, other, host, vault, write, input, type, enter, recreate, destroy } = openRenamableProject()
  const click = (detail: number) => host.root.querySelector<HTMLButtonElement>('.taskchute-comment-composer__add')!
    .dispatchEvent(new MouseEvent('click', { bubbles: true, detail }))
  const repeat = () => input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true }))
  let show!: () => void
  const waiting = new Promise<void>(resolve => { show = resolve })
  try {
    type('Draft')
    await tick()
    await recreate({ update: false })
    const before = other.body
    vault.cachedRead.mockImplementationOnce(async file => { await waiting; return file.body })
    jest.mocked(Notice).mockClear()
    if (action === 'held Enter') await enter()
    else click(1)
    expect(Notice).toHaveBeenCalledWith(expect.stringMatching(/recreated/i))
    expect(host.root.textContent).not.toContain('Current')
    if (action === 'held Enter') repeat()
    else click(action === 'double click' ? 2 : 1)
    await tick()
    expect(other.body).toBe(before)
    expect(write).not.toHaveBeenCalled()
    expect(input().value).toBe('Draft')
    show()
    await tick()
    expect(host.root.textContent).toContain('Current')
    if (action === 'held Enter') repeat()
    else if (action === 'double click') click(2)
    await tick()
    expect(write).not.toHaveBeenCalled()
    if (action === 'held Enter') await enter()
    else {
      click(1)
      await tick()
    }
    expect(postsOf(other.body)).toEqual(['Current', 'Draft'])
    expect(postsOf(original.body)).toEqual(['Earlier'])
    expect(write).toHaveBeenCalledTimes(1)
    expect(input().value).toBe('')
  } finally {
    show()
    destroy()
  }
})

test('holding Enter on Add cannot confirm a recreated note', async () => {
  const { original, other, host, input, type, write, recreate, destroy } = openRenamableProject()
  try {
    type('Draft')
    await tick()
    await recreate({ update: false })
    const add = host.root.querySelector<HTMLButtonElement>('.taskchute-comment-composer__add')!
    add.focus()
    const press = async (repeat: boolean) => {
      expect(document.activeElement).toBe(add)
      const key = new KeyboardEvent('keydown', { key: 'Enter', repeat, bubbles: true, cancelable: true })
      // jsdom does not perform the button's default action for Enter.
      if (add.dispatchEvent(key)) add.click()
      await tick()
    }
    await press(false)
    expect(host.root.textContent).toContain('Current')
    expect(write).not.toHaveBeenCalled()
    await press(true)
    expect(postsOf(other.body)).toEqual(['Current'])
    expect(input().value).toBe('Draft')
    expect(write).not.toHaveBeenCalled()
    await press(false)
    expect(postsOf(other.body)).toEqual(['Current', 'Draft'])
    expect(postsOf(original.body)).toEqual(['Earlier'])
    expect(write).toHaveBeenCalledTimes(1)
  } finally {
    destroy()
  }
})

test('a stale list cannot delete the same post from a recreated note', async () => {
  const { original, other, host, write, recreate, destroy } = openRenamableProject()
  try {
    await tick()
    await recreate({ update: false })
    other.body = original.body
    jest.mocked(Notice).mockClear()
    host.root.querySelector<HTMLButtonElement>('.taskchute-comment-delete')!.click()
    await tick()
    expect(postsOf(other.body)).toEqual(['Earlier'])
    expect(write).not.toHaveBeenCalled()
    expect(Notice).toHaveBeenCalledWith(expect.stringMatching(/could not save/i))
  } finally {
    destroy()
  }
})

test.each(['unchanged', 'renamed', 'recreated'])('undo targets only the note the post was deleted from (%s)', async change => {
  const { original, other, host, write, rename, recreate, destroy } = openRenamableProject()
  const messageEl = document.createElement('div')
  jest.mocked(Notice).mockImplementationOnce(() => ({
    messageEl, noticeEl: messageEl, containerEl: messageEl, hide: jest.fn(), setMessage: jest.fn(),
  }))
  try {
    await tick()
    host.root.querySelector<HTMLButtonElement>('.taskchute-comment-delete')!.click()
    await tick()
    expect(postsOf(original.body)).toEqual([])
    if (change === 'renamed') rename()
    if (change === 'recreated') await recreate({})
    const before = other.body
    const undo = messageEl.querySelector('button')!
    expect(undo.textContent).toBe('Undo')
    undo.click()
    await tick()
    expect(other.body).toBe(before)
    expect(postsOf(original.body)).toEqual(change === 'recreated' ? [] : ['Earlier'])
    expect(write).toHaveBeenCalledTimes(change === 'recreated' ? 1 : 2)
    if (change === 'recreated') expect(Notice).toHaveBeenCalledWith(expect.stringMatching(/could not save/i))
  } finally {
    destroy()
  }
})

test.each(['open', 'closed', 'reopened'])('refused undo keeps the deleted text beside a newer draft (%s)', async state => {
  const { original, other, host, input, type, enter, write, recreate, toggle, destroy } = openRenamableProject()
  const messageEl = document.createElement('div')
  jest.mocked(Notice).mockImplementationOnce(() => ({
    messageEl, noticeEl: messageEl, containerEl: messageEl, hide: jest.fn(), setMessage: jest.fn(),
  }))
  const recover = () => host.root.querySelector<HTMLButtonElement>('.has-draft')
  try {
    await tick()
    host.root.querySelector<HTMLButtonElement>('.taskchute-comment-delete')!.click()
    await tick()
    expect(postsOf(original.body)).toEqual([])
    if (state !== 'reopened') type('New draft')
    await recreate({ gap: state !== 'open' })
    if (state === 'reopened') {
      toggle()
      type('New draft')
    }
    const before = other.body
    messageEl.querySelector('button')!.click()
    await tick()
    if (state === 'closed') toggle()
    expect(input().value).toBe('New draft')
    expect(recover()?.textContent).toContain('Earlier')
    expect(recover()?.disabled).toBe(true)
    type('')
    recover()!.click()
    expect(input().value).toBe('Earlier')
    expect(recover()).toBeNull()
    await enter()
    expect(input().value).toBe('Earlier')
    expect(Notice).toHaveBeenCalledWith(expect.stringMatching(/recreated/i))
    expect(other.body).toBe(before)
    expect(write).toHaveBeenCalledTimes(1)
    await enter()
    expect(postsOf(other.body)).toEqual(['Earlier'])
    expect(postsOf(original.body)).toEqual([])
    expect(write).toHaveBeenCalledTimes(2)
  } finally {
    destroy()
  }
})

test.each([true, false])('a recreated note needs a second Enter after showing its posts (updated: %s)', async updated => {
  const { original, other, host, input, type, enter, recreate, write, destroy } = openRenamableProject()
  try {
    type('Draft')
    await recreate({ update: updated })
    jest.mocked(Notice).mockClear()
    await enter()
    expect(write).not.toHaveBeenCalled()
    expect(input().value).toBe('Draft')
    expect(Notice).toHaveBeenCalledWith(expect.stringMatching(/recreated/i))
    expect(host.root.querySelector('.taskchute-comment-text')?.textContent).toBe('Current')
    await enter()
    expect(readProjectComments(other.body).map(post => post.text)).toEqual(['Current', 'Draft'])
    expect(readProjectComments(original.body).map(post => post.text)).toEqual(['Earlier'])
    expect(write).toHaveBeenCalledTimes(1)
    expect(input().value).toBe('')
    expect(Notice).toHaveBeenCalledTimes(1)
  } finally {
    destroy()
  }
})

test.each(['after Enter', 'before Enter', 'while missing'])('reopening keeps a draft when the window closed %s', async when => {
  const { other, input, type, enter, recreate, toggle, write, destroy } = openRenamableProject()
  try {
    type('Draft')
    await recreate({ gap: when === 'while missing' })
    if (when === 'after Enter') await enter()
    if (when !== 'while missing') toggle()
    toggle()
    expect(input().value).toBe('Draft')
    expect(write).not.toHaveBeenCalled()
    if (when !== 'after Enter') {
      await enter()
      expect(write).not.toHaveBeenCalled()
      expect(input().value).toBe('Draft')
    }
    await enter()
    expect(readProjectComments(other.body).map(post => post.text)).toEqual(['Current', 'Draft'])
    expect(write).toHaveBeenCalledTimes(1)
  } finally {
    destroy()
  }
})

test('a queued comment waits for a manual retry when another note takes the old name', async () => {
  const { original, other, read, write, input, type, enter, rename, toggle, destroy } = openRenamableProject()
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  read.mockImplementationOnce(async file => {
    await pending
    return file.body
  })
  const posts = (body: string) => readProjectComments(body).map(comment => comment.text)
  const otherBody = other.body
  try {
    type('A')
    await enter()
    type('B')
    await enter()
    expect(read).toHaveBeenCalledTimes(1)
    expect(write).not.toHaveBeenCalled()
    rename()
    release()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(other.body).toBe(otherBody)
    expect(posts(other.body)).toEqual([])
    expect(posts(original.body)).toEqual(['Earlier', 'A'])
    expect(write).toHaveBeenCalledTimes(1)
    expect(input().value).toBe('B')
    toggle()
    toggle()
    expect(input().value).toBe('B')
    expect(write).toHaveBeenCalledTimes(1)
    await enter()
    expect(posts(original.body)).toEqual(['Earlier', 'A', 'B'])
    expect(other.body).toBe(otherBody)
    expect(posts(other.body)).toEqual([])
    expect(write).toHaveBeenCalledTimes(2)
    expect(input().value).toBe('')
  } finally {
    release()
    destroy()
  }
})

test('a draft follows its note through a rename, never a replacement at its old path', async () => {
  const { host, other, settings, input, type, enter, rename, toggle, write, destroy } = openRenamableProject()
  try {
    type('Draft')
    rename()
    await settings.setControlValue('dayCommentsEnabled', true)
    expect(input().value).toBe('Draft')
    toggle()
    toggle()
    expect(input().value).toBe('Draft')
    host.getProject = () => other
    await enter()
    expect(write).not.toHaveBeenCalled()
    toggle()
    toggle()
    expect(input().value).toBe('')
    expect(other.body).toBe('Another project\n')
  } finally {
    destroy()
  }
})
